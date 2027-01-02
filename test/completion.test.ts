import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { main } from "../src/cli.js";
import { completionScript } from "../src/commands/completion.js";
import { commands } from "../src/commands/index.js";
import type { Command, OptionSpec } from "../src/commands/types.js";

const shells = ["bash", "zsh", "fish"] as const;
const errors: string[] = [];
const output: string[] = [];
const originalError = console.error;
const originalLog = console.log;

beforeEach(() => {
  errors.length = 0;
  console.error = (...args: unknown[]) => errors.push(args.map(String).join(" "));
  output.length = 0;
  console.log = (...args: unknown[]) => output.push(args.map(String).join(" "));
});

afterEach(() => {
  console.error = originalError;
  console.log = originalLog;
});

async function printScript(shell: string): Promise<string> {
  output.length = 0;
  errors.length = 0;
  const code = await main(["completion", shell]);
  assert.equal(code, 0, shell);
  assert.deepEqual(errors, [], shell);
  return output.join("\n");
}

test("every shell prints a non-empty script with every command and every long flag", async () => {
  for (const shell of shells) {
    const script = await printScript(shell);
    assert.ok(script.length > 0, shell);
    for (const command of commands) {
      assert.ok(script.includes(command.name), `${shell}: ${command.name}`);
      for (const flag of Object.keys(command.options)) {
        assert.ok(script.includes(`--${flag}`), `${shell}: ${command.name} --${flag}`);
      }
    }
  }
});

test("missing and unknown shells exit 2 and print nothing to stdout", async () => {
  for (const argv of [["completion"], ["completion", "powershell"]]) {
    output.length = 0;
    errors.length = 0;
    assert.equal(await main(argv), 2, argv.join(" "));
    assert.deepEqual(output, [], argv.join(" "));
    assert.match(errors.join("\n"), /expected bash, zsh or fish/, argv.join(" "));
  }
  output.length = 0;
  errors.length = 0;
  assert.equal(await main(["completion", "powershell"]), 2);
  assert.match(errors[0]!, /^vefkit completion: unknown shell "powershell" \(expected bash, zsh or fish\)$/);
});

test("PROOF: a new option on a fake command appears in all three scripts", () => {
  const fakeOptions: Record<string, OptionSpec> = { help: { type: "boolean", short: "h" } };
  const fake: Command = {
    name: "frob",
    summary: "A fake command",
    usage: "Usage: vefkit frob",
    options: fakeOptions,
    async run() {
      return 0;
    },
  };
  const before = shells.map((shell) => completionScript(shell, [fake]));
  fakeOptions.frobnicate = { type: "boolean" };
  const after = shells.map((shell) => completionScript(shell, [fake]));
  for (let i = 0; i < shells.length; i++) {
    assert.ok(!before[i]!.includes("frobnicate"), `${shells[i]}: new flag leaked into the first script`);
    assert.ok(after[i]!.includes("frobnicate"), `${shells[i]}: new flag missing from the second script`);
  }
});

test("--config completes files and --format completes its words in every shell", async () => {
  const bash = await printScript("bash");
  assert.match(bash, /--config\)\n\s+_vefkit_files "\$cur"/);
  assert.match(bash, /--format\)\n\s+COMPREPLY=\( \$\(compgen -W "text json sarif"/);

  const zsh = await printScript("zsh");
  assert.match(zsh, /--config\)\n\s+_files/);
  assert.match(zsh, /--format\)\n\s+compadd -- text json sarif/);

  const fish = await printScript("fish");
  assert.match(fish, /-l config -s c -r -F/);
  assert.match(fish, /-l format -xa "text json sarif"/);
});

test("completion is a registered command and completes its own shell names", async () => {
  assert.ok(commands.some((command) => command.name === "completion"));
  for (const shell of shells) {
    const script = await printScript(shell);
    assert.ok(script.includes("completion"), `${shell}: completion command`);
    assert.ok(script.includes("bash zsh fish"), `${shell}: shell names`);
  }
  const fish = await printScript("fish");
  assert.ok(fish.includes("__fish_seen_subcommand_from completion"));
});

test("every command's options keys match the long flags in its usage text", () => {
  for (const command of commands) {
    const start = command.usage.indexOf("Options:");
    assert.notEqual(start, -1, `${command.name}: usage has an Options section`);
    const section = command.usage.slice(start);
    // Double-quoted text quotes shell examples ("git pull --rebase"), not option declarations.
    const prose = section.replace(/"[^"]*"/g, "");
    const fromUsage = new Set<string>();
    for (const match of prose.matchAll(/--([a-z-]+)/g)) {
      if (match[1]) fromUsage.add(match[1]);
    }
    assert.deepEqual([...fromUsage].sort(), Object.keys(command.options).sort(), command.name);
  }
});

test("parseArgs accepts the commands' options objects (rules --format json returns 0)", async () => {
  output.length = 0;
  errors.length = 0;
  assert.equal(await main(["rules", "--format", "json"]), 0);
  assert.deepEqual(errors, []);
  assert.ok(Array.isArray(JSON.parse(output.join("\n"))));
});

function hasShell(name: string): boolean {
  return spawnSync(name, ["-c", "exit 0"]).status === 0;
}

const bareCommand: Command = { name: "bare", summary: "no flags", usage: "", options: {}, run: async () => 0 };

test("an empty command list and a command without flags still give valid scripts", { skip: !hasShell("bash") }, () => {
  for (const list of [[], [bareCommand]]) {
    const script = completionScript("bash", list);
    assert.equal(spawnSync("bash", ["-n"], { input: script }).status, 0);
    if (hasShell("zsh")) assert.equal(spawnSync("zsh", ["-n"], { input: completionScript("zsh", list) }).status, 0);
    assert.ok(completionScript("fish", list).length > 0);
  }
});

test("the bash script completes in a real bash, including file names with spaces", { skip: !hasShell("bash") }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-completion-"));
  writeFileSync(path.join(dir, "my file.json"), "{}");
  const script = completionScript("bash", commands);
  const probe = (words: string[]): string => {
    const driver = [
      script,
      `COMP_WORDS=(${words.map((w) => `'${w}'`).join(" ")})`,
      `COMP_CWORD=${words.length - 1}`,
      "_vefkit",
      'for r in "${COMPREPLY[@]}"; do echo "[$r]"; done',
    ].join("\n");
    const result = spawnSync("bash", ["-c", driver], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  assert.equal(probe(["vefkit", "ar"]), "[archive]\n");
  assert.match(probe(["vefkit", "archive", "--"]), /\[--config\]/);
  assert.equal(probe(["vefkit", "scan", "--format", ""]), "[text]\n[json]\n[sarif]\n");
  assert.equal(probe(["vefkit", "completion", ""]), "[bash]\n[zsh]\n[fish]\n");
  assert.equal(probe(["vefkit", "scan", "-c", "my"]), "[my file.json]\n");
  // scan and lint take paths: a word that does not start with "-" completes files
  assert.equal(probe(["vefkit", "scan", "my"]), "[my file.json]\n");
  assert.equal(probe(["vefkit", "lint", "my"]), "[my file.json]\n");
  assert.match(probe(["vefkit", "scan", "--"]), /\[--exclude\]/);
  assert.equal(probe(["vefkit", "rules", "my"]), "");
});

test("the zsh script parses in zsh", { skip: !hasShell("zsh") }, () => {
  assert.equal(spawnSync("zsh", ["-n"], { input: completionScript("zsh", commands) }).status, 0);
});

test("a command with path positionals completes files in every shell; one with none does not", () => {
  const paths: Command = { ...bareCommand, name: "paths", positionals: "file" };
  const bash = completionScript("bash", [paths, bareCommand]);
  const zsh = completionScript("zsh", [paths, bareCommand]);
  const fish = completionScript("fish", [paths, bareCommand]);
  assert.match(bash, /paths\)\n\s+if \[\[ "\$cur" == -\* \]\]; then\n\s+COMPREPLY=\(\)\n\s+else\n\s+_vefkit_files "\$cur"/);
  assert.match(zsh, /paths\)[\s\S]*?_files\n[\s\S]*?bare\)/);
  assert.match(fish, /__fish_seen_subcommand_from paths" -F/);
  assert.doesNotMatch(fish, /__fish_seen_subcommand_from bare" -F/);
});

test("scan, lint and init declare path positionals; completion declares the shell names", () => {
  const byName = (name: string): Command | undefined => commands.find((c) => c.name === name);
  for (const name of ["scan", "lint", "init"]) assert.equal(byName(name)?.positionals, "file");
  assert.deepEqual(byName("completion")?.positionals, ["bash", "zsh", "fish"]);
  for (const name of ["archive", "index", "doctor", "rules"]) assert.equal(byName(name)?.positionals, undefined);
});

test("more than one shell name is a usage error", async () => {
  assert.equal(await main(["completion", "bash", "zsh"]), 2);
  assert.deepEqual(output, []);
  assert.match(errors.join("\n"), /expected one shell/);
  errors.length = 0;
  assert.equal(await main(["completion", "bash"]), 0);
});

test("the fish script completes in a real fish: paths only where positionals are files", { skip: !hasShell("fish") }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-completion-fish-"));
  writeFileSync(path.join(dir, "alpha.txt"), "");
  writeFileSync(path.join(dir, "beta.json"), "");
  const script = path.join(dir, "vefkit.fish");
  writeFileSync(script, completionScript("fish", commands));
  const probe = (line: string): string[] => {
    const result = spawnSync("fish", ["--no-config", "-c", `source ${script}; complete -C '${line}'`], { cwd: dir, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")[0] ?? "");
  };
  assert.deepEqual(probe("vefkit scan al"), ["alpha.txt"]);
  assert.deepEqual(probe("vefkit lint be"), ["beta.json"]);
  assert.deepEqual(probe("vefkit rules al"), []);
  assert.deepEqual(probe("vefkit archive al"), []);
  assert.ok(probe("vefkit completion ").includes("fish"));
  assert.ok(probe("vefkit scan --").includes("--format"));
  assert.ok(probe("vefkit archive --config al").includes("alpha.txt"));
});

test("docs/commands.md lists every option of every command", () => {
  const page = readFileSync("docs/commands.md", "utf8");
  const block = /```text\n([^]*?)```/.exec(page)![1]!;
  for (const command of commands) {
    // a command may have more than one usage paragraph, each starting at the left margin
    const text = block.split(/\n(?=vefkit )/).filter((part) => part.startsWith(`vefkit ${command.name}`)).join("\n");
    assert.ok(text, `docs/commands.md has no "vefkit ${command.name}"`);
    for (const option of Object.keys(command.options)) {
      if (option !== "help") assert.match(text, new RegExp(`--${option}(?![\\w-])`), `${command.name} --${option}`);
    }
  }
});
