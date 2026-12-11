import { afterEach, beforeEach, expect, mock, test } from "bun:test";

import { Effect } from "effect";

import { evaluatorq, evaluatorqEffect } from "../../src/lib/evaluatorq.js";
import {
  generateAndSimulate,
  simulate,
} from "../../src/lib/integrations/simulation/simulation/index.js";

const names = ["ORQ_API_KEY", "ORQ_BASE_URL", "ROUTER_BASE_URL"];
let saved: Map<string, string | undefined>;
beforeEach(() => {
  saved = new Map(names.map((name) => [name, process.env[name]]));
  process.env.ORQ_API_KEY = "fixture-only";
  delete process.env.ORQ_BASE_URL;
  process.env.ROUTER_BASE_URL = "https://proxy.example/custom";
});
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
test("core evaluatorq ignores a proxy ROUTER_BASE_URL", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = mock(async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  let calls = 0;
  try {
    await evaluatorq("proxy", {
      data: [{ inputs: {} }],
      jobs: [
        async () => {
          calls++;
          return { name: "fixture", output: "done" };
        },
      ],
      print: false,
      manageTracing: false,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  expect(calls).toBe(1);
  expect(urls).toEqual([
    "https://my.orq.ai/v2/spreadsheets/evaluations/receive",
  ]);
});

test("an invalid ORQ_BASE_URL fails evaluation before any job", async () => {
  process.env.ORQ_BASE_URL = "not a url";
  let calls = 0;
  const jobs = [
    async () => {
      calls++;
      return { name: "fixture", output: "done" };
    },
  ];
  await expect(
    evaluatorq("preflight", {
      data: [{ inputs: {} }],
      jobs,
      print: false,
      manageTracing: false,
    }),
  ).rejects.toThrow("ORQ_BASE_URL is not a valid URL");
  await expect(
    Effect.runPromise(
      evaluatorqEffect("preflight-effect", {
        data: [{ inputs: {} }],
        jobs,
        print: false,
      }),
    ),
  ).rejects.toThrow("ORQ_BASE_URL is not a valid URL");
  expect(calls).toBe(0);
});

test("simulation stops before generation when only ROUTER_BASE_URL is set", async () => {
  let calls = 0;
  const targetCallback = async () => {
    calls++;
    return "done";
  };
  await expect(
    simulate({ evaluationName: "preflight", datapoints: [], targetCallback }),
  ).rejects.toThrow("ROUTER_BASE_URL is no longer read");
  await expect(
    generateAndSimulate({
      evaluationName: "preflight",
      agentDescription: "Fixture",
      targetCallback,
    }),
  ).rejects.toThrow("ROUTER_BASE_URL is no longer read");
  expect(calls).toBe(0);
});
