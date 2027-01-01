import {afterEach, describe, expect, it, vi} from "vitest";
import {sessionId, startPromptWaitingForSubagent, startPromptWithSubagent} from "./subagent-wait-test-utils";

type Wait = Awaited<ReturnType<typeof startPromptWithSubagent>>;

const turn = (id: string, status: "inProgress" | "completed" | "interrupted" | "failed") => ({
    id, items: [], clientTurnId: null, rootTurnId: null, itemsView: "notLoaded" as const,
    status, error: null, startedAt: null, completedAt: null, durationMs: null,
});

const notify = async (wait: Wait, method: "turn/started" | "turn/completed", threadId: string, id: string,
                      status: "inProgress" | "completed" | "interrupted" | "failed") => {
    await wait.fixture.sendServerNotification({method, params: {threadId, turn: turn(id, status)}});
    await wait.drain();
};
const endChildTurn = (wait: Wait, status: "completed" | "interrupted" | "failed" = "completed") =>
    notify(wait, "turn/completed", "child-1", "child-turn", status);

function wakes(wait: Wait, enabled: boolean) {
    wait.appServer.configRead = vi.fn().mockResolvedValue({config: {features: {wake_on_agent_messages: enabled}}});
}

async function startWaiting(enabled = true) {
    const wait = await startPromptWaitingForSubagent();
    wakes(wait, enabled);
    holdTimers();
    return wait;
}

/** Keeps the wait's time limit from passing unless a test advances it, however slow the host is. */
const holdTimers = () => vi.useFakeTimers({toFake: ["setTimeout", "clearTimeout"]});

describe("a prompt whose subagent has ended waits for the reply that Codex starts", () => {
    afterEach(() => vi.useRealTimers());

    it.each(["completed", "failed"] as const)("stays open for the reply to a %s subagent", async status => {
        const wait = await startWaiting();
        await endChildTurn(wait, status);
        expect(wait.isSettled()).toBe(false);

        await notify(wait, "turn/started", sessionId, "reply", "inProgress");
        expect(wait.isSettled()).toBe(false);
        await notify(wait, "turn/completed", sessionId, "reply", "completed");

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("ends after the time limit when Codex starts no reply", async () => {
        const wait = await startWaiting();
        await endChildTurn(wait);
        await vi.advanceTimersByTimeAsync(999);
        expect(wait.isSettled()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
        expect(vi.getTimerCount()).toBe(0);
    });

    it("ends at once for an interrupted subagent", async () => {
        const wait = await startWaiting();
        await endChildTurn(wait, "interrupted");

        expect(wait.isSettled()).toBe(true);
    });

    it("ends at once when Codex does not wake for agent messages", async () => {
        const wait = await startWaiting(false);
        await endChildTurn(wait);

        expect(wait.isSettled()).toBe(true);
    });

    it("ends at once when the config cannot be read", async () => {
        const wait = await startWaiting();
        wait.appServer.configRead = vi.fn().mockRejectedValue(new Error("config/read failed"));
        await endChildTurn(wait);

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("ends the wait on a cancel while the config read hangs", async () => {
        const wait = await startWaiting();
        wait.appServer.configRead = vi.fn().mockReturnValue(new Promise(() => {}));
        await endChildTurn(wait);
        expect(wait.isSettled()).toBe(false);

        (wait.agent as unknown as {sessions: Map<string, unknown>}).sessions.set(sessionId, wait.sessionState);
        await wait.agent.cancel({sessionId});

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "cancelled"});
    });

    it("ends at once when the turn that waited for the subagent has its result", async () => {
        const wait = await startPromptWithSubagent();
        wakes(wait, true);
        await endChildTurn(wait);
        await wait.fixture.sendServerNotification({
            method: "item/completed",
            params: {
                threadId: sessionId, turnId: "turn-1", completedAtMs: 0,
                item: {
                    type: "collabAgentToolCall", id: "wait", tool: "wait", status: "completed",
                    senderThreadId: sessionId, receiverThreadIds: [], prompt: null, model: null,
                    reasoningEffort: null, agentsStates: {},
                },
            },
        });
        await wait.completeTurn(1);

        expect(wait.isSettled()).toBe(true);
        expect(wait.appServer.configRead).not.toHaveBeenCalled();
    });

    it("ends the wait on a cancel", async () => {
        const wait = await startWaiting();
        await endChildTurn(wait);

        (wait.agent as unknown as {sessions: Map<string, unknown>}).sessions.set(sessionId, wait.sessionState);
        await wait.agent.cancel({sessionId});

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "cancelled"});
    });

    it("ends the wait on a message, which runs as the next turn", async () => {
        const wait = await startWaiting();
        await endChildTurn(wait);

        await expect(wait.agent.executeOrQueueSteeringRequest({
            sessionId,
            prompt: [{type: "text", text: "How is it going?"}],
            _meta: {steering: {idleBehavior: "promptRequired", joinSubagentWait: true}},
        })).resolves.toEqual({outcome: "injected"});
        await notify(wait, "turn/started", sessionId, "turn-2", "inProgress");
        await wait.completeTurn(2);

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("does not delay a prompt that does not wait for subagents", async () => {
        const wait = await startPromptWithSubagent({codex: {waitForSubagents: false}});
        wakes(wait, true);
        await endChildTurn(wait);
        await wait.completeTurn(1);

        expect(wait.isSettled()).toBe(true);
    });
});
