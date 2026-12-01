/**
 * A stand-in for the Supabase CLI in scripts/lib/db-rollout.test.mjs: no database, no network.
 *
 * It echoes its arguments and its decoded password, says whether either database-URL variable reached its environment,
 * and writes the --db-url value to stderr in two halves 25 ms apart, so the parent's masking is tested across chunks.
 * With -f <file> it writes a small dump; FAKE_CLI_DUMP_SECRET=1 puts the URL inside it. FAKE_CLI_EXIT sets its exit code.
 */
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const at = args.indexOf("--db-url");
const url = at === -1 ? "" : args[at + 1];
let password = "";
try {
  password = decodeURIComponent(new URL(url).password);
} catch {
  // no usable URL: nothing to decode
}
const seen = (name) => (name in process.env ? "present" : "absent");

process.stdout.write(`args: ${args.join(" ")}\n`);
process.stdout.write(`env: PHASE_E_STAGING_DB_URL ${seen("PHASE_E_STAGING_DB_URL")}, PHASE_E_PRODUCTION_DB_URL ${seen("PHASE_E_PRODUCTION_DB_URL")}\n`);
process.stdout.write(`password: ${password}\n`);
const half = Math.floor(url.length / 2);
process.stderr.write(`connecting to ${url.slice(0, half)}`);
setTimeout(() => {
  process.stderr.write(`${url.slice(half)}\nno newline at the end`);
  const file = args.indexOf("-f");
  if (file !== -1) writeFileSync(args[file + 1], `-- fake dump\n${process.env.FAKE_CLI_DUMP_SECRET === "1" ? url : "select 1;"}\n`);
  process.exitCode = Number(process.env.FAKE_CLI_EXIT || 0);
}, 25);
