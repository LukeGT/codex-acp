import {expect, vi} from "vitest";
import {AgentMode} from "../../AgentMode";
import {createCodexMockTestFixture, createTestSessionState} from "../acp-test-utils";
import {ACPSessionConnection} from "../../ACPSessionConnection";
import {CodexSubagentEventRouter} from "../../subagents/CodexSubagentEventRouter";

export const sessionId = "test-session-id";

/** An AIR v1 prompt whose turn completed while its subagent `child-1` runs. */
export async function startPromptWaitingForSubagent(promptMeta?: Record<string, unknown>, airCapabilities?: string[]) {
    const wait = await startPromptWithSubagent(promptMeta, airCapabilities);
    await wait.completeTurn(1);
    return wait;
}

/** An AIR v1 prompt whose first turn still runs, as does its subagent `child-1`. */
export async function startPromptWithSubagent(promptMeta?: Record<string, unknown>, airCapabilities: string[] = []) {
    const fixture = createCodexMockTestFixture();
    const sessionState = createTestSessionState({
        sessionId,
        currentModelId: "model-id[effort]",
        agentMode: AgentMode.DEFAULT_AGENT_MODE,
    });
    const agent = fixture.getCodexAcpAgent();
    await agent.initialize({
        protocolVersion: 1,
        clientCapabilities: {_meta: {jetbrains: {air: {version: 1, capabilities: ["nativeSubagentSessions", ...airCapabilities]}}}},
    });
    sessionState.subagents = new CodexSubagentEventRouter(
        sessionId,
        true,
        new ACPSessionConnection(fixture.getAcpConnection(), sessionId),
        () => {},
        () => ({currentModel: null, availableModels: []}),
    );
    vi.spyOn(agent, "getSessionState").mockReturnValue(sessionState);

    const turns: Array<{end: (status: "completed" | "failed") => Promise<() => void>}> = [];
    const appServer = fixture.getCodexAppServerClient();
    const completions = new Map<string, Promise<unknown>>();
    appServer.turnStart = vi.fn().mockImplementation(async () => {
        const id = `turn-${turns.length + 1}`;
        const turn = {
            id, items: [], clientTurnId: null, rootTurnId: null, itemsView: "notLoaded" as const,
            status: "inProgress" as const, error: null, startedAt: null, completedAt: null, durationMs: null,
        };
        let resolve!: (value: unknown) => void;
        completions.set(id, new Promise(r => { resolve = r; }));
        turns.push({
            end: async status => {
                const params = {threadId: sessionId, turn: {...turn, status}};
                await fixture.sendServerNotification({method: "turn/completed", params});
                return () => resolve(params);
            },
        });
        return {turn};
    });
    appServer.awaitTurnCompleted = vi.fn().mockImplementation((_threadId: string, turnId: string) => completions.get(turnId));

    const spawn = (status: "running" | "completed") => fixture.sendServerNotification({
        method: status === "running" ? "item/started" : "item/completed",
        params: {
            threadId: sessionId,
            turnId: "turn-1",
            ...(status === "running" ? {startedAtMs: 0} : {completedAtMs: 0}),
            item: {
                type: "collabAgentToolCall",
                id: "spawn",
                tool: "spawnAgent",
                status: status === "running" ? "inProgress" : "completed",
                senderThreadId: sessionId,
                receiverThreadIds: ["child-1"],
                prompt: "Child task",
                model: null,
                reasoningEffort: null,
                agentsStates: {"child-1": {status, message: null}},
            },
        },
    });
    const activity = () => fixture.sendServerNotification({
        method: "item/started",
        params: {
            threadId: sessionId,
            turnId: "turn-1",
            startedAtMs: 0,
            item: {
                type: "subAgentActivity",
                model: null,
                reasoningEffort: null,
                id: "activity-child",
                kind: "started",
                agentThreadId: "child-1",
                agentPath: "/root/researcher",
            },
        },
    });
    const drain = async () => {
        await fixture.getCodexAcpClient().waitForSessionNotifications(sessionId);
        // Not a timeout, which a test may hold back with fake timers.
        await new Promise(resolve => setImmediate(resolve));
    };
    const childStates = () => fixture.getAcpConnectionEvents([])
        .filter(event => event.method === "sessionUpdate"
            && event.args[0].update.sessionUpdate === "subagent_state_update")
        .map(event => event.args[0].update.state);

    const prompt = agent.prompt({
        sessionId,
        prompt: [{type: "text", text: "Delegate work"}],
        ...(promptMeta === undefined ? {} : {_meta: promptMeta}),
    });
    let settled = false;
    void prompt.finally(() => { settled = true; }).catch(() => {});
    await vi.waitFor(() => expect(appServer.turnStart).toHaveBeenCalled());
    await spawn("running");
    await activity();
    await drain();

    /** Reports the end of a turn, and returns what lets its prompt go on from there. */
    const endTurn = async (number: number, status: "completed" | "failed" = "completed") => {
        const release = await turns[number - 1]!.end(status);
        await drain();
        return async () => { release(); await drain(); };
    };

    return {
        fixture,
        agent,
        appServer,
        sessionState,
        prompt,
        isSettled: () => settled,
        endTurn,
        completeTurn: async (number: number) => { await (await endTurn(number))(); },
        completeChild: async () => { await spawn("completed"); await drain(); },
        childStates,
        drain,
    };
}
