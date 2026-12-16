import { expect, test } from "bun:test";

import { cosineSimilarity } from "../../../src/lib/common/vectors.js";

test("cosineSimilarity rejects mismatched dimensions", () => {
  expect(() => cosineSimilarity([1, 2], [1])).toThrow("equal dimensions");
});

test("cosineSimilarity is 0 for a zero vector and 1 for parallel vectors", () => {
  expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
  expect(cosineSimilarity([1, 2], [2, 4])).toBeCloseTo(1);
});
