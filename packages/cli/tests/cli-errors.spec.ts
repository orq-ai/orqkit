import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import { reportUnexpectedError } from "../src/lib/cli-errors.js";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.EQ_DEBUG;
});
afterEach(() => {
  if (saved === undefined) delete process.env.EQ_DEBUG;
  else process.env.EQ_DEBUG = saved;
});

test("an unexpected error prints one line and how to see the stack trace", () => {
  delete process.env.EQ_DEBUG;
  const error = spyOn(console, "error").mockImplementation(() => {});
  const exit = spyOn(process, "exit").mockImplementation((() => {
    throw new Error("exited");
  }) as typeof process.exit);
  try {
    expect(() => reportUnexpectedError(new Error("boom"))).toThrow("exited");
    expect(exit).toHaveBeenCalledWith(1);
    const lines = error.mock.calls.map((call) => String(call[0]));
    expect(lines[0]).toBe("Error: boom");
    expect(lines[1]).toContain("EQ_DEBUG=1");
  } finally {
    error.mockRestore();
    exit.mockRestore();
  }
});

test("EQ_DEBUG rethrows the original error", () => {
  process.env.EQ_DEBUG = "1";
  const original = new Error("boom");
  let thrown: unknown;
  try {
    reportUnexpectedError(original);
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBe(original);
});
