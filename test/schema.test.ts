import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CONFIG_SCHEMA_URL, initCommand, STARTER_CONFIG } from "../src/commands/init.js";
import { parseArchiveConfig, parseConfig } from "../src/config.js";

type Json = unknown;
interface Schema {
  $id?: string;
  type?: string | string[];
  properties?: Record<string, Schema>;
  if?: Schema;
  then?: Schema;
  required?: string[];
  additionalProperties?: boolean;
  items?: Schema;
  minItems?: number;
  minLength?: number;
  minimum?: number;
  enum?: Json[];
  dependencies?: Record<string, string[] | Schema>;
  anyOf?: Schema[];
  pattern?: string;
  default?: Json;
  description?: string;
}

const root = process.cwd();
const readJson = (file: string): Json => JSON.parse(readFileSync(file, "utf8"));
const schema = readJson(path.join(root, "schema", "vefkit.config.schema.json")) as Schema;

function typeOf(value: Json): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** A validator for the few JSON Schema keywords this schema uses. Returns the problems found. */
function validate(value: Json, s: Schema, where = "config"): string[] {
  const problems: string[] = [];
  if (s.if && s.then && validate(value, s.if, where).length === 0) problems.push(...validate(value, s.then, where));
  if (s.anyOf && s.anyOf.every((option) => validate(value, option, where).length)) problems.push(`${where}: matches no allowed form`);
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  if (types.length && !types.includes(typeOf(value)) && !(types.includes("integer") && Number.isInteger(value))) {
    return [`${where}: expected ${types.join(" or ")}, got ${typeOf(value)}`];
  }
  if (s.enum && !s.enum.includes(value)) problems.push(`${where}: invalid choice`);
  if (typeof value === "number" && s.minimum !== undefined && value < s.minimum) problems.push(`${where}: too small`);
  if (typeof value === "string") {
    if (s.minLength !== undefined && value.length < s.minLength) problems.push(`${where}: too short`);
    if (s.pattern !== undefined && !new RegExp(s.pattern).test(value)) problems.push(`${where}: does not match ${s.pattern}`);
  }
  if (Array.isArray(value)) {
    if (s.minItems !== undefined && value.length < s.minItems) problems.push(`${where}: needs at least ${s.minItems} item(s)`);
    if (s.items) value.forEach((item, i) => problems.push(...validate(item, s.items!, `${where}[${i}]`)));
  }
  if (typeOf(value) === "object") {
    const record = value as Record<string, Json>;
    for (const key of s.required ?? []) if (!(key in record)) problems.push(`${where}: missing "${key}"`);
    for (const [key, child] of Object.entries(record)) {
      const needs = s.dependencies?.[key] ?? [];
      if (!Array.isArray(needs)) problems.push(...validate(value, needs, where));
      else for (const required of needs) {
        if (!(required in record)) problems.push(`${where}.${key}: missing "${required}"`);
      }
      const sub = s.properties?.[key];
      if (sub) problems.push(...validate(child, sub, `${where}.${key}`));
      else if (s.additionalProperties === false) problems.push(`${where}: unknown key "${key}"`);
    }
  }
  return problems;
}

const archiveSchema = schema.properties!.archive!;

test("schema: the example config is valid", () => {
  assert.deepEqual(validate(readJson(path.join(root, "vefkit.config.example.json")), schema), []);
});

test("schema: what `vefkit init` writes is valid, with and without folders", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "vefkit-schema-"));
  const bare = path.join(dir, "bare");
  const withFolder = path.join(dir, "with-folder");
  const notes = path.join(dir, "notes");
  for (const d of [bare, withFolder, notes]) mkdirSync(d);

  assert.equal(await initCommand.run({ argv: [], cwd: bare, log: () => {} }), 0);
  assert.equal(await initCommand.run({ argv: [notes], cwd: withFolder, log: () => {} }), 0);
  for (const repo of [bare, withFolder]) {
    const written = readJson(path.join(repo, "vefkit.config.json")) as { $schema?: string };
    assert.deepEqual(validate(written, schema), []);
    assert.equal(written.$schema, CONFIG_SCHEMA_URL);
  }
});

test("schema: its $id is the URL that init writes", () => {
  assert.equal(schema.$id, CONFIG_SCHEMA_URL);
});

test("schema: has every key of ArchiveConfig, and no key the parser does not know", () => {
  const parsed = parseArchiveConfig(STARTER_CONFIG.archive, root);
  const inSchema = Object.keys(archiveSchema.properties!).sort();
  // fails when ArchiveConfig gains a key and the schema is not updated, or the other way round
  assert.deepEqual(inSchema, Object.keys(parsed).sort());

  const source = Object.keys(archiveSchema.properties!.sources!.items!.properties!).sort();
  const session = { from: "example", to: "sessions", sessions: "markdown" };
  const withOptions = parseArchiveConfig({ sources: [session] }, root).sources[0]!;
  assert.deepEqual(validate({ archive: { sources: [{ ...session, toolResultLines: 0 }] } }, schema), []);
  for (const options of [{ toolResultLines: 5 }, { onSecret: "redact" }]) {
    assert.deepEqual(validate({ archive: { sources: [{ ...session, ...options }] } }, schema), []);
    assert.deepEqual(validate({ archive: { sources: [{ preset: "claude-code", to: "c", ...options }] } }, schema), []);
  }
  // "preset" stands in for "from"; a parsed source keeps it only when one was used
  assert.deepEqual(source, [...Object.keys(withOptions), "preset"].sort());
  assert.deepEqual(validate({ archive: { sources: [{ preset: "claude-code", to: "claude-code" }] } }, schema), []);
  assert.deepEqual(validate({ archive: { sources: [{ preset: "codex", to: "codex" }] } }, schema), []);
  assert.deepEqual(validate({ archive: { sources: [{ preset: "gemini", to: "gemini" }] } }, schema), []);
  assert.ok(validate({ archive: { sources: [{ preset: "cursor", to: "x" }] } }, schema).length > 0);
  const format = archiveSchema.properties!.sources!.items!.properties!.sessionFormat!;
  assert.equal(withOptions.sessionFormat, format.default);
  for (const sessionFormat of format.enum!) {
    const config = { sources: [{ ...session, sessionFormat }] };
    assert.deepEqual(validate({ archive: config }, schema), []);
    assert.equal(parseArchiveConfig(config, root).sources[0]!.sessionFormat, sessionFormat);
  }
  assert.equal(withOptions.onSecret, archiveSchema.properties!.sources!.items!.properties!.onSecret!.default);
  assert.equal(withOptions.toolResultLines, archiveSchema.properties!.sources!.items!.properties!.toolResultLines!.default);
});

test("schema: defaults match what the parser does when a key is left out", () => {
  const parsed = parseArchiveConfig({ sources: [{ from: "a", to: "a" }] }, root);
  const props = archiveSchema.properties!;
  assert.equal(parsed.mirror, props.mirror!.default);
  assert.deepEqual(parsed.exclude, props.exclude!.default);
  assert.deepEqual(parsed.allowSecrets, props.allowSecrets!.default);
  assert.equal(parsed.maxFileSize, parseArchiveConfig({ sources: [{ from: "a", to: "a" }], maxFileSize: props.maxFileSize!.default }, root).maxFileSize);
  assert.equal(parsed.repo, path.resolve(root, String(props.repo!.default)));
});

test("schema: every property has a description", () => {
  const walk = (s: Schema, where: string): void => {
    for (const [key, child] of Object.entries(s.properties ?? {})) {
      assert.ok(child.description, `${where}.${key} has no description`);
      walk(child, `${where}.${key}`);
      if (child.items) walk(child.items, `${where}.${key}[]`);
    }
  };
  walk(schema, "config");
});

test("schema: rejects what the parser rejects", () => {
  const bad: Json[] = [
    { archive: { sources: [] } },
    { archive: { sources: [{ from: "a" }] } },
    { archive: { sources: [{ from: "a", to: "a", area: "two words" }] } },
    { archive: { sources: [{ from: "a", to: "a", sessions: "raw" }] } },
    { archive: { sources: [{ from: "a", to: "a", sessionFormat: "opencode" }] } },
    { archive: { sources: [{ from: "a", to: "a", sessions: "markdown", sessionFormat: "anything" }] } },
    { archive: { sources: [{ from: "a", to: "a", sessions: "markdown", sessionFormat: "muse", toolResultLines: 2 }] } },
    { archive: { sources: [{ from: "a", to: "a", toolResultLines: 2 }] } },
    { archive: { sources: [{ from: "a", to: "a", sessions: "markdown", toolResultLines: -1 }] } },
    { archive: { sources: [{ from: "a", to: "a", onSecret: "redact" }] } },
    { archive: { sources: [{ from: "a", to: "a", sessions: "markdown", onSecret: "hide" }] } },
    { archive: { sources: [{ from: "a", to: "a" }], mirror: "yes" } },
    { archive: { sources: [{ from: "a", to: "a" }], exclude: "*.log" } },
    { archive: { repo: 1, sources: [{ from: "a", to: "a" }] } },
  ];
  for (const config of bad) {
    assert.notDeepEqual(validate(config, schema), [], JSON.stringify(config));
    assert.throws(() => parseConfig(config, path.join(root, "vefkit.config.json")), JSON.stringify(config));
  }
});

test("config: a $schema key is accepted by the parser", () => {
  const config = parseConfig({ $schema: CONFIG_SCHEMA_URL, ...STARTER_CONFIG }, path.join(root, "vefkit.config.json"));
  assert.equal(config.archive?.sources.length, 2);
});
