import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import {
  COMMANDS,
  REPO_ROOT,
  dumpFolderProblems,
  dumpPlan,
  goUserinfoEscape,
  lineRedactor,
  main,
  parseArgs,
  redact,
  secretsFor,
  supabaseCli,
} from "./db-rollout.mjs";
import { PRODUCTION_DB_CA_ENV, PRODUCTION_DB_ENV, PRODUCTION_REF, STAGING_DB_CA_ENV, STAGING_DB_ENV, STAGING_REF } from "./showcase-target.mjs";

// The no-relink database rollout tool (docs/PRODUCTION_DEPLOYMENT_RUNBOOK.md §3). Every URL below is made up, with a
// fake password; no test reaches a database or the network. The stand-in CLI is node running
// fixtures/fake-supabase-cli.mjs.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_CLI = { command: process.execPath, prefix: [path.join(HERE, "fixtures", "fake-supabase-cli.mjs")] };

const PASSWORD = "fake-p@ss/w0rd!";
const WRITTEN = "fake-p%40ss%2Fw0rd!"; // the password as written in the URL
const GO_FORM = "fake-p%40ss%2Fw0rd%21"; // as Go's url.UserPassword would print it
const POOLER = "aws-0-ca-central-1.pooler.supabase.com";
const urlFor = (ref, { password = WRITTEN, port = 5432 } = {}) => `postgresql://postgres.${ref}:${password}@${POOLER}:${port}/postgres`;
const PROD_URL = urlFor(PRODUCTION_REF);
const STAGING_URL = urlFor(STAGING_REF);
const SECRET_FORMS = [PROD_URL, STAGING_URL, PASSWORD, WRITTEN, GO_FORM];

function expectNoSecret(text) {
  for (const secret of SECRET_FORMS) expect(text).not.toContain(secret);
}

/** This process's environment (node needs it to start on Windows) with the database variables replaced. */
function envWith(values = {}) {
  return {
    ...process.env,
    [STAGING_DB_ENV]: "",
    [PRODUCTION_DB_ENV]: "",
    [STAGING_DB_CA_ENV]: "",
    [PRODUCTION_DB_CA_ENV]: "",
    FAKE_CLI_EXIT: "",
    FAKE_CLI_DUMP_SECRET: "",
    ...values,
  };
}

function sink() {
  let text = "";
  return {
    write(chunk) {
      text += chunk;
      return true;
    },
    get text() {
      return text;
    },
  };
}

async function run(argv, { env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL }), ...options } = {}) {
  const out = sink();
  const err = sink();
  const code = await main({ argv, env, out, err, cli: FAKE_CLI, ...options });
  return { code, out: out.text, err: err.text, all: out.text + err.text };
}

/** A spawn that fails the test if the CLI is ever started. */
const NEVER = () => {
  throw new Error("the CLI must not start");
};

/** A spawn whose child fails to start the way a missing binary does, with the URL in the error message. */
const failingStart = (message) => () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  setImmediate(() => {
    child.emit("error", new Error(message));
    child.emit("close", null);
  });
  return child;
};

const messageOf = (fn) => {
  try {
    fn();
  } catch (error) {
    return error.message;
  }
  throw new Error("expected a refusal");
};

describe("parseArgs", () => {
  const folder = path.resolve(os.tmpdir(), "db-dumps");

  it("reads the target and one command", () => {
    expect(parseArgs(["--target=production", "list"])).toEqual({ target: "production", command: "list", folder: null });
    expect(parseArgs(["--target=staging", "dry-run"])).toEqual({ target: "staging", command: "dry-run", folder: null });
    expect(parseArgs(["--target=production", "push"])).toEqual({ target: "production", command: "push", folder: null });
    expect(parseArgs(["--target=staging", "dump", folder])).toEqual({ target: "staging", command: "dump", folder });
  });

  it("refuses anything else", () => {
    const refusals = [
      [[], /--target must be staging or production/],
      [["list"], /--target must be staging or production/],
      [["--target=prod", "list"], /--target must be staging or production/],
      [["--target=staging", "--target=production", "list"], /more than once/],
      [["--target=staging"], /no command/],
      [["--target=staging", "migrate"], /unknown command/],
      [["--target=staging", "list", "extra"], /takes no further arguments/],
      [["--target=production", "push", "--debug"], /unknown option/],
      [["--target=staging", "dump"], /one absolute folder/],
      [["--target=staging", "dump", folder, folder], /one absolute folder/],
      [["--target=staging", "dump", "relative-folder"], /absolute path/],
    ];
    for (const [argv, message] of refusals) expect(() => parseArgs(argv), argv.join(" ")).toThrow(message);
  });

  it("never repeats a URL pasted on the command line", () => {
    expectNoSecret(messageOf(() => parseArgs(["--target=production", PROD_URL])));
    expectNoSecret(messageOf(() => parseArgs(["--target=production", "list", `--db-url=${PROD_URL}`])));
  });

  it("maps each command to the CLI's own arguments", () => {
    expect(COMMANDS).toEqual({ list: ["migration", "list"], "dry-run": ["db", "push", "--dry-run"], push: ["db", "push", "--yes"] });
    const schema = path.join(folder, "production-schema-20261201T001801Z.sql");
    const data = path.join(folder, "production-data-20261201T001801Z.sql");
    expect(dumpPlan(folder, "production", new Date("2026-12-01T00:18:01.123Z"))).toEqual([
      { label: "schema", file: schema, args: ["db", "dump", "-f", schema] },
      { label: "data", file: data, args: ["db", "dump", "--data-only", "-f", data] },
    ]);
  });
});

describe("masking", () => {
  it("lists every printable form of the secret, longest first", () => {
    const secrets = secretsFor(PROD_URL, PASSWORD);
    expect(secrets[0]).toBe(PROD_URL);
    expect([...secrets].sort()).toEqual([PROD_URL, PASSWORD, WRITTEN, GO_FORM].sort());
    expect(secrets.every((secret, i) => i === 0 || secrets[i - 1].length >= secret.length)).toBe(true);
  });

  it("escapes a password the way Go's url.UserPassword does", () => {
    expect(goUserinfoEscape("a!*'()b")).toBe("a%21%2A%27%28%29b");
    expect(goUserinfoEscape("$&+,;=-._~Az9")).toBe("$&+,;=-._~Az9");
    expect(goUserinfoEscape("@/?: é")).toBe("%40%2F%3F%3A%20%C3%A9");
    expect(goUserinfoEscape(PASSWORD)).toBe(GO_FORM);
  });

  it("masks every form and leaves the rest alone", () => {
    const text = `url ${PROD_URL} raw ${PASSWORD} written ${WRITTEN} go ${GO_FORM} end`;
    expect(redact(text, secretsFor(PROD_URL, PASSWORD))).toBe("url *** raw *** written *** go *** end");
  });

  it("masks a secret split across chunks and flushes the last partial line", () => {
    const written = [];
    const stream = lineRedactor(secretsFor(PROD_URL, PASSWORD), (text) => written.push(text));
    stream.write(`connecting to ${PROD_URL.slice(0, 20)}`);
    expect(written).toEqual([]);
    stream.write(`${PROD_URL.slice(20)}\nnext ${PASSWORD.slice(0, 4)}`);
    stream.write(`${PASSWORD.slice(4)} no newline`);
    stream.end();
    expect(written.join("")).toBe("connecting to ***\nnext *** no newline");
  });
});

describe("dumpFolderProblems", () => {
  const env = { OneDrive: path.resolve(os.tmpdir(), "OneDrive - Employer") };
  const resolveReal = (target) => target;

  it("accepts a folder outside the repository, including a sibling whose name starts with the repository's", () => {
    expect(dumpFolderProblems(path.resolve(os.tmpdir(), "Mulemark-Ops-Archive", "db-dumps"), { env, resolveReal })).toEqual([]);
    expect(dumpFolderProblems(`${REPO_ROOT}-dumps`, { env, resolveReal })).toEqual([]);
  });

  it("refuses the repository, OneDrive and relative paths", () => {
    expect(dumpFolderProblems(path.join(REPO_ROOT, "qa-artifacts", "dumps"), { env, resolveReal })).toContain("the dump folder is inside the repository");
    expect(dumpFolderProblems(path.join(env.OneDrive, "dumps"), { env, resolveReal })).toContain("the dump folder is inside a OneDrive folder (OneDrive)");
    expect(dumpFolderProblems("dumps", { env, resolveReal })).toEqual(["the dump folder must be an absolute path"]);
  });
});

describe("main refuses before the CLI starts", () => {
  it("prints the usage on a bad command line", async () => {
    const result = await run(["--target=production", "migrate"], { spawnImpl: NEVER });
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/unknown command/);
    expect(result.err).toContain("usage: npm run db:<staging|production>");
  });

  it("refuses a missing or wrong database URL without printing it", async () => {
    const cases = [
      ["production", {}, /PHASE_E_PRODUCTION_DB_URL is not set/],
      ["production", { [PRODUCTION_DB_ENV]: STAGING_URL }, /names the staging project/],
      ["staging", { [STAGING_DB_ENV]: PROD_URL }, /names the Production project/],
      ["production", { [PRODUCTION_DB_ENV]: urlFor(PRODUCTION_REF, { port: 6543 }) }, /transaction pooler/],
      ["production", { [PRODUCTION_DB_ENV]: `postgresql://postgres.${PRODUCTION_REF}@${POOLER}:5432/postgres` }, /carries no password/],
      ["production", { [PRODUCTION_DB_ENV]: `${PROD_URL}?sslmode=disable` }, /TLS is required/],
    ];
    for (const [target, values, message] of cases) {
      const result = await run([`--target=${target}`, "list"], { env: envWith(values), spawnImpl: NEVER });
      expect(result.code, String(message)).toBe(2);
      expect(result.err).toMatch(message);
      expectNoSecret(result.all);
    }
  });

  it("refuses an unreadable CA file", async () => {
    const env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL, [PRODUCTION_DB_CA_ENV]: path.resolve(os.tmpdir(), "no-such-ca.crt") });
    const result = await run(["--target=production", "list"], { env, spawnImpl: NEVER });
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/refusing \(production\)/);
    expectNoSecret(result.all);
  });

  it("refuses a dump folder inside the repository or OneDrive, before looking at the URL", async () => {
    const inRepo = await run(["--target=production", "dump", path.join(REPO_ROOT, "qa-artifacts", "dumps")], { env: envWith(), spawnImpl: NEVER });
    expect(inRepo.code).toBe(2);
    expect(inRepo.err).toMatch(/the dump folder is inside the repository/);
    expect(inRepo.err).not.toMatch(/not set/);

    const oneDrive = path.resolve(os.tmpdir(), "OneDrive - Employer");
    const env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL, OneDrive: oneDrive });
    const inOneDrive = await run(["--target=production", "dump", path.join(oneDrive, "dumps")], { env, spawnImpl: NEVER });
    expect(inOneDrive.code).toBe(2);
    expect(inOneDrive.err).toMatch(/the dump folder is inside a OneDrive folder/);
    expectNoSecret(inOneDrive.all);
  });

  it("refuses when the CLI binary is missing", async () => {
    const result = await run(["--target=production", "list"], { cli: { command: path.resolve(os.tmpdir(), "no-such-supabase"), prefix: [] }, spawnImpl: NEVER });
    expect(result.code).toBe(2);
    expect(result.err).toMatch(/binary is missing/);
  });
});

describe("main with a stand-in CLI (no database)", { timeout: 30_000 }, () => {
  const folders = [];
  const tempFolder = () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "db-rollout-test-"));
    folders.push(folder);
    return folder;
  };
  afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  });

  it("runs each command with the URL as --db-url, masked everywhere and absent from the CLI's environment", async () => {
    for (const [command, args] of Object.entries(COMMANDS)) {
      const env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL, [STAGING_DB_ENV]: STAGING_URL });
      const result = await run(["--target=production", command], { env });
      expect(result.code, command).toBe(0);
      expect(result.out).toContain(`[db-rollout] production ${command}: supabase ${args.join(" ")} --db-url *** (${POOLER} (session pooler, project ${PRODUCTION_REF}))`);
      expect(result.out).toContain(`args: ${args.join(" ")} --db-url ***\n`);
      expect(result.out).toContain("env: PHASE_E_STAGING_DB_URL absent, PHASE_E_PRODUCTION_DB_URL absent");
      expect(result.out).toContain("password: ***\n");
      expect(result.err).toContain("connecting to ***\n");
      expect(result.err.endsWith("no newline at the end")).toBe(true);
      expectNoSecret(result.all);
    }
  });

  it("passes the CLI's exit code through", async () => {
    const result = await run(["--target=staging", "dry-run"], { env: envWith({ [STAGING_DB_ENV]: STAGING_URL, FAKE_CLI_EXIT: "3" }) });
    expect(result.code).toBe(3);
    expectNoSecret(result.all);
  });

  it("masks a start failure that quotes the URL", async () => {
    const result = await run(["--target=production", "list"], { spawnImpl: failingStart(`spawn failed for ${PROD_URL}`) });
    expect(result.code).toBe(1);
    expect(result.err).toContain("the CLI did not start: spawn failed for ***");
    expectNoSecret(result.all);
  });

  it("dumps the schema, then the data, and prints each file's size and SHA-256", async () => {
    const folder = tempFolder();
    const result = await run(["--target=production", "dump", folder], { now: () => new Date("2026-12-01T00:18:01Z") });
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/schema: supabase db dump -f .+production-schema-20261201T001801Z\.sql --db-url \*\*\*/);
    expect(result.out).toMatch(/data: supabase db dump --data-only -f .+production-data-20261201T001801Z\.sql --db-url \*\*\*/);
    const files = readdirSync(folder).sort();
    expect(files).toEqual(["production-data-20261201T001801Z.sql", "production-schema-20261201T001801Z.sql"]);
    for (const name of files) {
      const bytes = readFileSync(path.join(folder, name));
      expect(result.out).toContain(`${name}, ${bytes.length} bytes, sha256 ${createHash("sha256").update(bytes).digest("hex")}`);
    }
    expectNoSecret(result.all);
  });

  it("stops when a dump holds the URL", async () => {
    const folder = tempFolder();
    const env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL, FAKE_CLI_DUMP_SECRET: "1" });
    const result = await run(["--target=production", "dump", folder], { env });
    expect(result.code).toBe(1);
    expect(result.err).toMatch(/schema: production-schema-\d{8}T\d{6}Z\.sql: the file contains the database URL or password/);
    expect(readdirSync(folder)).toHaveLength(1);
    expectNoSecret(result.all);
  });

  it("stops at a failed dump with the CLI's exit code", async () => {
    const folder = tempFolder();
    const env = envWith({ [PRODUCTION_DB_ENV]: PROD_URL, FAKE_CLI_EXIT: "4" });
    const result = await run(["--target=production", "dump", folder], { env });
    expect(result.code).toBe(4);
    expect(result.err).toContain("the schema dump failed (exit 4)");
    expect(result.out).not.toMatch(/data: supabase/);
    expectNoSecret(result.all);
  });
});

describe("supabaseCli", () => {
  const ROOT = path.resolve(os.tmpdir(), "repo", "node_modules");
  const installed = (...packages) => (name) => {
    const pkg = name.replace(/\/package\.json$/, "");
    if (!packages.includes(pkg)) throw new Error("not installed");
    return path.join(ROOT, pkg, "package.json");
  };

  it("finds the platform's binary the way the npm launcher does", () => {
    expect(supabaseCli({ platform: "win32", arch: "x64", resolvePackage: installed("@supabase/cli-windows-x64") })).toEqual({
      command: path.join(ROOT, "@supabase/cli-windows-x64", "bin", "supabase.exe"),
      prefix: [],
    });
    expect(supabaseCli({ platform: "linux", arch: "x64", resolvePackage: installed("@supabase/cli-linux-x64-musl") }).command).toBe(
      path.join(ROOT, "@supabase/cli-linux-x64-musl", "bin", "supabase")
    );
  });

  it("refuses when no binary package matches", () => {
    expect(() => supabaseCli({ platform: "win32", arch: "x64", resolvePackage: installed() })).toThrow(/not installed/);
    expect(() => supabaseCli({ platform: "aix", arch: "ppc64", resolvePackage: installed("@supabase/cli-windows-x64") })).toThrow(/not installed/);
  });
});
