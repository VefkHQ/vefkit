import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// The pre-commit framework reads this manifest from the repository root.
const manifest = readFileSync(".pre-commit-hooks.yaml", "utf8");

test("the pre-commit manifest declares one vefkit-scan hook that gets the staged file names", () => {
  const hooks = manifest.split(/^- /m).filter(Boolean);
  assert.equal(hooks.length, 1, "exactly one hook");
  const hook = hooks[0]!;
  assert.match(hook, /^ *id: vefkit-scan$/m);
  assert.match(hook, /^ *entry: vefkit scan$/m);
  assert.match(hook, /^ *language: node$/m);
  assert.match(hook, /^ *pass_filenames: true$/m);
});
