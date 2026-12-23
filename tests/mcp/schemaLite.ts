/**
 * Minimal JSON Schema checker for tests only (no dependencies). Supports exactly the keywords
 * src/mcp/schemas.ts uses: type (string|array), properties, required, additionalProperties:false,
 * items, enum, minimum, maximum, minLength, maxLength, pattern, anyOf, oneOf.
 * Throws on an unsupported keyword, so a schema can't silently use something unchecked.
 * Returns a list of error paths ([] = valid).
 */
const SUPPORTED = new Set([
  "type", "properties", "required", "additionalProperties", "items", "enum", "minimum", "maximum",
  "minLength", "maxLength", "pattern", "anyOf", "oneOf", "description",
]);

type Schema = Record<string, unknown>;

function typeOk(t: string, v: unknown): boolean {
  switch (t) {
    case "object": return v !== null && typeof v === "object" && !Array.isArray(v);
    case "array": return Array.isArray(v);
    case "string": return typeof v === "string";
    case "integer": return typeof v === "number" && Number.isInteger(v);
    case "number": return typeof v === "number" && Number.isFinite(v);
    case "boolean": return typeof v === "boolean";
    case "null": return v === null;
    default: throw new Error(`unsupported type ${t}`);
  }
}

export function check(schema: Schema, v: unknown, path = "$"): string[] {
  for (const k of Object.keys(schema)) if (!SUPPORTED.has(k)) throw new Error(`${path}: unsupported keyword ${k}`);
  const errs: string[] = [];
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
    if (!types.some((t) => typeOk(t, v))) return [`${path}: type ${types.join("|")}`];
  }
  if (schema.enum && !(schema.enum as unknown[]).includes(v)) errs.push(`${path}: enum`);
  if (typeof v === "number") {
    if (typeof schema.minimum === "number" && v < schema.minimum) errs.push(`${path}: minimum`);
    if (typeof schema.maximum === "number" && v > schema.maximum) errs.push(`${path}: maximum`);
  }
  if (typeof v === "string") {
    const len = [...v].length;
    if (typeof schema.minLength === "number" && len < schema.minLength) errs.push(`${path}: minLength`);
    if (typeof schema.maxLength === "number" && len > schema.maxLength) errs.push(`${path}: maxLength`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(v)) errs.push(`${path}: pattern`);
  }
  if (Array.isArray(v) && schema.items) v.forEach((x, i) => errs.push(...check(schema.items as Schema, x, `${path}[${i}]`)));
  if (v !== null && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const props = (schema.properties ?? {}) as Record<string, Schema>;
    for (const r of (schema.required ?? []) as string[]) if (!Object.hasOwn(o, r)) errs.push(`${path}.${r}: required`);
    for (const [k, val] of Object.entries(o)) {
      if (Object.hasOwn(props, k)) errs.push(...check(props[k]!, val, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}.${k}: additional`);
    }
  }
  if (schema.anyOf && !(schema.anyOf as Schema[]).some((s) => check(s, v, path).length === 0)) errs.push(`${path}: anyOf`);
  if (schema.oneOf) {
    const n = (schema.oneOf as Schema[]).filter((s) => check(s, v, path).length === 0).length;
    if (n !== 1) errs.push(`${path}: oneOf matched ${n}`);
  }
  return errs;
}
