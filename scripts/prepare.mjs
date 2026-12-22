#!/usr/bin/env node
// Runs on `npm install` from a git checkout (the pre-commit framework does
// this), so the hook finds dist/cli.js. Node built-ins only.
//
// The inner install must not inherit `npm install -g` from the framework, or
// the dev dependencies (TypeScript) never reach the clone.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (existsSync("dist/cli.js")) process.exit(0);

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const opts = { stdio: "inherit", shell: process.platform === "win32" };
const install = spawnSync(
  npm,
  ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-global", "--include=dev"],
  { ...opts, env: { ...process.env, npm_config_global: "false" } },
);
if (install.status !== 0) process.exit(install.status ?? 1);
const build = spawnSync(npm, ["run", "build"], opts);
process.exit(build.status ?? 1);
