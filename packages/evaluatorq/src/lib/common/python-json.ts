import { pythonJson } from "../formats/json.js";
import { PYTHON_SHAPES, type ShapeRef } from "./python-shapes.js";
import { isRecord } from "./records.js";

export type PythonModel = keyof typeof PYTHON_SHAPES;

const SHAPES: Readonly<
  Record<string, Readonly<Record<string, readonly [string, ShapeRef]>>>
> = PYTHON_SHAPES;

const BY_PYTHON = new Map<string, Map<string, [string, ShapeRef]>>();

function byPython(model: string): Map<string, [string, ShapeRef]> {
  let map = BY_PYTHON.get(model);
  if (!map) {
    map = new Map();
    for (const [camel, [python, ref]] of Object.entries(
      Object.hasOwn(SHAPES, model) ? SHAPES[model] : {},
    ))
      map.set(python, [camel, ref]);
    BY_PYTHON.set(model, map);
  }
  return map;
}

// Python splits a digit run off only when a unit follows it: cache_creation_1h_tokens
// and coords_2d, but p95_ms and finder_export_snapshot_sha256.
export const camelToSnake = (key: string): string =>
  key
    .replace(/([a-z])(\d+)(?=[a-z])/g, "$1_$2")
    .replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export const snakeToCamel = (key: string): string =>
  key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

function convert(value: unknown, ref: ShapeRef, write: boolean): unknown {
  if (ref === null) return value;
  if (Array.isArray(value)) return value.map((v) => convert(v, ref, write));
  if (!isRecord(value)) return value;
  if (typeof ref !== "string")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, convert(v, ref[1], write)]),
    );
  const fields = Object.hasOwn(SHAPES, ref) ? SHAPES[ref] : {};
  const reverse = byPython(ref);
  const out: [string, unknown][] = [];
  for (const [key, child] of Object.entries(value)) {
    const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
    const known = write
      ? (field ??
        (reverse.has(key) ? [key, reverse.get(key)?.[1] ?? null] : null))
      : (reverse.get(key) ?? (field ? [key, field[1]] : null));
    out.push(
      known
        ? [known[0], convert(child, known[1], write)]
        : [write ? camelToSnake(key) : snakeToCamel(key), child],
    );
  }
  return Object.fromEntries(out);
}

const plain = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(
      value,
      function (this: Record<string, unknown>, key, serialized) {
        const original = this[key];
        return original instanceof Set ? [...original] : serialized;
      },
    ) ?? "null",
  );

export function toPythonKeys(value: unknown, model: PythonModel): unknown {
  return convert(plain(value), model, true);
}

export function fromPythonKeys(value: unknown, model: PythonModel): unknown {
  return convert(value, model, false);
}

/** Python `json.dumps(value, indent=2)`, which escapes everything outside printable ASCII. */
export function pythonJsonDumps(value: unknown): string {
  return pythonJson(plain(value), { indent: 2, ensureAscii: true });
}
