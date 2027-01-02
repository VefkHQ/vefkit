// The script behind action.yml. Node built-ins only.
//
// Installs one exact vefkit version from npm into a temporary folder, runs
// `scan` or `lint` on the checked-out repository and turns the JSON report into
// workflow annotations. The report holds redacted previews only.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE = "@vefkhq/vefkit";
const COMMANDS = ["scan", "lint"];
/** Options that change what is printed or written; the action needs the JSON report and a read-only run. */
const REFUSED = ["--format", "--fix", "--write-baseline", "--explain", "--help", "-h"];

/** Short options of scan and lint that take a value; what follows one in the same word is the value. */
const VALUE_FLAGS = ["e", "c"];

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

/** GitHub shows this many annotations of each level for one step and drops the rest. */
const SHOWN = 10;
/** Rows in the summary table: a step may write 1 MB, and nobody reads more. */
const ROWS = 200;

/**
 * One log line: a file name can hold a line break or a terminal escape.
 * @param {unknown} value
 */
const oneLine = (value) =>
  String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
/**
 * Text for the Markdown summary. Names come from the checked repository, so
 * every character that could be markup, a link or a mention becomes an entity.
 * @param {unknown} value
 */
const plain = (value) => oneLine(value).replace(/[^\p{L}\p{N} .,/_-]/gu, (c) => `&#${c.codePointAt(0)};`);

/**
 * The findings and unchecked files of a report, in one shape for both commands.
 * @param {string} command
 * @param {any} report
 * @returns {{ place: string, level: "error" | "warning", rule: string, text: string }[]}
 */
function problems(command, report) {
  const at = (/** @type {any} */ f) =>
    f.member === undefined ? `${f.file}${f.line ? `:${f.line}` : ""}` : `${f.file} (${f.member} line ${f.line})`;
  const findings = command === "lint"
    ? report.findings.map((/** @type {any} */ f) => ({ place: at(f), level: f.severity === "error" ? "error" : "warning", rule: f.rule, text: f.message }))
    : report.secrets.map((/** @type {any} */ f) => ({
        place: at(f), level: "error", rule: f.rule, text: `${f.entry ? `${f.entry}: ` : ""}${f.description} ${f.preview}`,
      }));
  const unchecked = (command === "lint" ? report.skipped : report.unscanned)
    .map((/** @type {any} */ u) => ({ place: u.file, level: "warning", rule: "not checked", text: u.reason }));
  return [...findings, ...unchecked];
}

/**
 * Every problem as plain text for the log. The log shows an annotation without
 * its file, and GitHub keeps only the first ones of a step.
 * @param {string} command
 * @param {any} report
 * @returns {string[]}
 */
export function list(command, report) {
  return problems(command, report).map((p) => oneLine(`${p.place}  ${p.level}  [${p.rule}]  ${p.text}`));
}

/**
 * Markdown for the summary page of the run.
 * @param {string} command
 * @param {any} report
 * @returns {string}
 */
export function summary(command, report) {
  const rows = problems(command, report);
  const failed = rows.some((p) => p.level === "error");
  const checked = command === "lint" ? report.files.length : report.scanned;
  const files = `${checked} ${checked === 1 ? "file" : "files"} checked`;
  const out = [`### vefkit ${command}: ${failed ? "failed" : checked === 0 ? "nothing checked" : "passed"}`, ""];
  out.push(command === "lint"
    ? `${files}, ${report.errors} errors, ${report.warnings} warnings.`
    : `${files}, ${report.secrets.length} findings${report.baseline ? `, ${report.baseline.suppressed} suppressed by the baseline` : ""}.`, "");
  if (rows.length) {
    out.push("| Where | Level | Rule | |", "| --- | --- | --- | --- |");
    for (const p of rows.slice(0, ROWS)) out.push(`| <code>${plain(p.place)}</code> | ${p.level} | ${plain(p.rule)} | ${plain(p.text)} |`);
    if (rows.length > ROWS) out.push("", `And ${rows.length - ROWS} more, listed in the log of the step.`);
    out.push("");
  }
  if (command === "scan" && report.secrets.length) {
    out.push(
      "What to do: revoke or rotate each credential at its provider first, because it stays in the git history after you delete it here. Then remove it from the file.",
      "For a false positive, put `vefkit-allow` in a comment on that line. For a repository with old findings, commit a [baseline](https://github.com/VefkHQ/vefkit/blob/main/docs/secret-scan.md#adopt-it-in-a-repo-that-already-has-findings).",
      "",
    );
  }
  return out.join("\n");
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
  // short flags can be written together: -vh is -v and -h
  const cluster = args.find((arg) => {
    if (!/^-[A-Za-z]{2,}/.test(arg)) return false;
    for (const letter of arg.slice(1)) {
      if (VALUE_FLAGS.includes(letter)) return false; // the rest of the word is that option's value: -ehidden
      if (REFUSED.includes(`-${letter}`)) return true;
    }
    return false;
  });
  if (cluster) throw new Error(`"args" cannot contain -h (found in ${cluster})`);
  // an option and its value on one line reach the command as one unknown option
  const joined = args.map((arg) => /^(--[a-z-]+)\s+(.+)$/.exec(arg)).find(Boolean);
  if (joined) throw new Error(`"args" takes one option per line, with its value after "=": write ${joined[1]}=${joined[2]}`);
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
        // a line inside a ZIP container is not a line of the file in the repo
        line: f.member === undefined ? f.line : undefined,
        title: `vefkit ${f.rule}`,
        message: `${f.entry ? `${f.entry}: ` : f.member === undefined ? "" : `${f.member} line ${f.line}: `}${f.description} ${f.preview}. Rotate it at the provider first, then remove it.`,
      }),
    ),
    ...report.unscanned.map((/** @type {any} */ u) =>
      annotation("warning", { file: u.file, title: "vefkit: not checked", message: `Not checked for secrets: ${u.reason}` }),
    ),
    ...(report.scanned === 0 && report.secrets.length === 0
      ? [annotation("warning", {
          title: "vefkit: nothing checked",
          message: report.skipped === 0
            ? "No file was found to scan. Run actions/checkout before this step, or check the path input."
            : `No file was checked, ${report.skipped} skipped. Check the path input and the --exclude options.`,
        })]
      : []),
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
    // text about files of the repository: no line of it may act as a command
    const printText = (/** @type {string[]} */ text) => {
      const token = randomUUID();
      print(`::stop-commands::${token}`);
      for (const line of text) print(line);
      print(`::${token}::`);
    };
    const stderr = child.stderr.trim();
    if (stderr) printText([stderr]);
    if (child.status !== 0 && child.status !== 1) {
      throw new Error(`${oneLine(stderr.split("\n")[0] || `vefkit ${command} gave no reason`).slice(0, 500)} (exit code ${child.status})`);
    }
    const report = JSON.parse(child.stdout);
    const all = list(command, report);
    const count = (/** @type {string} */ level) => problems(command, report).filter((p) => p.level === level).length;
    if (all.length) printText(all);
    for (const line of describe(command, report)) print(line);
    if (Math.max(count("error"), count("warning")) > SHOWN) {
      print(`GitHub shows ${SHOWN} annotations of a kind for one step. All ${all.length} are listed above and in the summary of the run.`);
    }
    if (env.GITHUB_STEP_SUMMARY) {
      try {
        appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary(command, report)}\n`);
      } catch (err) {
        print(annotation("warning", { title: "vefkit", message: `The summary could not be written: ${err instanceof Error ? err.message : String(err)}` }));
      }
    }
    return child.status;
  } catch (err) {
    print(annotation("error", { title: "vefkit", message: err instanceof Error ? err.message : String(err) }));
    return 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.env, (line) => console.log(line));
}
