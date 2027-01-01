import {describe, expect, it} from "vitest";
import {sessionId, startPromptWaitingForSubagent} from "./subagent-wait-test-utils";

describe("a prompt that does not wait for subagents", () => {
    it("ends with its turn and leaves the subagent running", async () => {
        const wait = await startPromptWaitingForSubagent({codex: {waitForSubagents: false}});

        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
        expect(wait.childStates()).toEqual([]);
        expect(wait.sessionState.subagents.hasOutstanding()).toBe(true);

        await wait.completeChild();
        expect(wait.childStates()).toEqual(["completed"]);
    });

    it("leaves a later waiting prompt to wait for that subagent", async () => {
        const wait = await startPromptWaitingForSubagent({codex: {waitForSubagents: false}});
        await wait.prompt;

        const next = wait.agent.prompt({sessionId, prompt: [{type: "text", text: "Check on it"}]});
        let settled = false;
        void next.finally(() => { settled = true; });
        await wait.drain();
        await wait.completeTurn(2);
        expect(settled).toBe(false);

        await wait.completeChild();
        await expect(next).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it("finishes the subagent when the session closes", async () => {
        const wait = await startPromptWaitingForSubagent({codex: {waitForSubagents: false}});
        await wait.prompt;

        (wait.agent as unknown as {sessions: Map<string, unknown>}).sessions.set(sessionId, wait.sessionState);

        await wait.agent.closeSession({sessionId});

        expect(wait.childStates()).toEqual(["cancelled"]);
    });
});
