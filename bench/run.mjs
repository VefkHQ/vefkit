#!/usr/bin/env node
// Times the plan and scan phases of vefkit on synthetic data. Node built-ins
// only; it reads the built code in dist/, so run `npm run build` first.
//
//   node bench/run.mjs            prints a table
//   node bench/run.mjs --json     prints the same numbers as JSON
//   node bench/run.mjs --runs 5   changes the number of runs (default 3, the median is reported)
//
// The data is generated in a temporary folder from a fixed seed and removed at
// the end. It holds no string that matches a real token format: the near-miss
// lines are checked against the scanner before timing starts.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_FILE_SIZE = 64 * 1024 * 1024;

/** Small seeded generator (mulberry32), so every run builds the same bytes. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = "archive session note scan secret plan commit folder export agent prompt result token branch review draft index rule line file copy".split(" ");

function prose(rand, bytes) {
  const parts = [];
  let size = 0;
  while (size < bytes) {
    let line = "";
    const n = 6 + Math.floor(rand() * 10);
    for (let i = 0; i < n; i++) line += WORDS[Math.floor(rand() * WORDS.length)] + " ";
    line = line.trimEnd() + ".\n";
    parts.push(line);
    size += line.length;
  }
  return parts.join("");
}

// Prefixes of real token formats, each cut short or followed by a character the
// rules do not accept. They are built from pieces so this file holds no token.
const NEAR_MISS = ["sk" + "-", "ghp" + "_", "AKI" + "A", "xox" + "b-", "npm" + "_", "AIz" + "a", "sk" + "-ant-", "eyJ"];

function nearMissLine(rand, bytes) {
  let line = "";
  while (line.length < bytes) {
    const prefix = NEAR_MISS[Math.floor(rand() * NEAR_MISS.length)];
    line += prefix + "x".repeat(1 + Math.floor(rand() * 6)) + " ";
  }
  return line;
}

const SCENARIOS = [
  {
    name: "many small files",
    build(dir, rand) {
      for (let i = 0; i < 10000; i++) {
        const sub = path.join(dir, `d${i % 100}`);
        if (i < 100) mkdirSync(sub, { recursive: true });
        writeFileSync(path.join(sub, `note-${i}.md`), `# Note ${i}\n\n` + prose(rand, 4000));
      }
    },
  },
  {
    name: "few large files",
    build(dir, rand) {
      const block = prose(rand, 1024 * 1024);
      for (let i = 0; i < 50; i++) writeFileSync(path.join(dir, `big-${i}.md`), `# Part ${i}\n` + block.repeat(5));
    },
  },
  {
    name: "pathological lines",
    build(dir, rand) {
      // one 2 MB single-line JSON file
      const items = [];
      let size = 0;
      while (size < 2 * 1024 * 1024) {
        const item = JSON.stringify({ id: items.length, text: prose(rand, 40).replaceAll("\n", " ") });
        items.push(item);
        size += item.length + 1;
      }
      writeFileSync(path.join(dir, "minified.json"), "[" + items.join(",") + "]");
      // lines made of near-miss prefixes
      let text = "";
      for (let i = 0; i < 200; i++) text += nearMissLine(rand, 10000) + "\n";
      writeFileSync(path.join(dir, "near-misses.txt"), text);
    },
  },
];

function folderStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    files++;
    bytes += statSync(path.join(entry.parentPath ?? entry.path, entry.name)).size;
  }
  return { files, bytes };
}

/** Runs in a child process, so its peak memory belongs to one measurement only. */
async function measure(source) {
  const { planArchive, planJobs, scanPlan } = await import(pathToFileURL(path.join(root, "dist/archive/sync.js")).href);
  const { scanOnThreads } = await import(pathToFileURL(path.join(root, "dist/scan-pool.js")).href);
  const config = {
    repo: path.join(path.dirname(source), "repo"),
    sources: [{ from: source, to: "notes", area: "notes" }],
    exclude: [],
    maxFileSize: MAX_FILE_SIZE,
    mirror: false,
    allowSecrets: [],
    index: { extraFolders: [] },
  };
  const t0 = process.hrtime.bigint();
  const plans = planArchive(config);
  const t1 = process.hrtime.bigint();
  // as `vefkit archive` does it: on threads when there is enough to check
  const done = await scanOnThreads(planJobs(plans), { maxBytes: MAX_FILE_SIZE });
  const result = scanPlan(plans, () => false, MAX_FILE_SIZE, undefined, undefined, undefined, done);
  const t2 = process.hrtime.bigint();
  process.stdout.write(
    JSON.stringify({
      planSeconds: Number(t1 - t0) / 1e9,
      scanSeconds: Number(t2 - t1) / 1e9,
      planned: plans.reduce((n, p) => n + p.add.length, 0),
      findings: result.secrets.length,
      peakMB: process.resourceUsage().maxRSS / 1024, // kilobytes in Node
    }),
  );
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function main(argv) {
  const json = argv.includes("--json");
  const runsAt = argv.indexOf("--runs");
  const runs = runsAt >= 0 ? Number(argv[runsAt + 1]) : 3;
  if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs needs a positive whole number");

  const tmp = mkdtempSync(path.join(tmpdir(), "vefkit-bench-"));
  const cleanup = () => rmSync(tmp, { recursive: true, force: true });
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      cleanup();
      process.exit(130);
    });
  }
  const rows = [];
  try {
    for (const [index, scenario] of SCENARIOS.entries()) {
      const source = path.join(tmp, `s${index}`, "source");
      mkdirSync(source, { recursive: true });
      scenario.build(source, rng(1000 + index));
      const { files, bytes } = folderStats(source);
      const samples = [];
      for (let run = 0; run < runs; run++) {
        const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child", source], { encoding: "utf8", maxBuffer: 1 << 20 });
        if (child.status !== 0) throw new Error(`${scenario.name}: measurement failed\n${child.stderr}`);
        samples.push(JSON.parse(child.stdout));
      }
      if (samples.some((s) => s.findings !== 0)) throw new Error(`${scenario.name}: the generated data matched a secret rule`);
      if (samples.some((s) => s.planned !== files)) throw new Error(`${scenario.name}: planned ${samples[0].planned} of ${files} files`);
      const planSeconds = median(samples.map((s) => s.planSeconds));
      const scanSeconds = median(samples.map((s) => s.scanSeconds));
      const mb = bytes / 1048576;
      rows.push({
        scenario: scenario.name,
        files,
        mb: Math.round(mb * 10) / 10,
        planSeconds: Math.round(planSeconds * 1000) / 1000,
        scanSeconds: Math.round(scanSeconds * 1000) / 1000,
        scanMBPerSecond: Math.round((mb / scanSeconds) * 10) / 10,
        peakMB: Math.round(median(samples.map((s) => s.peakMB))),
      });
    }
  } finally {
    cleanup();
  }

  const info = { node: process.version, platform: `${process.platform} ${process.arch}`, runs };
  if (json) {
    process.stdout.write(JSON.stringify({ ...info, rows }, null, 2) + "\n");
    return;
  }
  const header = ["scenario", "files", "MB", "plan s", "scan s", "scan MB/s", "peak MB"];
  const body = rows.map((r) => [r.scenario, r.files, r.mb, r.planSeconds, r.scanSeconds, r.scanMBPerSecond, r.peakMB].map(String));
  const widths = header.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
  const line = (cells) => "| " + cells.map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join(" | ") + " |";
  const out = [line(header), "| " + widths.map((w, i) => (i === 0 ? "-".repeat(w) : "-".repeat(w - 1) + ":")).join(" | ") + " |", ...body.map(line)];
  process.stdout.write(out.join("\n") + `\n\nNode ${info.node} on ${info.platform}, median of ${runs} runs\n`);
}

if (process.argv[2] === "--child") await measure(process.argv[3]);
else main(process.argv.slice(2));
