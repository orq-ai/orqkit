import { z } from "zod/v4";

import { camelToSnake } from "./python-json.js";

type Json = Record<string, unknown>;

function rename(node: unknown, key: (name: string) => string): unknown {
  if (Array.isArray(node)) return node.map((item) => rename(item, key));
  if (node === null || typeof node !== "object") return node;
  const out: Json = {};
  for (const [name, value] of Object.entries(node)) {
    if (name === "properties" && value && typeof value === "object")
      out[name] = Object.fromEntries(
        Object.entries(value).map(([prop, child]) => [
          key(prop),
          rename(child, key),
        ]),
      );
    else if (name === "required" && Array.isArray(value))
      out[name] = value.map((prop) => key(String(prop)));
    else out[name] = rename(value, key);
  }
  return out;
}

function optionalDefaults(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(optionalDefaults);
  if (node === null || typeof node !== "object") return node;
  const out = Object.fromEntries(
    Object.entries(node).map(([name, value]) => [
      name,
      optionalDefaults(value),
    ]),
  ) as Json;
  const properties = out.properties as Record<string, Json> | undefined;
  if (properties && Array.isArray(out.required)) {
    const required = out.required.filter(
      (prop) => !Object.hasOwn(properties[String(prop)] ?? {}, "default"),
    );
    if (required.length) out.required = required;
    else delete out.required;
  }
  return out;
}

/**
 * The JSON Schema a `schema` command prints, derived from the zod model that validates the file.
 * Output mode sees through the preprocess steps that normalise saved keys; a field with a default
 * stays optional. Pass `snakeKeys` for models whose files use Python's snake_case keys.
 */
export function cliJsonSchema(
  schema: z.ZodType,
  title: string,
  options: { snakeKeys?: boolean } = {},
): Json {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
    io: "output",
    unrepresentable: "any",
  }) as Json;
  const shaped = optionalDefaults(json);
  return {
    title,
    ...((options.snakeKeys ? rename(shaped, camelToSnake) : shaped) as Json),
  };
}
