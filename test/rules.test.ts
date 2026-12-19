import assert from "node:assert/strict";
import { test } from "node:test";
import { SECRET_RULES } from "../src/archive/secrets.js";
import { rulesCommand } from "../src/commands/rules.js";

const run = async (argv: string[]) => {
  const lines: string[] = [];
  const code = await rulesCommand.run({ argv, cwd: process.cwd(), log: (line) => lines.push(line) });
  return { code, lines };
};

test("text output lists every rule once, in aligned columns", async () => {
  const { code, lines } = await run([]);
  assert.equal(code, 0);
  assert.equal(lines.length, SECRET_RULES.length);

  const width = Math.max(...SECRET_RULES.map((rule) => rule.id.length));
  for (const rule of SECRET_RULES) {
    const matching = lines.filter((line) => line.slice(0, width).trim() === rule.id);
    assert.equal(matching.length, 1, rule.id);
    assert.equal(matching[0], `${rule.id.padEnd(width)}  ${rule.description}`);
  }
  assert.ok(!lines.join("\n").includes("["), "the regex is not printed");
});

test("--format json prints the rules with their patterns", async () => {
  const { code, lines } = await run(["--format", "json"]);
  assert.equal(code, 0);
  const parsed = JSON.parse(lines.join("\n")) as { id: string; description: string; pattern: string }[];
  assert.deepEqual(
    parsed,
    SECRET_RULES.map((rule) => ({ id: rule.id, description: rule.description, pattern: rule.regex.source })),
  );
});

test("an unknown format is a usage error", async () => {
  const err = await run(["--format", "xml"]).then(
    () => null,
    (e: unknown) => e as Error & { code?: string },
  );
  assert.ok(err, "the command rejects");
  assert.match(err.message, /--format must be "text" or "json"/);
  assert.equal(err.code, "ERR_PARSE_ARGS_INVALID_OPTION_VALUE");
});

test("--help prints the usage", async () => {
  const { code, lines } = await run(["--help"]);
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Usage: vefkit rules/);
});
