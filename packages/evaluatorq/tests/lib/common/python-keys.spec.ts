import { expect, test } from "bun:test";

import { PYTHON_CONFIG_KEYS } from "../../../src/lib/common/python-config-keys.js";
import {
  camelToSnake,
  snakeToCamel,
  toPythonKeys,
} from "../../../src/lib/common/python-json.js";
import { PYTHON_SHAPES } from "../../../src/lib/common/python-shapes.js";

test("camelToSnake matches every digit-bearing Python field", () => {
  const generated = [
    ...Object.values(PYTHON_SHAPES).flatMap((fields) =>
      Object.values(fields).map(([python]) => python),
    ),
    ...Object.values(PYTHON_CONFIG_KEYS).flatMap(Object.keys),
  ].filter((key) => /\d/.test(key));
  expect(generated).toContain("cache_creation_1h_tokens");
  for (const python of [
    ...generated,
    "coords_2d",
    "input_cost_per_1k",
    "p50_ms",
    "p95_ms",
    "finder_export_snapshot_sha256",
  ])
    expect(camelToSnake(snakeToCamel(python))).toBe(python);
  expect(camelToSnake("cacheCreation1hTokens")).toBe(
    "cache_creation_1h_tokens",
  );
});

test("PythonModel rejects an unknown model name at compile time", () => {
  // @ts-expect-error misspelled model
  expect(toPythonKeys({}, "NoSuchModel")).toEqual({});
});
