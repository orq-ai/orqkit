import { describe, expect, it } from "bun:test";

import {
  coerceInt,
  parsePythonFloat,
  parsePythonInt,
} from "../../../../src/lib/common/reports/number-format.js";
import { pythonTitle } from "../../../../src/lib/common/sanitize.js";
import { zeroEvaluatedAttacks } from "../../../../src/lib/dashboard/redteam-report-tabs.js";

describe("Python number parsing", () => {
  it.each([
    ["inf", Number.POSITIVE_INFINITY],
    ["-Infinity", Number.NEGATIVE_INFINITY],
    ["1_0", 10],
    [" 2 ", 2],
    ["1e3", 1000],
    [".5", 0.5],
    ["5.", 5],
    ["0x10", null],
    ["1__0", null],
    ["_1", null],
    ["", null],
    ["1e", null],
  ])("float(%j)", (text, expected) => {
    expect(parsePythonFloat(text)).toBe(expected);
  });

  it("float('nan') is NaN", () => {
    expect(parsePythonFloat("nan")).toBeNaN();
  });

  it.each([
    ["5", 5],
    [" -7 ", -7],
    ["1_0", 10],
    ["5.0", null],
    ["0x10", null],
    ["", null],
  ])("int(%j)", (text, expected) => {
    expect(parsePythonInt(text)).toBe(expected);
  });

  it("coerceInt follows int() with a fallback", () => {
    expect(coerceInt("5")).toBe(5);
    expect(coerceInt(0.5)).toBe(0);
    expect(coerceInt(true)).toBe(1);
    expect(coerceInt("abc", 9)).toBe(9);
    expect(coerceInt(Number.POSITIVE_INFINITY, 3)).toBe(3);
    expect(coerceInt(null, 2)).toBe(2);
  });

  it("zeroEvaluatedAttacks reads counts with int() semantics", () => {
    expect(
      zeroEvaluatedAttacks({ evaluated_attacks: "5", total_attacks: 10 }),
    ).toBe(false);
    expect(
      zeroEvaluatedAttacks({ evaluated_attacks: 0.5, total_attacks: 10 }),
    ).toBe(true);
    expect(
      zeroEvaluatedAttacks({ evaluated_attacks: true, total_attacks: 10 }),
    ).toBe(false);
    expect(
      zeroEvaluatedAttacks({ evaluated_attacks: 0, total_attacks: "0" }),
    ).toBe(false);
    expect(zeroEvaluatedAttacks({ total_attacks: 3 })).toBe(false);
  });

  it("pythonTitle keeps accented words whole", () => {
    expect(pythonTitle("naïve score")).toBe("Naïve Score");
  });
});
