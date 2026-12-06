// Arguments: each tool's JSON Schema, checked here before any service is called (an MCP
// server gets arguments as the AI sent them). Defaults come from the schema.
import { SocialError } from "./types.js";

export type Schema = {
  type?: string | string[];
  description?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  enum?: unknown[];
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  default?: unknown;
};

export const s = {
  str: (o: Omit<Schema, "type"> = {}): Schema => ({ type: "string", ...o }),
  int: (o: Omit<Schema, "type"> = {}): Schema => ({ type: "integer", ...o }),
  bool: (o: Omit<Schema, "type"> = {}): Schema => ({ type: "boolean", ...o }),
  list: (items: Schema, o: Omit<Schema, "type" | "items"> = {}): Schema => ({ type: "array", items, ...o }),
};

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/** The value checked against its schema (defaults filled in), or a SocialError naming what's wrong. */
export function check(schema: Schema, value: unknown, where: string): unknown {
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const got = typeOf(value);
    if (!types.some((t) => got === t || (t === "number" && got === "integer"))) throw new SocialError(`${where} should be ${types.join(" or ")}.`);
  }
  if (schema.enum && !schema.enum.includes(value)) throw new SocialError(`${where} should be one of: ${schema.enum.join(", ")}.`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) throw new SocialError(`${where} can't be empty.`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new SocialError(`${where} is too long (at most ${schema.maxLength.toLocaleString("en-US")} characters).`);
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) throw new SocialError(`${where} isn't in the expected form.`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) throw new SocialError(`${where} should be at least ${schema.minimum}.`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new SocialError(`${where} should be at most ${schema.maximum}.`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) throw new SocialError(`${where} needs at least ${schema.minItems} item${schema.minItems === 1 ? "" : "s"}.`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) throw new SocialError(`${where} has too many items (at most ${schema.maxItems}).`);
    const items = schema.items;
    return items ? value.map((v, i) => check(items, v, `${where}[${i}]`)) : value;
  }
  if (schema.properties && typeOf(value) === "object") return object(schema, value as Record<string, unknown>, where);
  return value;
}

export function object(schema: Schema, value: Record<string, unknown>, where: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(schema.properties ?? {})) {
    const name = where ? `${where}.${key}` : key;
    const given = value[key];
    if (given === undefined || given === null || given === "") {
      if (schema.required?.includes(key)) throw new SocialError(`${name} is needed.`);
      if (inner.default !== undefined) out[key] = inner.default;
      continue;
    }
    out[key] = check(inner, given, name);
  }
  return out;
}

export type Args = Record<string, unknown>;
