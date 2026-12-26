import {describe, expect, it} from "vitest";
import {CodexSubagentEventRouter} from "../../subagents/CodexSubagentEventRouter";

describe("subagent wait timeout", () => {
    it.each([
        [undefined, 600_000],
        ["", 600_000],
        ["soon", 600_000],
        ["0", 600_000],
        ["-1", 600_000],
        ["86400000", 86_400_000],
        ["3000000000", 2_147_483_647],
    ])("reads %j as %d ms", (value, expected) => {
        expect(CodexSubagentEventRouter.waitTimeoutMs({CODEX_ACP_SUBAGENT_WAIT_TIMEOUT_MS: value})).toBe(expected);
    });
});
