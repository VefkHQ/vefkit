import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { commands } from "../src/commands/index.js";

const DIR = ".github/workflows";
const workflows = readdirSync(DIR)
  .filter((name) => name.endsWith(".yml"))
  .map((name) => ({ name, text: readFileSync(path.join(DIR, name), "utf8") }));

test("the welcome workflow has write access, so it never checks out or runs pull request code", () => {
  const welcome = workflows.find((w) => w.name === "welcome.yml")!.text;
  assert.match(welcome, /\non:\n {2}issues:\n {4}types: \[opened\]\n\npermissions/);
  assert.match(welcome, /\npermissions: \{\}\n/);
  assert.match(welcome, /\n {4}permissions:\n {6}issues: write\n {6}pull-requests: write\n {4}steps:/);
  // exactly one step: the pinned GitHub action. No checkout, no shell.
  const steps = welcome.slice(welcome.indexOf("    steps:"));
  assert.deepEqual(steps.match(/^ {6}- /gm)?.length, 1);
  assert.match(steps, /uses: actions\/first-interaction@[0-9a-f]{40} # v\d+\.\d+\.\d+\n/);
  assert.doesNotMatch(steps, /actions\/checkout|^\s+(- )?run:/m);
  // fixed text only: nothing from the event is put into the comment or a command
  assert.doesNotMatch(steps, /\$\{\{/);
  assert.doesNotMatch(welcome, /within \d+|hours|days/i, "no promise about response times");
});

test("no workflow uses pull_request_target: the Actions policy of the repository refuses it", () => {
  for (const { name, text } of workflows) assert.doesNotMatch(text, /^\s*pull_request_target:/m, name);
});

test("the dev container is the official Node 22 image with npm ci, and is not published", () => {
  const container = JSON.parse(readFileSync(".devcontainer/devcontainer.json", "utf8")) as Record<string, unknown>;
  assert.deepEqual(Object.keys(container).sort(), ["image", "name", "postCreateCommand"]);
  assert.match(String(container.image), /^mcr\.microsoft\.com\/devcontainers\/javascript-node:22(-[a-z]+)?$/);
  assert.equal(container.postCreateCommand, "npm ci");
  const { files } = JSON.parse(readFileSync("package.json", "utf8")) as { files: string[] };
  assert.ok(!files.some((entry) => entry.startsWith(".devcontainer")));
});

test("the secret rule issue form carries its labels, the warning and the required fields", () => {
  const form = readFileSync(".github/ISSUE_TEMPLATE/secret-rule.yml", "utf8");
  assert.match(form, /^name: Add a secret rule\n/);
  assert.match(form, /\nlabels: \[enhancement, good first issue, secret-rule\]\n/);
  assert.match(form, /\*\*Never paste a real token/);
  for (const id of ["service", "format", "source", "example", "lookalikes", "confirm"]) assert.ok(form.includes(`id: ${id}\n`), id);
  // every `type:` is one GitHub's form schema knows
  for (const type of form.match(/- type: \w+/g) ?? []) assert.match(type, /- type: (markdown|input|textarea|checkboxes|dropdown)$/);
  assert.match(readFileSync("CONTRIBUTING.md", "utf8"), /## Add a secret rule in 15 minutes[\s\S]*npm-token[\s\S]*put\s+together\s+when\s+the\s+test\s+runs/);
});

test("release notes are grouped by label, without bot accounts, and CHANGELOG states the credit convention", () => {
  const config = readFileSync(".github/release.yml", "utf8");
  assert.match(config, /^changelog:\n {2}exclude:\n {4}authors:\n {6}- dependabot\[bot\]\n/m);
  const titles = [...config.matchAll(/- title: (.+)/g)].map((m) => m[1]);
  assert.deepEqual(titles, ["New commands and features", "Fixes", "Docs", "Other changes"]);
  assert.match(config, /- title: Other changes\n {6}labels:\n {8}- "\*"\n/);
  const changelog = readFileSync("CHANGELOG.md", "utf8");
  assert.match(changelog.slice(0, changelog.indexOf("## [Unreleased]")), /`By @user in #PR\.`/);
  assert.match(readFileSync("CONTRIBUTING.md", "utf8"), /`By @you in #123\.`/);
});

test("the comparison page is short, sourced and linked from the README", () => {
  const page = readFileSync("docs/comparison.md", "utf8");
  assert.ok(page.split(/\s+/).length < 400);
  for (const row of page.split("\n").filter((line) => line.startsWith("| [")))
    assert.match(row, /^\| \[[^\]]+\]\(https:\/\//, row);
  assert.equal(page.split("\n").filter((line) => line.startsWith("| [")).length, 4);
  for (const limit of ["git history", "entropy", "verify credentials", "encrypt"]) assert.ok(page.includes(limit), limit);
  assert.doesNotMatch(page, /better than/i);
  assert.match(readFileSync("README.md", "utf8"), /\]\(docs\/comparison\.md\)/);
});

test("every FAQ answer is short and links to the details", () => {
  const readme = readFileSync("README.md", "utf8");
  const faq = readme.slice(readme.indexOf("\n## FAQ\n"), readme.indexOf("\n## Roadmap\n"));
  const answers = faq.split(/\n\*\*.+\*\*\n/).slice(1);
  assert.equal(answers.length, 5);
  for (const answer of answers) {
    // at most three sentences before the pointer to the details
    const sentences = answer.replace(/\s+/g, " ").split(/(?<=[.:]) (?=[A-Z`"])/).filter((s) => !/^See \[|^\[/.test(s.trim()));
    assert.ok(sentences.length <= 4, answer);
    // test/docs-links.test.ts checks that the target exists
    assert.match(answer, /\]\((?:docs\/[a-z-]+\.md)?(?:#[a-z0-9-]+)?\)/);
  }
  assert.match(faq, /"!\*\.jsonl"/);
});

test("Dependabot does not propose a major @types/node: the types must match the oldest supported Node", () => {
  const config = readFileSync(".github/dependabot.yml", "utf8");
  const npm = config.slice(config.indexOf('package-ecosystem: "npm"'));
  assert.match(npm, /\n {4}ignore:\n(?: {6}#.*\n)* {6}- dependency-name: "@types\/node"\n {8}update-types: \["version-update:semver-major"\]\n/);
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { engines: { node: string }; devDependencies: Record<string, string> };
  // the installed types are not newer than two majors above the minimum, and never below it
  const minimum = Number(/\d+/.exec(pkg.engines.node)![0]);
  const types = Number(/\d+/.exec(pkg.devDependencies["@types/node"]!)![0]);
  assert.ok(types >= minimum && types <= minimum + 2, `@types/node ${types} against Node >=${minimum}`);
});

test("the secret rule walk-through stays under 60 lines and shows the current sample format", () => {
  const contributing = readFileSync("CONTRIBUTING.md", "utf8");
  const start = contributing.indexOf("## Add a secret rule in 15 minutes");
  const section = contributing.slice(start, contributing.indexOf("\n## ", start + 1));
  assert.ok(section.split("\n").length < 60, `${section.split("\n").length} lines`);
  assert.match(section, /test\/helpers\/secret-samples\.ts[\s\S]*RULE_SAMPLES[\s\S]*match: \[[\s\S]*noMatch: \[/);
  // the snippet is the real entry, so it cannot drift from the code
  const real = /  "npm-token": \{\n    match: .*\n    noMatch: .*\n  \},/.exec(readFileSync("test/helpers/secret-samples.ts", "utf8"))![0];
  assert.ok(section.includes(real.replace(/^  /gm, "   ")), "the npm-token snippet differs from test/helpers/secret-samples.ts");
});

test("README and CONTRIBUTING link the list of small unclaimed first issues, and CONTRIBUTING explains the labels", () => {
  const query = "label%3A%22good+first+issue%22+label%3A%22size%3A+S%22+-label%3Aclaimed";
  for (const file of ["README.md", "CONTRIBUTING.md"]) assert.ok(readFileSync(file, "utf8").includes(query), file);
  const contributing = readFileSync("CONTRIBUTING.md", "utf8");
  for (const label of ["`size: S`", "`size: M`", "`size: L`", "`claimed`"]) assert.ok(contributing.includes(label), label);
});

test("the feature form has the optional fields of the issue standard, and CONTRIBUTING writes the standard down", () => {
  const form = readFileSync(".github/ISSUE_TEMPLATE/feature.yml", "utf8");
  for (const id of ["problem", "proposal", "alternatives", "files", "done", "help"]) assert.ok(form.includes(`    id: ${id}\n`), id);
  for (const type of form.match(/- type: \w+/g) ?? []) assert.match(type, /- type: (markdown|input|textarea|checkboxes|dropdown)$/);
  // only the first field is required
  assert.equal(form.match(/required: true/g)?.length, 1);
  const contributing = readFileSync("CONTRIBUTING.md", "utf8");
  const standard = contributing.slice(contributing.indexOf("## Filing issues"), contributing.indexOf("## Conduct"));
  const parts = [...standard.matchAll(/^\d\. \*\*(.+?)\*\*/gm)].map((m) => m[1]);
  assert.deepEqual(parts, ["Outcome", "Files to touch", "Test to copy", "Checklist", "Not in scope", "Done when", "Size"]);
});

test("CI runs the test suite in the image the dev container uses", () => {
  const { image } = JSON.parse(readFileSync(".devcontainer/devcontainer.json", "utf8")) as { image: string };
  const ci = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.ok(ci.includes(`    container: ${image}\n`), `ci.yml has no job in ${image}`);
});

test("the Claude Code plugin has the version of the package, and its skill names only commands and options that exist", () => {
  const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as { version: string };
  assert.equal(json(".claude-plugin/plugin.json").version, json("package.json").version, "raise the version in .claude-plugin/plugin.json too");
  const known: Record<string, readonly string[]> = Object.fromEntries(
    commands.map((command) => [command.name, Object.keys(command.options)]),
  );
  const skill = readFileSync("skills/vefkit-archive/SKILL.md", "utf8");
  const used = [...skill.matchAll(/`vefkit ([a-z]+)([^`]*)`/g)];
  assert.ok(used.length >= 4);
  for (const [text, name, rest] of used) {
    assert.ok(known[name!], text);
    for (const [, option] of rest!.matchAll(/--([a-z-]+)/g)) assert.ok(known[name!]!.includes(option!), text);
  }
  for (const [text, option] of skill.matchAll(/`--([a-z-]+)`/g)) assert.ok(known.archive!.includes(option!), text);
});

test("every action is pinned to a commit, and no checkout leaves its token on disk for the code it runs", () => {
  for (const { name, text } of workflows) {
    for (const [line, ref] of text.matchAll(/uses: (?!\.\/)\S+@(\S+).*/g)) assert.match(ref!, /^[0-9a-f]{40}$/, `${name}: ${line}`);
    for (const step of text.split(/^ {6}- /m).filter((part) => part.startsWith("uses: actions/checkout@") || part.includes("\n        uses: actions/checkout@"))) {
      assert.match(step, /persist-credentials: false/, name);
    }
    assert.match(text, /^permissions:/m, name);
  }
});
