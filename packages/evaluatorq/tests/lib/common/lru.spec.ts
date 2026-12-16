import { expect, test } from "bun:test";

import { LruCache } from "../../../src/lib/common/lru.js";

test("evicts the least recently used entry", () => {
  const cache = new LruCache<string, number>(2);
  cache.set("a", 1);
  cache.set("b", 2);
  expect(cache.get("a")).toBe(1);
  cache.set("c", 3);
  expect(cache.get("b")).toBeUndefined();
  expect(cache.get("a")).toBe(1);
  expect(cache.get("c")).toBe(3);
  cache.set("a", 4);
  cache.set("d", 5);
  expect(cache.get("c")).toBeUndefined();
  expect(cache.get("a")).toBe(4);
  expect(cache.size).toBe(2);
});
