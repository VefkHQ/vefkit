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
  const width = Math.max(...SECRET_RULES.map((rule) => rule.id.length));
  const expected = SECRET_RULES.map((rule) => `${rule.id.padEnd(width)}  ${rule.description}`);
  assert.equal(new Set(SECRET_RULES.map((rule) => rule.id)).size, expected.length);
  for (const argv of [[], ["--format", "text"]]) {
    const { code, lines } = await run(argv);
    assert.equal(code, 0);
    assert.deepEqual(lines, expected);
  }
});

test("--format json prints the rules with their patterns and rotate links", async () => {
  const { code, lines } = await run(["--format", "json"]);
  assert.equal(code, 0);
  const parsed: unknown = JSON.parse(lines.join("\n"));
  assert.deepEqual(
    parsed,
    SECRET_RULES.map((rule) => ({
      id: rule.id,
      description: rule.description,
      pattern: rule.regex.source,
      rotate: rule.rotate ?? null,
    })),
  );
});

test("JSON rotate links are explicit for GitHub tokens and rules without a link", async () => {
  const { code, lines } = await run(["--format", "json"]);
  assert.equal(code, 0);
  const parsed = JSON.parse(lines.join("\n")) as { id: string; rotate: string | null }[];
  assert.equal(parsed.find((rule) => rule.id === "github-token")?.rotate, "https://github.com/settings/tokens");
  assert.equal(parsed.find((rule) => rule.id === "jwt")?.rotate, null);
});

test("an unknown format is a usage error", async () => {
  await assert.rejects(run(["--format", "xml"]), {
    code: "ERR_PARSE_ARGS_INVALID_OPTION_VALUE",
    message: /--format must be "text" or "json"/,
  });
});

test("--help prints the usage", async () => {
  const { code, lines } = await run(["--help"]);
  assert.equal(code, 0);
  assert.match(lines.join("\n"), /Usage: vefkit rules/);
});
