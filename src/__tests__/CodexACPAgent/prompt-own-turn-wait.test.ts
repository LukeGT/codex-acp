import {describe, expect, it} from "vitest";
import {sessionId, startPromptWaitingForSubagent} from "./subagent-wait-test-utils";

describe("a prompt waiting for subagents while Codex runs a turn of its own", () => {
    async function startWithOwnTurn() {
        const wait = await startPromptWaitingForSubagent();
        const turn = {
            id: "own-turn", items: [], clientTurnId: null, rootTurnId: null, itemsView: "notLoaded" as const,
            status: "inProgress" as const, error: null, startedAt: null, completedAt: null, durationMs: null,
        };
        const notify = async (method: "turn/started" | "turn/completed", status: "inProgress" | "completed" | "interrupted") => {
            await wait.fixture.sendServerNotification({method, params: {threadId: sessionId, turn: {...turn, status}}});
            await wait.drain();
        };
        await notify("turn/started", "inProgress");
        await wait.completeChild();
        return {...wait, endOwnTurn: (status: "completed" | "interrupted") => notify("turn/completed", status)};
    }

    it("ends only once that turn has ended", async () => {
        const wait = await startWithOwnTurn();
        expect(wait.isSettled()).toBe(false);

        await wait.endOwnTurn("completed");

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("interrupts that turn on a cancel, and ends as cancelled", async () => {
        const wait = await startWithOwnTurn();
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
});
