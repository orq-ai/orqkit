/** A JSON-style object. Boxed strings are text, not records. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof String)
  );
}

/** A record built from a literal, `JSON.parse` or `Object.create(null)`. */
export function isPlainRecord(
  value: unknown,
): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Deep copy with object keys sorted, for order-independent JSON keys. */
export function sortKeys(value: unknown): unknown {
  if (value instanceof String) {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.map(sortKeys);
  }
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}
