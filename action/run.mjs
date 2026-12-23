// The script behind action.yml. Node built-ins only.
//
// Installs one exact vefkit version from npm into a temporary folder, runs
// `scan` or `lint` on the checked-out repository and turns the JSON report into
// workflow annotations. The report holds redacted previews only.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "@vefkhq/vefkit";
const COMMANDS = ["scan", "lint"];
/** Options that change what is printed or written; the action needs the JSON report and a read-only run. */
const REFUSED = ["--format", "--fix", "--write-baseline", "--explain", "--help", "-h"];

/** @param {string} value */
const lines = (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

/** @param {unknown} value */
const escapeData = (value) => String(value).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
/** @param {unknown} value */
const escapeProperty = (value) => escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");

/**
 * One workflow command. Names and messages come from the checked repository, so
 * everything is escaped: a file name can not start a command of its own.
 * @param {"error" | "warning"} level
 * @param {{ file?: string, line?: number, title: string, message: string }} annotation
 */
export function annotation(level, { file, line, title, message }) {
  const properties = [
    ...(file ? [`file=${escapeProperty(file)}`] : []),
    ...(file && line ? [`line=${line}`] : []),
    `title=${escapeProperty(title)}`,
  ];
  return `::${level} ${properties.join(",")}::${escapeData(message)}`;
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ command: string, version: string, argv: string[] }}
 */
export function readInputs(env) {
  const command = (env.VEFKIT_COMMAND ?? "").trim() || "scan";
  if (!COMMANDS.includes(command)) throw new Error(`"command" must be scan or lint, not "${command}"`);
  const version = (env.VEFKIT_VERSION ?? "").trim();
  if (!/^(latest|\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?)$/.test(version)) {
    throw new Error(`"version" must be an exact version such as 0.2.0, or latest, not "${version}"`);
  }
  const args = lines(env.VEFKIT_ARGS ?? "");
  const refused = args.find((arg) => REFUSED.includes(arg.split("=")[0] ?? ""));
  if (refused) throw new Error(`"args" cannot contain ${refused.split("=")[0]}`);
  if (args.includes("--")) throw new Error(`"args" cannot contain --; use "path" for files and folders`);
  const paths = lines(env.VEFKIT_PATH ?? "");
  return { command, version, argv: [command, "--format", "json", ...args, "--", ...(paths.length ? paths : ["."])] };
}

/**
 * The lines to print for a JSON report.
 * @param {string} command
 * @param {any} report
 * @returns {string[]}
 */
export function describe(command, report) {
  if (command === "lint") {
    return [
      ...report.findings.map((/** @type {any} */ f) =>
        annotation(f.severity === "error" ? "error" : "warning", { file: f.file, line: f.line, title: `vefkit ${f.rule}`, message: f.message }),
      ),
      ...report.skipped.map((/** @type {any} */ s) =>
        annotation("warning", { file: s.file, title: "vefkit: not checked", message: `Not checked: ${s.reason}` }),
      ),
      `vefkit lint: errors ${report.errors}, warnings ${report.warnings}, files checked ${report.files.length}`,
    ];
  }
  return [
    ...report.secrets.map((/** @type {any} */ f) =>
      annotation("error", {
        file: f.file,
        line: f.line,
        title: `vefkit ${f.rule}`,
        message: `${f.entry ? `${f.entry}: ` : ""}${f.description} ${f.preview}. Rotate it at the provider first, then remove it.`,
      }),
    ),
    ...report.unscanned.map((/** @type {any} */ u) =>
      annotation("warning", { file: u.file, title: "vefkit: not checked", message: `Not checked for secrets: ${u.reason}` }),
    ),
    ...report.notices.map((/** @type {any} */ n) => annotation("warning", { title: "vefkit", message: typeof n === "string" ? n : JSON.stringify(n) })),
    `vefkit scan: findings ${report.secrets.length}, files scanned ${report.scanned}, skipped ${report.skipped}`,
  ];
}

/**
 * Installs the package outside the checkout, so that neither a `.npmrc` nor a
 * `node_modules` folder of the checked repository decides what runs.
 * @param {string} version checked by readInputs
 * @returns {string} path of the CLI
 */
function install(version) {
  const folder = mkdtempSync(path.join(process.env.RUNNER_TEMP || tmpdir(), "vefkit-"));
  writeFileSync(path.join(folder, "package.json"), '{ "private": true }\n');
  const result = spawnSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error", `${PACKAGE}@${version}`], {
    cwd: folder,
    encoding: "utf8",
    // npm is a .cmd file on Windows and needs a shell there; every argument is fixed or checked
    shell: process.platform === "win32",
  });
  if (result.status !== 0) throw new Error(`npm could not install ${PACKAGE}@${version}: ${result.error?.message ?? result.stderr.trim()}`);
  return path.join(folder, "node_modules", "@vefkhq", "vefkit", "dist", "cli.js");
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} print
 * @param {(version: string) => string} getCli
 * @returns {number} exit code
 */
export function run(env, print, getCli = install) {
  try {
    if (Number(process.versions.node.split(".")[0]) < 20) {
      throw new Error(`Node 20 or newer is needed, this runner has ${process.version}; add actions/setup-node before this step`);
    }
    const { command, version, argv } = readInputs(env);
    const child = spawnSync(process.execPath, [getCli(version), ...argv], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    if (child.error) throw child.error;
    if (child.stderr.trim()) {
      // text about files of the repository: no line of it may act as a command
      const token = randomUUID();
      print(`::stop-commands::${token}`);
      print(child.stderr.trimEnd());
      print(`::${token}::`);
    }
    if (child.status !== 0 && child.status !== 1) throw new Error(`vefkit ${command} stopped with exit code ${child.status}; the reason is above`);
    for (const line of describe(command, JSON.parse(child.stdout))) print(line);
    return child.status;
  } catch (err) {
    print(annotation("error", { title: "vefkit", message: err instanceof Error ? err.message : String(err) }));
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.env, (line) => console.log(line));
}
