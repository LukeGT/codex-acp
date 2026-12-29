import {describe, expect, it} from "vitest";
import type {CodexErrorInfo} from "../../app-server/v2";
import {sessionId, startPromptWaitingForSubagent} from "./subagent-wait-test-utils";

type TurnEnd = "completed" | "interrupted" | "failed";

/** A prompt waiting for its subagent while a turn that Codex started itself runs. */
async function startWithOwnTurn() {
    const wait = await startPromptWaitingForSubagent(undefined, ["sessionFailure"]);
    const turn = {
        id: "own-turn", items: [], clientTurnId: null, rootTurnId: null, itemsView: "notLoaded" as const,
        status: "inProgress" as const, error: null, startedAt: null, completedAt: null, durationMs: null,
    };
    await wait.fixture.sendServerNotification({method: "turn/started", params: {threadId: sessionId, turn}});
    await wait.drain();
    const endOwnTurn = async (status: TurnEnd) => {
        await wait.fixture.sendServerNotification({
            method: "turn/completed",
            params: {threadId: sessionId, turn: {...turn, status}},
        });
        await wait.drain();
    };
    const failOwnTurn = async (codexErrorInfo: CodexErrorInfo) => {
        const error = {message: "The provider refused.", codexErrorInfo, additionalDetails: null, misalignment: null};
        await wait.fixture.sendServerNotification({
            method: "error",
            params: {threadId: sessionId, turnId: turn.id, willRetry: false, error},
        });
        await wait.fixture.sendServerNotification({
            method: "turn/completed",
            params: {threadId: sessionId, turn: {...turn, status: "failed", error}},
        });
        await wait.drain();
    };
    const publishedFailures = () => wait.fixture.getAcpConnectionEvents([])
        .filter(event => JSON.stringify(event).includes("sessionFailure"));
    return {...wait, endOwnTurn, failOwnTurn, publishedFailures};
}

describe("a prompt waiting for subagents while Codex runs a turn of its own", () => {
    it("ends only once that turn has ended", async () => {
        const wait = await startWithOwnTurn();
        await wait.completeChild();
        expect(wait.isSettled()).toBe(false);

        await wait.endOwnTurn("completed");

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("interrupts that turn on a cancel, and ends as cancelled", async () => {
        const wait = await startWithOwnTurn();
        await wait.completeChild();
        const interrupted: string[] = [];
        wait.appServer.turnInterrupt = async ({turnId}) => {
            interrupted.push(turnId);
            void wait.endOwnTurn("interrupted");
            return {};
        };
        (wait.agent as unknown as {sessions: Map<string, unknown>}).sessions.set(sessionId, wait.sessionState);

        await wait.agent.cancel({sessionId});

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "cancelled"});
        expect(interrupted).toEqual(["own-turn"]);
    });

    it.each([
        ["a used-up quota", "usageLimitExceeded" as const, -32003],
        ["a refused login", "unauthorized" as const, -32000],
    ])("fails with %s of that turn, without waiting for the subagent", async (_name, codexErrorInfo, code) => {
        const wait = await startWithOwnTurn();

        await wait.failOwnTurn(codexErrorInfo);

        await expect(wait.prompt).rejects.toMatchObject({code});
        expect(wait.childStates()).toEqual(["failed"]);
        expect(wait.publishedFailures()).toEqual([]);
    });

    it("answers with the failure of that turn, once", async () => {
        const wait = await startWithOwnTurn();

        await wait.failOwnTurn("badRequest");

        await expect(wait.prompt).resolves.toMatchObject({
            stopReason: "end_turn",
            _meta: {jetbrains: {air: {sessionFailure: {severity: "error", title: "The provider refused."}}}},
        });
        expect(wait.publishedFailures()).toEqual([]);
    });
});
