/**
 * A JSON Schema validator for the tests, covering the keywords the vendored
 * SARIF 2.1.0 schema uses (draft-04: type, enum, properties, required,
 * additionalProperties, items, minItems, uniqueItems, minimum, maximum,
 * pattern, anyOf, oneOf, allOf, not and local $ref). `format` is not checked.
 * It exists so the package needs no schema library, even for tests.
 */
export interface JsonSchema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  items?: JsonSchema;
  minItems?: number;
  uniqueItems?: boolean;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  not?: JsonSchema;
  definitions?: Record<string, JsonSchema>;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

/** Returns the problems found, each with the JSON path it applies to. An empty list means valid. */
export function validateSchema(value: unknown, schema: JsonSchema, root: JsonSchema = schema, where = "$"): string[] {
  if (schema.$ref) {
    const match = /^#\/definitions\/(.+)$/.exec(schema.$ref);
    const target = match && root.definitions?.[match[1]!];
    if (!target) return [`${where}: unresolved $ref ${schema.$ref}`];
    return validateSchema(value, target, root, where);
  }
  const problems: string[] = [];
  const actual = typeOf(value);
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.includes(actual) && !(actual === "integer" && types.includes("number"))) {
      return [`${where}: expected ${types.join(" or ")}, got ${actual}`];
    }
  }
  if (schema.enum && !schema.enum.some((option) => JSON.stringify(option) === JSON.stringify(value))) {
    problems.push(`${where}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${where}: ${value} is below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${where}: ${value} is above ${schema.maximum}`);
  }
  if (typeof value === "string" && schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
    problems.push(`${where}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) problems.push(`${where}: needs at least ${schema.minItems} item(s)`);
    if (schema.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) problems.push(`${where}: items repeat`);
    if (schema.items) value.forEach((item, i) => problems.push(...validateSchema(item, schema.items!, root, `${where}[${i}]`)));
  }
  if (actual === "object") {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) if (!(key in record)) problems.push(`${where}: missing "${key}"`);
    for (const [key, child] of Object.entries(record)) {
      const sub = schema.properties?.[key];
      if (sub) problems.push(...validateSchema(child, sub, root, `${where}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${where}: unknown key "${key}"`);
      else if (typeof schema.additionalProperties === "object") {
        problems.push(...validateSchema(child, schema.additionalProperties, root, `${where}.${key}`));
      }
    }
  }
  for (const part of schema.allOf ?? []) problems.push(...validateSchema(value, part, root, where));
  if (schema.anyOf && !schema.anyOf.some((part) => validateSchema(value, part, root, where).length === 0)) {
    problems.push(`${where}: matches none of anyOf`);
  }
  if (schema.oneOf && schema.oneOf.filter((part) => validateSchema(value, part, root, where).length === 0).length !== 1) {
    problems.push(`${where}: must match exactly one of oneOf`);
  }
  if (schema.not && validateSchema(value, schema.not, root, where).length === 0) problems.push(`${where}: matches a schema it must not`);
  return problems;
}
