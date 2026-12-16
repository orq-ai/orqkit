import { afterEach, describe, expect, test } from "bun:test";

import {
  DEFAULT_SIMULATION_MODEL,
  resolveSimulationModel,
} from "../../../../src/lib/integrations/simulation/defaults.js";

describe("resolveSimulationModel", () => {
  const original = process.env.EVALUATORQ_FAST_MODEL;
  afterEach(() => {
    if (original === undefined) delete process.env.EVALUATORQ_FAST_MODEL;
    else process.env.EVALUATORQ_FAST_MODEL = original;
  });

  test("defaults to the shared simulation model", () => {
    delete process.env.EVALUATORQ_FAST_MODEL;
    expect(resolveSimulationModel()).toBe(DEFAULT_SIMULATION_MODEL);
  });

  test("EVALUATORQ_FAST_MODEL overrides it", () => {
    process.env.EVALUATORQ_FAST_MODEL = "anthropic/claude-haiku-5-5";
    expect(resolveSimulationModel()).toBe("anthropic/claude-haiku-5-5");
  });
});
