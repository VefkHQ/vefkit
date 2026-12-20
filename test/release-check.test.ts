import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const script = join(process.cwd(), "scripts", "release-check.mjs");
const version = String(JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")).version);

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

test("release-check tag: accepts the tag that matches package.json", () => {
  const result = run("tag", `v${version}`);
  assert.equal(result.status, 0);
});

test("release-check tag: rejects another version, a missing v and an empty tag", () => {
  for (const tag of ["v999.0.0", version, "", `v${version}-rc.0`, `release-v${version}`]) {
    const result = run("tag", tag);
    assert.equal(result.status, 1, `tag "${tag}" should be rejected`);
    assert.match(result.stderr, /does not match package\.json version/);
  }
});

test("release-check npm: needs 11.5.1 or newer", () => {
  for (const old of ["10.9.2", "11.5.0", "11.4.9", "9.0.0", "not-a-version", ""]) {
    assert.equal(run("npm", old).status, 1, `npm ${old} should be rejected`);
  }
  for (const ok of ["11.5.1", "11.5.2", "11.6.0", "12.0.0", "11.19.1\n"]) {
    assert.equal(run("npm", ok).status, 0, `npm ${ok} should be accepted`);
  }
});

test("release-check dist-tag: latest for a release version, next for a pre-release", () => {
  const result = run("dist-tag");
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), version.includes("-") ? "next" : "latest");
});

test("release-check: unknown command prints usage and exits 2", () => {
  const result = run("publish");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage:/);
});

test("release workflow: no token, pinned actions, id-token only on the publish job", () => {
  const workflow = readFileSync(join(process.cwd(), ".github", "workflows", "release.yml"), "utf8");
  assert.doesNotMatch(workflow, /NODE_AUTH_TOKEN|NPM_TOKEN|secrets\./);
  for (const line of workflow.split("\n").filter((l) => /^\s*-?\s*uses:/.test(l))) {
    assert.match(line, /@[0-9a-f]{40} # v\d/, `action is not pinned to a commit SHA: ${line.trim()}`);
  }
  assert.equal(workflow.match(/id-token: write/g)?.length, 1);
  const publishJob = workflow.slice(workflow.indexOf("\n  publish:"));
  assert.match(publishJob, /id-token: write/);
  assert.match(publishJob, /environment: npm/);
  // dependency install scripts must not run where the OIDC token can be requested
  assert.match(publishJob, /npm ci --ignore-scripts/);
  assert.doesNotMatch(publishJob, /npm ci\s*$/m);
  // the tagged commit has to be on main, checked before the publish step
  const ancestor = publishJob.indexOf('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
  assert.ok(ancestor > 0 && ancestor < publishJob.indexOf("run: npm publish"));
  // no expression is interpolated into a shell command
  for (const block of workflow.split(/\n\s+(?:- )?run:/).slice(1)) {
    assert.doesNotMatch(block.split(/\n\s+- /)[0]!, /\$\{\{/);
  }
});
