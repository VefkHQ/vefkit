#!/usr/bin/env node
// Shows what `npm pack` would publish and fails when anything but the built
// package is in it. Node built-ins only.
//
//   check-pack.mjs                 runs `npm pack --dry-run --json` in the current folder
//   check-pack.mjs <report.json>   checks a saved report instead (used by the tests)

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Top-level entries a published vefkit may contain; package.json is always packed by npm. */
const ALLOWED = ["dist", "schema", "README.md", "LICENSE", "CHANGELOG.md", "package.json"];
/** The built CLI must be there, or the package installs and cannot run. */
const REQUIRED = ["dist/cli.js", "package.json", "README.md", "LICENSE"];

/** @param {string[]} files paths as `npm pack --json` lists them @returns {string[]} one message per problem */
function packProblems(files) {
  const problems = [];
  for (const file of files) {
    const top = file.split("/")[0];
    if (!ALLOWED.includes(top)) problems.push(`${file} must not be published (only ${ALLOWED.join(", ")} are)`);
    else if (/(^|\/)(\.env|\.npmrc)($|[./])|\.test\.js$|(^|\/)test\//.test(file)) problems.push(`${file} looks like a test or a config file`);
  }
  for (const file of REQUIRED) if (!files.includes(file)) problems.push(`${file} is missing from the package`);
  return problems;
}

function main(argv) {
  const json = argv[0]
    ? readFileSync(argv[0], "utf8")
    : execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { encoding: "utf8", shell: process.platform === "win32" });
  const report = JSON.parse(json)[0];
  const files = report.files.map((entry) => entry.path).sort();
  console.log(`${report.name}@${report.version}: ${files.length} files`);
  for (const file of files) console.log(`  ${file}`);
  const problems = packProblems(files);
  for (const problem of problems) console.error(`check-pack: ${problem}`);
  return problems.length ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
