/**
 * Database rollout through the project's own Supabase CLI, without relinking it (docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md
 * §3). The command line is scripts/db-rollout.mjs:
 *
 *   npm run db:<staging|production> -- list                     supabase migration list
 *   npm run db:<staging|production> -- dry-run                  supabase db push --dry-run
 *   npm run db:<staging|production> -- push                     supabase db push --yes (after the approval in §3)
 *   npm run db:<staging|production> -- dump <absolute folder>   supabase db dump, then supabase db dump --data-only
 *
 * Since Engineering Phase E2C the CLI stays linked to STAGING, so a remote step passes the target's database URL as
 * --db-url: PHASE_E_STAGING_DB_URL (.env.staging.local) or PHASE_E_PRODUCTION_DB_URL (.env.production-db.local, created
 * for a rollout and deleted afterwards). The URL must pass the reset tools' guard (scripts/lib/showcase-target.mjs: the
 * target's project ref, port 5432, the matching user, TLS not turned off) and carry a password.
 *
 * The URL never goes on the operator's command line, both URL variables are removed from the CLI's environment, and the
 * URL and its password (as written, decoded, and percent-encoded the JavaScript way and the Go way) print as *** in
 * everything this tool writes, the CLI's own output included. The CLI's arguments do hold the URL while it runs, as with
 * any --db-url call. A CA file named by PHASE_E_*_DB_CA_FILE is read by the guard when set; the CLI makes its own
 * connection, so these steps do not need one.
 *
 * A dump writes <target>-schema-<UTC>.sql and <target>-data-<UTC>.sql into a folder that must be absolute, outside the
 * repository and outside OneDrive (the archive-root rule), then prints each file's size and SHA-256. A file that is
 * missing, empty or holds the URL or the password stops the run; nothing is deleted.
 *
 * Exit codes: 2 for a usage error or a refusal (the CLI never started); otherwise the CLI's own code; 1 when a dump fails
 * its checks. scripts/db-rollout.mjs sets them, never forcing them: process.exit() while a handle is still closing trips
 * a libuv assertion on Windows ("UV_HANDLE_CLOSING").
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { archiveRootProblems, sha256 } from "./showcase-archive.mjs";
import { PRODUCTION_DB_ENV, STAGING_DB_ENV, productionDbConfig, stagingDbConfig } from "./showcase-target.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const TAG = "[db-rollout]";

export const TARGETS = Object.freeze({
  staging: Object.freeze({ envName: STAGING_DB_ENV, config: stagingDbConfig }),
  production: Object.freeze({ envName: PRODUCTION_DB_ENV, config: productionDbConfig }),
});

/** The CLI's arguments for each single-run command; --db-url <url> is appended. */
export const COMMANDS = Object.freeze({
  list: Object.freeze(["migration", "list"]),
  "dry-run": Object.freeze(["db", "push", "--dry-run"]),
  push: Object.freeze(["db", "push", "--yes"]),
});

export const USAGE = "usage: npm run db:<staging|production> -- list | dry-run | push | dump <absolute folder>";

export class UsageError extends Error {}

// ---------------------------------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------------------------------

/**
 * { target, command, folder } from the arguments after the script name, or a UsageError. The messages never repeat
 * what was typed, in case a URL was pasted on the command line by mistake.
 */
export function parseArgs(argv) {
  let target = null;
  const positional = [];
  for (const arg of argv) {
    if (arg.startsWith("--target=")) {
      if (target !== null) throw new UsageError("--target is given more than once");
      target = arg.slice("--target=".length);
    } else if (arg.startsWith("-")) {
      throw new UsageError("unknown option: the only option is --target=staging|production (set by the npm script)");
    } else {
      positional.push(arg);
    }
  }
  if (!Object.hasOwn(TARGETS, target ?? "")) throw new UsageError("--target must be staging or production");
  const [command, ...rest] = positional;
  if (!command) throw new UsageError("no command given");
  if (command === "dump") {
    if (rest.length !== 1) throw new UsageError("dump takes one absolute folder");
    if (!path.isAbsolute(rest[0])) throw new UsageError("the dump folder must be an absolute path");
    return { target, command, folder: path.resolve(rest[0]) };
  }
  if (!Object.hasOwn(COMMANDS, command)) throw new UsageError("unknown command: use list, dry-run, push or dump");
  if (rest.length) throw new UsageError(`${command} takes no further arguments`);
  return { target, command, folder: null };
}

// ---------------------------------------------------------------------------------------------------------------------
// Masking
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A password escaped the way Go's url.UserPassword escapes it (the CLI is a Go program, so a URL it rebuilds looks like
 * this): letters, digits, - . _ ~ and $ & + , ; = stay; every other byte becomes %XX.
 */
export function goUserinfoEscape(value) {
  let out = "";
  for (const byte of Buffer.from(String(value), "utf8")) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9\-._~$&+,;=]/.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** Every form the URL's secret can be printed in, longest first, so a URL is masked whole before its password. */
export function secretsFor(url, password) {
  let written = "";
  try {
    written = new URL(url).password;
  } catch {
    // Not parseable: the raw value is still masked.
  }
  const forms = [url, written, password, encodeURIComponent(password), goUserinfoEscape(password)];
  return [...new Set(forms.filter((form) => typeof form === "string" && form.length > 0))].sort((a, b) => b.length - a.length);
}

export function redact(text, secrets) {
  let out = String(text);
  for (const secret of secrets) out = out.split(secret).join("***");
  return out;
}

/** Masks a stream's text one complete line at a time, so a secret split across chunks is still caught. */
export function lineRedactor(secrets, write) {
  let pending = "";
  return {
    write(chunk) {
      pending += chunk;
      const cut = pending.lastIndexOf("\n");
      if (cut === -1) return;
      write(redact(pending.slice(0, cut + 1), secrets));
      pending = pending.slice(cut + 1);
    },
    end() {
      if (pending) write(redact(pending, secrets));
      pending = "";
    },
  };
}

/** The secret forms of both URL variables as they are in the environment, so a message is masked even before the guard. */
function environmentSecrets(env) {
  const secrets = [];
  for (const { envName } of Object.values(TARGETS)) {
    const raw = String(env[envName] ?? "").trim();
    if (!raw) continue;
    let password = "";
    try {
      password = decodeURIComponent(new URL(raw).password);
    } catch {
      // Not parseable: the raw value is still masked.
    }
    secrets.push(...secretsFor(raw, password));
  }
  return mergeSecrets(secrets);
}

const mergeSecrets = (...lists) => [...new Set(lists.flat())].sort((a, b) => b.length - a.length);

// ---------------------------------------------------------------------------------------------------------------------
// Target, folder, files
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The target's URL after the guard, what it prints as, and every secret form; or an Error, whose message never holds
 * the URL, when the guard refuses it or it carries no password.
 */
export function targetDatabase(target, env, { readFile } = {}) {
  const { envName, config } = TARGETS[target];
  const cfg = config(env, { readFile });
  if (!cfg.password) throw new Error(`${envName} carries no password`);
  const url = String(env[envName]).trim();
  return { url, describe: cfg.describe, secrets: secretsFor(url, cfg.password) };
}

/** Why a dump folder is not acceptable, or [] (the archive-root rule: absolute, outside the repository, OneDrive and network shares). */
export function dumpFolderProblems(folder, { repoRoot = REPO_ROOT, env = process.env, resolveReal } = {}) {
  return archiveRootProblems(folder, { repoRoot, env, resolveReal }).map((problem) => problem.replace("the archive root", "the dump folder"));
}

/** The two dump runs, schema then data only, with files named by target and UTC second. */
export function dumpPlan(folder, target, at = new Date()) {
  const stamp = at.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const schema = path.join(folder, `${target}-schema-${stamp}.sql`);
  const data = path.join(folder, `${target}-data-${stamp}.sql`);
  return [
    { label: "schema", file: schema, args: ["db", "dump", "-f", schema] },
    { label: "data", file: data, args: ["db", "dump", "--data-only", "-f", data] },
  ];
}

/** A finished dump file's size and SHA-256, or why it fails: missing, empty, or holding the URL or the password. */
export function inspectDump(file, secrets, { readFile = readFileSync } = {}) {
  let bytes;
  try {
    bytes = readFile(file);
  } catch {
    return { problem: "the CLI finished but the file is missing" };
  }
  if (bytes.length === 0) return { problem: "the file is empty" };
  if (secrets.some((secret) => bytes.includes(secret))) return { problem: "the file contains the database URL or password: delete it" };
  return { size: bytes.length, sha256: sha256(bytes) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------------------------------------------------

const CLI_PACKAGES = {
  win32: { x64: ["windows-x64"], arm64: ["windows-arm64"] },
  darwin: { x64: ["darwin-x64"], arm64: ["darwin-arm64"] },
  linux: { x64: ["linux-x64", "linux-x64-musl"], arm64: ["linux-arm64", "linux-arm64-musl"] },
};

const localRequire = createRequire(import.meta.url);

/** The project's own Supabase CLI binary, found the way the npm `supabase` package's launcher finds it. */
export function supabaseCli({ platform = process.platform, arch = process.arch, resolvePackage = (name) => localRequire.resolve(name) } = {}) {
  for (const suffix of CLI_PACKAGES[platform]?.[arch] ?? []) {
    let dir;
    try {
      dir = path.dirname(resolvePackage(`@supabase/cli-${suffix}/package.json`));
    } catch {
      continue;
    }
    return { command: path.join(dir, "bin", platform === "win32" ? "supabase.exe" : "supabase"), prefix: [] };
  }
  throw new Error(`the project's Supabase CLI for ${platform}-${arch} is not installed (run npm ci)`);
}

/**
 * Run the CLI once with the URL as --db-url, its output masked line by line. Resolves to its exit code: 1 when it could
 * not start or was stopped by a signal.
 */
export function runCli(cli, args, { url, env, cwd = REPO_ROOT, secrets, out, err, spawnImpl = spawn }) {
  const childEnv = { ...env };
  for (const { envName } of Object.values(TARGETS)) delete childEnv[envName];
  const stdout = lineRedactor(secrets, (text) => out.write(text));
  const stderr = lineRedactor(secrets, (text) => err.write(text));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      stdout.end();
      stderr.end();
      resolve(code);
    };
    const failedToStart = (error) => {
      err.write(redact(`${TAG} the CLI did not start: ${error?.message ?? error}\n`, secrets));
      finish(1);
    };
    let child;
    try {
      child = spawnImpl(cli.command, [...cli.prefix, ...args, "--db-url", url], {
        cwd,
        env: childEnv,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      failedToStart(error);
      return;
    }
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => stdout.write(chunk));
    child.stderr.on("data", (chunk) => stderr.write(chunk));
    child.on("error", failedToStart);
    child.on("close", (code) => finish(code ?? 1));
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The command line
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The whole run. Returns the exit code; nothing it prints holds the URL or the password. Cheap checks come first, and
 * every refusal comes before the CLI starts: the arguments, the dump folder, the guard, then the binary.
 */
export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  out = process.stdout,
  err = process.stderr,
  cli,
  repoRoot = REPO_ROOT,
  now = () => new Date(),
  readFile,
  spawnImpl,
} = {}) {
  let secrets = environmentSecrets(env);
  const say = (text) => out.write(redact(`${TAG} ${text}\n`, secrets));
  const complain = (text) => err.write(redact(`${TAG} ${text}\n`, secrets));
  try {
    let request;
    try {
      request = parseArgs(argv);
    } catch (error) {
      if (!(error instanceof UsageError)) throw error;
      complain(`${error.message}\n${USAGE}`);
      return 2;
    }
    const { target, command, folder } = request;

    if (folder) {
      const problems = dumpFolderProblems(folder, { repoRoot, env });
      if (problems.length) {
        complain(`refusing: ${problems.join("; ")}`);
        return 2;
      }
    }

    let db;
    try {
      db = targetDatabase(target, env, { readFile });
    } catch (error) {
      complain(`refusing (${target}): ${error?.message ?? error}`);
      return 2;
    }
    secrets = mergeSecrets(db.secrets, secrets);

    let bin;
    try {
      bin = cli ?? supabaseCli();
    } catch (error) {
      complain(`refusing: ${error?.message ?? error}`);
      return 2;
    }
    if (!existsSync(bin.command)) {
      complain("refusing: the project's Supabase CLI binary is missing (run npm ci)");
      return 2;
    }

    const run = (args) => runCli(bin, args, { url: db.url, env, cwd: repoRoot, secrets, out, err, spawnImpl });
    if (command !== "dump") {
      const args = COMMANDS[command];
      say(`${target} ${command}: supabase ${args.join(" ")} --db-url *** (${db.describe})`);
      return await run(args);
    }

    mkdirSync(folder, { recursive: true });
    say(`${target} dump into ${folder} (${db.describe})`);
    for (const step of dumpPlan(folder, target, now())) {
      say(`${step.label}: supabase ${step.args.join(" ")} --db-url ***`);
      const code = await run(step.args);
      if (code !== 0) {
        complain(`the ${step.label} dump failed (exit ${code})`);
        return code;
      }
      const check = inspectDump(step.file, secrets);
      if (check.problem) {
        complain(`${step.label}: ${path.basename(step.file)}: ${check.problem}`);
        return 1;
      }
      say(`${step.label}: ${path.basename(step.file)}, ${check.size} bytes, sha256 ${check.sha256}`);
    }
    return 0;
  } catch (error) {
    complain(`failed: ${error?.message ?? error}`);
    return 1;
  }
}
