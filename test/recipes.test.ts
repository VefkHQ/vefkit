import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const page = readFileSync("docs/recipes.md", "utf8");

/** The fenced block after `<!-- recipe:NAME -->`, as scripts/recipes-smoke.sh reads it. */
function block(name: string): string {
  const after = page.split(`<!-- recipe:${name} -->\n`)[1];
  assert.ok(after, `no recipe block "${name}"`);
  return after.split("```")[1]!.replace(/^[a-z]*\n/, "");
}

test("every scheduling recipe is a marked block that the smoke script and the workflow run", () => {
  const script = readFileSync("scripts/recipes-smoke.sh", "utf8");
  const workflow = readFileSync(".github/workflows/recipes.yml", "utf8");
  for (const name of ["cron", "launchd", "systemd-service", "systemd-timer"]) {
    assert.ok(block(name).length > 40, name);
    assert.ok(script.includes(`block ${name}`), `recipes-smoke.sh does not install ${name}`);
  }
  for (const recipe of ["cron", "systemd", "launchd"]) assert.match(workflow, new RegExp(`recipe: ${recipe} `));
  assert.match(workflow, /permissions:\n  contents: read\n/);
  for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref!, /^[0-9a-f]{40}$/);
  // the script changes the scheduler of the machine it runs on, so it refuses to run outside CI
  assert.match(script, /GITHUB_ACTIONS:-\}" = true \] \|\| fail/);
});

test("recipes name no personal path, store no token and run in the archive repo", () => {
  assert.doesNotMatch(page, /\/Users\/|\/home\/[a-z]/);
  assert.doesNotMatch(page, /ghp_|github_pat_|GH_TOKEN|GITHUB_TOKEN|https:\/\/[^\s/]+:[^\s/]+@/);
  assert.match(block("cron"), /cd "\$HOME\/archive" && vefkit archive --quiet --push/);
  assert.match(block("launchd"), /cd "\$HOME\/archive" &amp;&amp; vefkit archive --quiet --push/);
  assert.match(block("systemd-service"), /WorkingDirectory=%h\/archive\n[\s\S]*ExecStart=\/usr\/bin\/env vefkit archive --quiet --push/);
  assert.match(page, /exits with code `1`/);
  assert.match(readFileSync("README.md", "utf8"), /\]\(docs\/recipes\.md\)/);
});

test("the Claude Code recipe is valid settings JSON with one background SessionEnd command and no push", () => {
  const settings = JSON.parse(block("claude-code")) as { hooks: Record<string, { hooks: { type: string; command: string }[] }[]> };
  assert.deepEqual(Object.keys(settings.hooks), ["SessionEnd"]);
  const [entry] = settings.hooks.SessionEnd![0]!.hooks;
  assert.equal(settings.hooks.SessionEnd!.length, 1);
  assert.equal(entry!.type, "command");
  assert.equal(entry!.command, '(cd "$HOME/archive" && vefkit archive --quiet >> "$HOME/.vefkit-archive.log" 2>&1) > /dev/null 2>&1 &');
  assert.doesNotMatch(entry!.command, /--push/);
  assert.match(page, /https:\/\/code\.claude\.com\/docs\/en\/hooks/);
  assert.match(page, /To switch it off, delete the `SessionEnd` entry/);
});
