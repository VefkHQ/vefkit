#!/usr/bin/env node
// Fails a pull request that changes src/ without a line in CHANGELOG.md.
// Node built-ins only.
//
//   check-changelog.mjs <base> <head>
//
// The pull request text is read from the event payload (GITHUB_EVENT_PATH),
// never from the command line. A line "changelog: none" in it skips the check,
// for a change users cannot see.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const RULE =
  'Ground rule in CONTRIBUTING.md: every behaviour change that users can see comes with a line in CHANGELOG.md under "Unreleased".';
const EXAMPLE = "- `vefkit archive --quiet` prints only the commit line. By @you in #123.";

/** @param {string[]} files changed paths @param {string} body pull request text @returns {{ ok: boolean, message: string }} */
function decide(files, body) {
  const source = files.filter((file) => file.startsWith("src/"));
  if (source.length === 0) return { ok: true, message: "check-changelog: no file under src/ changed, nothing to check." };
  if (files.includes("CHANGELOG.md")) return { ok: true, message: "check-changelog: src/ and CHANGELOG.md both changed." };
  if (/^[ \t]*changelog:[ \t]*none[ \t]*$/im.test(body)) {
    return { ok: true, message: 'check-changelog: skipped on request ("changelog: none" in the pull request text).' };
  }
  return {
    ok: false,
    message: [
      `check-changelog: ${source.length} file(s) under src/ changed (${source.slice(0, 3).join(", ")}${source.length > 3 ? ", ..." : ""}) and CHANGELOG.md did not.`,
      `  ${RULE}`,
      '  Add one line under "## [Unreleased]", in the section that fits (Added, Changed, Fixed, Security), for example:',
      `    ${EXAMPLE}`,
      '  If users cannot see the change (a refactor), put the line "changelog: none" in the pull request text.',
    ].join("\n"),
  };
}

function pullRequestBody() {
  const file = process.env.GITHUB_EVENT_PATH;
  if (!file) return "";
  try {
    const body = JSON.parse(readFileSync(file, "utf8"))?.pull_request?.body;
    return typeof body === "string" ? body : "";
  } catch {
    return "";
  }
}

const [base, head] = process.argv.slice(2);
// a commit id or a ref name; never an option
if (!base || !head || base.startsWith("-") || head.startsWith("-")) {
  console.error("usage: check-changelog.mjs <base> <head>");
  process.exitCode = 2;
} else {
  // three dots: what the branch changed since it left the base, not what the base gained meanwhile
  const files = execFileSync("git", ["diff", "--name-only", "-z", `${base}...${head}`, "--"], { encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const result = decide(files, pullRequestBody());
  (result.ok ? console.log : console.error)(result.message);
  process.exitCode = result.ok ? 0 : 1;
}
