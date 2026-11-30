import { ROLES, type AgentRole, type TraceEvent, type ValidationIssue } from "./types";

type RecordValue = Record<string, unknown>;
type Projection = { events: TraceEvent[]; runId: string } | { issue: ValidationIssue };

const record = (x: unknown): x is RecordValue => typeof x === "object" && x !== null && !Array.isArray(x);
const nonempty = (x: unknown): x is string => typeof x === "string" && x.trim() !== "";
const role = (x: unknown): x is AgentRole => ROLES.some(value => value === x);

function invalid(path: string, reason: string): Projection {
  return { issue: { code: "BAD_SWARMOS_EXPORT", path, message: `${path}: ${reason}` } };
}

// SwarmOS writes datetime.now(timezone.utc).isoformat(), with optional microseconds.
// Replay displays milliseconds. Keep the original timestamp in the operation details.
function utc(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
  if (!m) return null;
  const iso = `${m[1]}.${(m[2] ?? "").padEnd(3, "0").slice(0, 3)}Z`;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString() === iso ? iso : null;
}

/** Project the native v1 operation log onto the viewer's existing call/result and handoff model. */
export function projectSwarmSummary(summary: RecordValue): Projection {
  if (summary.schema_version !== 1) return invalid("schema_version", "expected SwarmOS run-summary version 1");
  if (!nonempty(summary.run_id)) return invalid("run_id", "expected a run ID");
  if (!nonempty(summary.termination) || summary.completed !== (summary.termination === "completed")) {
    return invalid("termination", "expected a termination status consistent with completed");
  }
  if (!nonempty(summary.message)) return invalid("message", "expected the terminal diagnostic");
  if (!Array.isArray(summary.traces) || summary.traces.length < 2) {
    return invalid("traces", "expected at least one operation followed by a termination");
  }

  const terminal = summary.traces.at(-1);
  if (!record(terminal) || terminal.kind !== "termination" || terminal.sequence !== summary.traces.length
      || terminal.status !== summary.termination || !utc(terminal.timestamp)) {
    return invalid("traces", "final termination must agree with the summary and have a UTC timestamp");
  }

  const events: TraceEvent[] = [];
  let previousRole: AgentRole | undefined;
  let previousId: string | null = null;
  for (let i = 0; i < summary.traces.length - 1; i++) {
    const op: unknown = summary.traces[i];
    const prefix = `traces[${i}]`;
    if (!record(op) || op.kind !== "operation" || op.sequence !== i + 1) {
      return invalid(prefix, "expected operations in contiguous source sequence order starting at 1");
    }
    if (!role(op.role) || !nonempty(op.tool) || !nonempty(op.detail)) {
      return invalid(prefix, "expected a known role, tool name and operation detail");
    }
    const timestamp = utc(op.started_at);
    if (!timestamp || typeof op.duration_ms !== "number" || !Number.isFinite(op.duration_ms) || op.duration_ms < 0) {
      return invalid(prefix, "expected a UTC start and a finite nonnegative duration_ms");
    }
    if (op.status !== "succeeded" && op.status !== "rejected") return invalid(prefix, "unknown operation status");
    const last = i === summary.traces.length - 2;
    if (op.status === "rejected" && (!last || summary.completed || op.detail !== summary.termination)) {
      return invalid(prefix, "a rejected operation must match the final termination");
    }

    const key = `s${i + 1}`;
    const source = { sourceSequence: i + 1 };
    if (previousRole !== undefined && previousRole !== op.role) {
      const handoffId = `${key}-handoff`;
      events.push({ sequence: events.length + 1, eventId: handoffId, timestamp, agentRole: previousRole,
        eventType: "handoff", outcome: "success", parentEventId: previousId, relatedEventId: null,
        details: { ...source, toAgentRole: op.role, message: "Role transition inferred from consecutive SwarmOS operations." } });
      previousId = handoffId;
    }
    const callId = `${key}-call`;
    events.push({ sequence: events.length + 1, eventId: callId, timestamp, agentRole: op.role,
      eventType: "tool_call", outcome: "started", parentEventId: previousId, relatedEventId: null,
      details: { ...source, toolName: op.tool, path: "not recorded", sourceStartedAt: op.started_at } });
    // The exporter records elapsed duration, not a second wall-clock reading.
    const end = new Date(Date.parse(timestamp) + op.duration_ms);
    if (!Number.isFinite(end.getTime()) || end.getUTCFullYear() > 9999) return invalid(prefix, "duration exceeds timestamp range");
    const failed = op.status === "rejected";
    const resultId = `${key}-result`;
    events.push({ sequence: events.length + 1, eventId: resultId, timestamp: end.toISOString(), agentRole: op.role,
      eventType: "tool_result", outcome: failed ? "failure" : "success", parentEventId: callId, relatedEventId: callId,
      details: { ...source, sourceStatus: op.status, durationMs: op.duration_ms, detail: op.detail,
        ...(last ? { termination: terminal.status, terminationTimestamp: terminal.timestamp, message: summary.message } : {}),
        ...(failed ? { errorCode: op.detail } : {}) } });
    previousId = resultId;
    previousRole = op.role;
  }
  return { runId: summary.run_id, events };
}
