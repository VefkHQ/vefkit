#!/usr/bin/env node
// Small checks for .github/workflows/release.yml. Node built-ins only.
//
//   release-check.mjs tag v1.2.3     exit 1 unless the tag is "v" + package.json version
//   release-check.mjs npm 11.6.0     exit 1 unless that npm supports trusted publishing
//   release-check.mjs dist-tag       print "next" for a pre-release version, else "latest"

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** npm versions below this cannot publish through OIDC trusted publishing. */
export const MIN_NPM = [11, 5, 1];

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** @param {string} version @returns {{ core: number[], prerelease: string | undefined } | undefined} */
export function parseVersion(version) {
  const match = SEMVER.exec(version);
  if (!match) return undefined;
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], prerelease: match[4] };
}

/** @param {string} tag @param {string} version @returns {string | undefined} an error message, or undefined when they match */
export function tagProblem(tag, version) {
  if (!parseVersion(version)) return `package.json version "${version}" is not a semantic version`;
  if (tag !== `v${version}`) return `tag "${tag}" does not match package.json version "${version}" (expected "v${version}")`;
  return undefined;
}

/** @param {string} version @returns {"latest" | "next"} */
export function distTag(version) {
  return parseVersion(version)?.prerelease ? "next" : "latest";
}

/** @param {string} npmVersion @returns {boolean} */
export function npmSupportsTrustedPublishing(npmVersion) {
  const parsed = parseVersion(npmVersion.trim());
  if (!parsed) return false;
  for (let i = 0; i < 3; i++) {
    if (parsed.core[i] > MIN_NPM[i]) return true;
    if (parsed.core[i] < MIN_NPM[i]) return false;
  }
  return true;
}

function packageVersion() {
  const file = new URL("../package.json", import.meta.url);
  return String(JSON.parse(readFileSync(file, "utf8")).version);
}

function main(argv) {
  const [command, value] = argv;
  if (command === "tag") {
    const problem = tagProblem(value ?? "", packageVersion());
    if (problem) {
      console.error(`release-check: ${problem}`);
      return 1;
    }
    console.log(`release-check: tag ${value} matches package.json`);
    return 0;
  }
  if (command === "npm") {
    if (!npmSupportsTrustedPublishing(value ?? "")) {
      console.error(`release-check: npm ${value} is too old; trusted publishing needs npm ${MIN_NPM.join(".")} or newer`);
      return 1;
    }
    console.log(`release-check: npm ${value} supports trusted publishing`);
    return 0;
  }
  if (command === "dist-tag") {
    const version = packageVersion();
    if (!parseVersion(version)) {
      console.error(`release-check: package.json version "${version}" is not a semantic version`);
      return 1;
    }
    console.log(distTag(version));
    return 0;
  }
  console.error("usage: release-check.mjs tag <tag> | npm <version> | dist-tag");
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
