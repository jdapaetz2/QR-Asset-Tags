/**
 * Engineering Phase E5B — the batch's run log: one JSON line per onboarding command, appended to
 * <batch>\check\run-log.jsonl by scripts/onboarding/batch.mjs and scripts/phase-e/intake/onboard.mjs.
 *
 * It records machine time only (when a command started and ended, how long it took, its exit code and a few counts),
 * so a rehearsal or a real batch can tell automated runtime apart from hands-on minutes (the `time` command) and from
 * time waiting on the customer. It never records secrets, URLs with keys, customer contact details or file contents:
 * flags are kept by name, with file paths reduced to their base names.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const RUN_LOG = "run-log.jsonl";
export const RUN_LOG_SCHEMA = "mulemark-onboarding-run/1.0";

/** Flags worth keeping in the log: names and harmless values only (paths shortened to their file name). */
const KEEP_VALUE = new Set(["batch", "model", "activity", "minutes", "fail-after", "exclude", "chunk", "adopt", "distinct", "update", "stage"]);
const PATH_VALUE = new Set(["approved-plan", "plan", "list", "root"]);

export function loggedFlags(flags = {}) {
  const out = {};
  for (const [name, value] of Object.entries(flags)) {
    if (value === true) out[name] = true;
    else if (PATH_VALUE.has(name)) out[name] = path.basename(String(value));
    else if (KEEP_VALUE.has(name)) out[name] = String(value).slice(0, 200);
    else out[name] = "(set)";
  }
  return out;
}

/** Append one run to <batchDir>\check\run-log.jsonl. Never throws: a log that cannot be written must not fail a command. */
export function appendRun(batchDir, run) {
  try {
    const dir = path.join(batchDir, "check");
    mkdirSync(dir, { recursive: true });
    const started = run.started_at instanceof Date ? run.started_at : new Date(run.started_at);
    const ended = run.ended_at instanceof Date ? run.ended_at : new Date(run.ended_at ?? Date.now());
    const line = {
      schema: RUN_LOG_SCHEMA,
      tool: run.tool,
      command: run.command,
      target: run.target ?? null,
      flags: loggedFlags(run.flags),
      started_at: started.toISOString(),
      ended_at: ended.toISOString(),
      ms: Math.max(0, ended.getTime() - started.getTime()),
      exit: run.exit ?? null,
      commit: run.commit ?? null,
      clean: run.clean ?? null,
      facts: run.facts && Object.keys(run.facts).length ? run.facts : undefined,
    };
    appendFileSync(path.join(dir, RUN_LOG), `${JSON.stringify(line)}\n`);
    return true;
  } catch {
    return false;
  }
}

/** Every run in a batch's log, oldest first (unreadable lines are skipped). */
export function readRuns(batchDir) {
  const file = path.join(batchDir, "check", RUN_LOG);
  if (!existsSync(file)) return [];
  const runs = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      runs.push(JSON.parse(line));
    } catch {
      // a half-written line (a crash mid-append) is skipped, never fatal
    }
  }
  return runs;
}

/** Total machine time per command: [{ command, runs, ms }], in first-seen order. */
export function runTotals(runs) {
  const totals = new Map();
  for (const r of runs) {
    const key = String(r.command);
    const t = totals.get(key) ?? { command: key, runs: 0, ms: 0 };
    t.runs += 1;
    t.ms += Number(r.ms) || 0;
    totals.set(key, t);
  }
  return [...totals.values()];
}
