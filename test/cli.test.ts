import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.js";
import { closest } from "../src/closest.js";
import { commands } from "../src/commands/index.js";

const names = commands.map((c) => c.name);
const errors: string[] = [];
const originalError = console.error;

// Like test/archive.test.ts, capture output into an array instead of spawning a process.
beforeEach(() => {
  errors.length = 0;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
});

afterEach(() => {
  console.error = originalError;
});

test("closest finds a real command for a close typo", () => {
  assert.equal(closest("archvie", names), "archive");
  assert.equal(closest("scna", names), "scan");
  assert.equal(closest("inti", names), "init");
  assert.equal(closest("doctr", names), "doctor");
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

test("a close typo prints the suggestion on its own line before the help and exits 2", async () => {
  const code = await main(["archvie"]);
  assert.equal(code, 2);
  assert.equal(errors.length, 1);
  const output = errors[0]!;
  const lines = output.split("\n");
  assert.equal(lines[0], 'vefkit: unknown command "archvie"');
  assert.equal(lines[1], 'Did you mean "archive"?');
  assert.equal(lines[2], "");
  assert.match(lines[3]!, /^vefkit \d+\.\d+\.\d+/);
  assert.equal(output.match(/Did you mean/g)?.length, 1);
  assert.match(output, /Commands:/);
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
