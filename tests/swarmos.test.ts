import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateTraceText } from "../src/validate";

const bytes = readFileSync("fixtures/swarmos-rejection-v1.json");
const source = JSON.parse(bytes.toString("utf8"));

describe("SwarmOS v1 run-summary import", () => {
  it("imports the unchanged recording and labels the inferred transition", () => {
    expect(createHash("sha256").update(bytes).digest("hex"))
      .toBe("4dcaeba5d260f31df9fe20cc826b88a7519381386b175cf8987b94987ade8141");
    const result = validateTraceText(bytes.toString("utf8"));
    if (!result.ok) throw Error(JSON.stringify(result.issues));
    const { trace } = result;
    expect(trace.runId).toBe(source.run_id);
    expect(trace.events).toHaveLength(10);
    expect(trace.events.slice(-3)).toMatchObject([
      { eventId: "s4-handoff", agentRole: "implementer", details: { toAgentRole: "reviewer", sourceSequence: 4 } },
      { eventId: "s4-call", agentRole: "reviewer", parentEventId: "s4-handoff", details: { toolName: "run_tests" } },
      { eventId: "s4-result", outcome: "failure", relatedEventId: "s4-call",
        details: { sourceStatus: "rejected", errorCode: "acceptance_failed", message: source.message } },
    ]);
    expect(trace.events[7]!.details.message).toContain("inferred");
  });

  it.each([
    ["unsupported version", { schema_version: 2 }],
    ["missing terminal", { traces: source.traces.slice(0, -1) }],
    ["inconsistent completion", { completed: true }],
    ["gap", { traces: source.traces.slice(1) }],
    ["bad date", { traces: [{ ...source.traces[0], started_at: "2026-02-30T00:00:00Z" }, ...source.traces.slice(1)] }],
    ["unknown role", { traces: [{ ...source.traces[0], role: "unknown" }, ...source.traces.slice(1)] }],
  ])("rejects %s without replaying a partial run", (_name, change) => {
    const r = validateTraceText(JSON.stringify({ ...source, ...change }));
    expect(r).toMatchObject({ ok: false, issues: [{ code: "BAD_SWARMOS_EXPORT" }] });
  });
});
