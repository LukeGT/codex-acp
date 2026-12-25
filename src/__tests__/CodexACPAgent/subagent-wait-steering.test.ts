import {describe, expect, it, vi} from "vitest";
import {sessionId, startPromptWaitingForSubagent} from "./subagent-wait-test-utils";

const steer = (text: string, joinSubagentWait: boolean) => ({
    sessionId,
    prompt: [{type: "text" as const, text}],
    _meta: {steering: {idleBehavior: "promptRequired" as const, ...(joinSubagentWait ? {joinSubagentWait: true as const} : {})}},
});

describe("steering a prompt that waits for its subagents", () => {
    it("answers the message in a new turn and keeps the prompt open for the subagent", async () => {
        const wait = await startPromptWaitingForSubagent();

        await expect(wait.agent.executeOrQueueSteeringRequest(steer("How is it going?", true)))
            .resolves.toEqual({outcome: "injected"});
        expect(wait.appServer.turnStart).toHaveBeenCalledTimes(2);
        await wait.completeTurn(2);
        expect(wait.isSettled()).toBe(false);

        await wait.completeChild();
        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
        expect(wait.childStates()).toEqual(["completed"]);
    });

    it("ends after the new turn when the subagent ended during it", async () => {
        const wait = await startPromptWaitingForSubagent();

        await wait.agent.executeOrQueueSteeringRequest(steer("How is it going?", true));
        await wait.completeChild();
        expect(wait.isSettled()).toBe(false);

        await wait.completeTurn(2);
        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });

    it.each([
        ["without the option", "How is it going?", false],
        ["for a slash command", "/status", true],
    ])("leaves the message with the client %s", async (_case, text, joinSubagentWait) => {
        const wait = await startPromptWaitingForSubagent();
        wait.appServer.turnSteer = vi.fn().mockRejectedValue(new Error("no active turn to steer"));

        await expect(wait.agent.executeOrQueueSteeringRequest(steer(text, joinSubagentWait)))
            .resolves.toEqual({outcome: "promptRequired", reason: "noRunningTurn"});
        expect(wait.appServer.turnStart).toHaveBeenCalledTimes(1);

        await wait.completeChild();
        await expect(wait.prompt).resolves.toMatchObject({stopReason: "end_turn"});
    });
});
