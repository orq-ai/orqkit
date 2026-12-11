import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  DEFAULT_SIMULATION_MODEL,
  resolveSimulationModel,
} from "../../../../src/lib/integrations/simulation/defaults.js";
import { resolveRouterBaseUrl } from "../../../../src/lib/orq-host.js";

describe("resolveRouterBaseUrl", () => {
  const original = {
    orq: process.env.ORQ_BASE_URL,
    router: process.env.ROUTER_BASE_URL,
  };

  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  };

  beforeEach(() => {
    delete process.env.ORQ_BASE_URL;
    delete process.env.ROUTER_BASE_URL;
  });

  afterEach(() => {
    restore("ORQ_BASE_URL", original.orq);
    restore("ROUTER_BASE_URL", original.router);
  });

  test("defaults to the production router", () => {
    expect(resolveRouterBaseUrl()).toBe("https://my.orq.ai/v3/router");
  });

  test("appends the router path to ORQ_BASE_URL", () => {
    process.env.ORQ_BASE_URL = "https://staging.orq.ai/";
    expect(resolveRouterBaseUrl()).toBe("https://staging.orq.ai/v3/router");
  });

  test("does not double the path when ORQ_BASE_URL already has it", () => {
    process.env.ORQ_BASE_URL = "https://staging.orq.ai/v3/router/";
    expect(resolveRouterBaseUrl()).toBe("https://staging.orq.ai/v3/router");
  });

  test("ORQ_BASE_URL wins over ROUTER_BASE_URL", () => {
    process.env.ORQ_BASE_URL = "https://a.example";
    process.env.ROUTER_BASE_URL = "https://b.example/v3/router";
    expect(resolveRouterBaseUrl()).toBe("https://a.example/v3/router");
  });

  test("a ROUTER_BASE_URL set on its own raises instead of being used", () => {
    process.env.ROUTER_BASE_URL = "https://b.example/v3/router";
    expect(() => resolveRouterBaseUrl()).toThrow(
      "ROUTER_BASE_URL is no longer read",
    );
  });
});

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
