import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.js";
import { closest } from "../src/closest.js";
import { commands } from "../src/commands/index.js";

const names = commands.map((c) => c.name);
const errors: string[] = [];
const output: string[] = [];
const originalError = console.error;
const originalLog = console.log;

// Like test/archive.test.ts, capture output into an array instead of spawning a process.
beforeEach(() => {
  errors.length = 0;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  output.length = 0;
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
});

afterEach(() => {
  console.error = originalError;
  console.log = originalLog;
});

test("closest finds a real command for a close typo", () => {
  assert.equal(closest("archvie", names), "archive");
  assert.equal(closest("scna", names), "scan");
  assert.equal(closest("inti", names), "init");
  assert.equal(closest("doctr", names), "doctor");
});

test("closest completes a name that was cut short, unless two candidates fit", () => {
  assert.equal(closest("claude", ["claude-code", "codex", "gemini"]), "claude-code");
  assert.equal(closest("comp", names), "completion");
  assert.equal(closest("memory", ["memory/too-long", "memory/dead-command"]), undefined);
});

test("closest returns undefined when nothing is close", () => {
  assert.equal(closest("zzz", names), undefined);
  assert.equal(closest("totally-unrelated", names), undefined);
});

test("closest only ever names a command that exists", () => {
  for (const input of ["archvie", "zzz", "a", "scanx", "xxxxxxx"]) {
    const suggestion = closest(input, names);
    if (suggestion !== undefined) assert.ok(names.includes(suggestion), `${input} -> ${suggestion}`);
  }
});

test("a close typo prints the suggestion instead of the whole help and exits 2", async () => {
  const code = await main(["archvie"]);
  assert.equal(code, 2);
  assert.equal(errors.length, 1);
  assert.equal(errors[0], 'vefkit: unknown command "archvie"\nDid you mean "archive"?\n\nFor all commands, run: vefkit --help');
});

test("the general help ends with the first commands to run and a README heading that exists", async () => {
  assert.equal(await main([]), 0);
  const help = output.join("\n");
  assert.match(help, /\n {2}vefkit init ~\/Documents\/notes .*\n {2}vefkit archive --dry-run /);
  assert.match(help, /vefkit#documentation$/);
  assert.match(readFileSync("README.md", "utf8"), /^## Documentation$/m);
});

test("a mistyped option before any command is called an option", async () => {
  assert.equal(await main(["--hepl"]), 2);
  assert.match(errors[0]!, /^vefkit: unknown option "--hepl"\nDid you mean "--help"\?\n/);
  errors.length = 0;
  assert.equal(await main(["--zzzzzz"]), 2);
  assert.match(errors[0]!, /^vefkit: unknown option "--zzzzzz"\n\nvefkit \d/);
});

test("--json and --sarif point at --format where a command has it", async () => {
  assert.equal(await main(["scan", "--json"]), 2);
  assert.equal(errors[1], 'Did you mean "--format json"?');
  errors.length = 0;
  assert.equal(await main(["lint", "--sarif"]), 2);
  assert.equal(errors[1], 'Did you mean "--format sarif"?');
  errors.length = 0;
  assert.equal(await main(["doctor", "--json"]), 2);
  assert.ok(!errors.join("\n").includes("--format"));
});

test("an unrelated typo prints no suggestion and still exits 2", async () => {
  const code = await main(["zzz"]);
  assert.equal(code, 2);
  assert.equal(errors.length, 1);
  const output = errors[0]!;
  assert.doesNotMatch(output, /Did you mean/);
  const lines = output.split("\n");
  assert.equal(lines[0], 'vefkit: unknown command "zzz"');
  assert.equal(lines[1], "");
  assert.match(lines[2]!, /^vefkit \d+\.\d+\.\d+/);
});

test("a close typo in a long option prints the suggestion before the usage and exits 2", async () => {
  const code = await main(["scan", "--exlude=x", "."]);
  assert.equal(code, 2);
  assert.equal(errors.length, 3);
  assert.match(errors[0]!, /^vefkit scan: Unknown option '--exlude'/);
  assert.equal(errors[1], 'Did you mean "--exclude"?');
  assert.match(errors[2]!, /^\nUsage: vefkit scan/);
});

test("a usage error stays short: the message, the usage line and where the options are", async () => {
  for (const command of commands.filter((c) => c.name !== "completion")) {
    errors.length = 0;
    assert.equal(await main([command.name, "--zzzzzzzzzz"]), 2);
    assert.equal(errors[0], `vefkit ${command.name}: Unknown option '--zzzzzzzzzz'`);
    const lines = errors.join("\n").split("\n");
    assert.ok(lines.length <= 6, lines.join("\n"));
    assert.ok(lines.some((line) => line.startsWith(`Usage: vefkit ${command.name}`)));
    assert.equal(lines.at(-1), `For the options, run: vefkit ${command.name} --help`);
  }
});

test("a close typo in a long option works for another command and suggests --help too", async () => {
  assert.equal(await main(["archive", "--dryrun", "."]), 2);
  assert.equal(errors[1], 'Did you mean "--dry-run"?');
  errors.length = 0;
  assert.equal(await main(["scan", "--hepl"]), 2);
  assert.equal(errors[1], 'Did you mean "--help"?');
});

test("a long option with nothing close prints no suggestion", async () => {
  assert.equal(await main(["scan", "--zzzzzzzzzz"]), 2);
  assert.equal(errors.length, 2);
  assert.doesNotMatch(errors.join("\n"), /Did you mean/);
});

// The exit codes below are the ones docs/commands.md documents; scripts and CI jobs depend on them.

test("no arguments, --help and help print every command and exit 0", async () => {
  for (const argv of [[], ["--help"], ["-h"], ["help"]]) {
    output.length = 0;
    assert.equal(await main(argv), 0, argv.join(" "));
    const lines = output.join("\n").split("\n");
    for (const command of commands) {
      assert.ok(lines.some((line) => line.startsWith(`  ${command.name} `) && line.endsWith(command.summary)), command.name);
    }
    assert.deepEqual(errors, []);
  }
});

test("--version prints exactly the version in package.json", async () => {
  const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
  for (const flag of ["--version", "-V"]) {
    output.length = 0;
    assert.equal(await main([flag]), 0);
    assert.deepEqual(output, [version]);
  }
});

test("an unknown command exits 2 and says so on stderr", async () => {
  assert.equal(await main(["nope"]), 2);
  assert.ok(errors[0]!.startsWith('vefkit: unknown command "nope"'));
  assert.deepEqual(output, []);
});

test("an unknown flag exits 2 and prints that command's usage line", async () => {
  assert.equal(await main(["archive", "--no-such-flag"]), 2);
  assert.match(errors[0]!, /^vefkit archive: .*--no-such-flag/);
  assert.equal(errors[1], "\nUsage: vefkit archive [options]\n\nFor the options, run: vefkit archive --help");
});

test("a missing config file exits 2, and an archive repo that is not a git repository exits 3", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-cli-"));
  assert.equal(await main(["archive", "--config", path.join(dir, "missing.json")]), 2);
  assert.match(errors.join("\n"), /^vefkit archive: /);

  // GIT_CEILING_DIRECTORIES keeps git from finding a repository above the temp folder
  const ceiling = process.env.GIT_CEILING_DIRECTORIES;
  process.env.GIT_CEILING_DIRECTORIES = path.dirname(dir);
  try {
    mkdirSync(path.join(dir, "notes"));
    mkdirSync(path.join(dir, "plain-folder"));
    writeFileSync(path.join(dir, "notes", "a.md"), "note\n");
    const config = path.join(dir, "vefkit.config.json");
    writeFileSync(config, JSON.stringify({ archive: { repo: "plain-folder", sources: [{ from: "notes", to: "notes" }] } }));
    errors.length = 0;
    assert.equal(await main(["archive", "--config", config]), 3);
    assert.match(errors[0]!, /^vefkit archive: archive repo is not a git repository/);
  } finally {
    if (ceiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
    else process.env.GIT_CEILING_DIRECTORIES = ceiling;
  }
});

test("every command prints its own usage for --help and exits 0", async () => {
  for (const command of commands) {
    output.length = 0;
    assert.equal(await main([command.name, "--help"]), 0, command.name);
    assert.deepEqual(output, [command.usage], command.name);
  }
});

test("help <command> prints exactly the same usage as <command> --help", async () => {
  for (const command of commands) {
    output.length = 0;
    assert.equal(await main([command.name, "--help"]), 0, command.name);
    const expected = [...output];
    output.length = 0;
    assert.equal(await main(["help", command.name]), 0, command.name);
    assert.deepEqual(output, expected, command.name);
    assert.deepEqual(errors, []);
  }
});

test("help about help itself is the general help", async () => {
  assert.equal(await main(["help"]), 0);
  const expected = [...output];
  for (const arg of ["--help", "-h", "help"]) {
    output.length = 0;
    assert.equal(await main(["help", arg]), 0, arg);
    assert.deepEqual(output, expected, arg);
  }
  assert.deepEqual(errors, []);
});

test("help with an unknown command uses the same error, hint and exit code", async () => {
  for (const name of ["scna", "zzz"]) {
    errors.length = 0;
    assert.equal(await main([name]), 2);
    const expected = [...errors];
    errors.length = 0;
    assert.equal(await main(["help", name]), 2);
    assert.deepEqual(errors, expected);
    assert.deepEqual(output, []);
  }
});

test("help redacts secret-shaped unknown command names", async () => {
  const fake = "ghp" + "_" + "aB3d".repeat(9);
  assert.equal(await main(["help", fake]), 2);
  assert.equal(errors.some((line) => line.includes(fake)), false);
  assert.equal(errors.length, 1);
  assert.deepEqual(output, []);
});

// The same smoke test CI runs after the build. Without a build there is nothing to run.
test("the built CLI runs as a program", { skip: existsSync("dist/cli.js") ? false : "dist/ is not built" }, () => {
  // main() must run here, where the file is the entry point, and not when a test imports it
  const printed = execFileSync(process.execPath, ["dist/cli.js", "--version"], { encoding: "utf8" });
  assert.equal(printed.trim(), (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version);
});
