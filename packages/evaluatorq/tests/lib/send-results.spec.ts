import { afterEach, describe, expect, mock, test } from "bun:test";

import { Effect } from "effect";

import { evaluatorqEffect } from "../../src/lib/evaluatorq.js";
import {
  sendResultsToOrq,
  sendResultsToOrqEffect,
} from "../../src/lib/send-results.js";
import type {
  EvaluationResultCellValue,
  EvaluatorqResult,
  Output,
} from "../../src/lib/types.js";

describe("sendResultsToOrqEffect serialization", () => {
  const apiKey = "test-key";
  const evalName = "test-eval";
  const startTime = new Date("2025-01-01T00:00:00Z");
  const endTime = new Date("2025-01-01T00:01:00Z");

  function buildResults(
    scoreValue:
      | number
      | boolean
      | string
      | Record<string, unknown>
      | { type: string; value: Record<string, EvaluationResultCellValue> },
    error?: Error,
    output: Output = "result",
  ): EvaluatorqResult {
    return [
      {
        dataPoint: { inputs: { text: "hello" } },
        jobResults: [
          {
            jobName: "job1",
            output,
            evaluatorScores: [
              {
                evaluatorName: "eval1",
                score: { value: scoreValue, explanation: "test" },
                error,
              },
            ],
          },
        ],
      },
    ];
  }

  async function capturePayload(
    results: EvaluatorqResult,
  ): Promise<Record<string, unknown>> {
    const originalFetch = globalThis.fetch;
    let payload: Record<string, unknown> = {};
    globalThis.fetch = mock(
      async (_url: string | URL | Request, init?: RequestInit) => {
        payload = JSON.parse(init?.body as string);
        return Response.json({
          sheet_id: "s1",
          manifest_id: "m1",
          experiment_name: "test",
          rows_created: 1,
        });
      },
    ) as unknown as typeof fetch;
    try {
      await Effect.runPromise(
        sendResultsToOrqEffect(
          apiKey,
          evalName,
          undefined,
          undefined,
          results,
          startTime,
          endTime,
          undefined,
        ),
      );
      return payload;
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  // Extract the first evaluator score entry from a captured payload
  function extractFirstEvalScore(
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const results = payload.results as Array<Record<string, unknown>>;
    const jobResults = results[0].jobResults as Array<Record<string, unknown>>;
    const evalScores = jobResults[0].evaluatorScores as Array<
      Record<string, unknown>
    >;
    return evalScores[0];
  }

  test("serializes number score value as-is", async () => {
    const payload = await capturePayload(buildResults(0.85));
    const score = extractFirstEvalScore(payload).score as Record<
      string,
      unknown
    >;
    expect(score.value).toBe(0.85);
  });

  test("serializes boolean score value as-is", async () => {
    const payload = await capturePayload(buildResults(true));
    const score = extractFirstEvalScore(payload).score as Record<
      string,
      unknown
    >;
    expect(score.value).toBe(true);
  });

  test("serializes string score value as-is", async () => {
    const payload = await capturePayload(buildResults("good"));
    const score = extractFirstEvalScore(payload).score as Record<
      string,
      unknown
    >;
    expect(score.value).toBe("good");
  });

  test("serializes EvaluationResultCell value correctly", async () => {
    const cell = {
      type: "bert_score",
      value: { precision: 0.9, recall: 0.8, f1: 0.85 },
    };
    const payload = await capturePayload(buildResults(cell));
    const score = extractFirstEvalScore(payload).score as Record<
      string,
      unknown
    >;
    expect(score.value).toEqual(cell);
  });

  test("serializes arbitrary object score values as JSON strings", async () => {
    const payload = await capturePayload(
      buildResults({ reason: "too long", tokens: 120 }),
    );
    const score = extractFirstEvalScore(payload).score as Record<
      string,
      unknown
    >;
    expect(score.value).toBe('{"reason":"too long","tokens":120}');
  });

  test("serializes object job outputs as JSON strings", async () => {
    const payload = await capturePayload(
      buildResults(0.9, undefined, { answer: "hello", confidence: 0.9 }),
    );
    const results = payload.results as Array<Record<string, unknown>>;
    const jobResults = results[0].jobResults as Array<Record<string, unknown>>;
    expect(jobResults[0].output).toBe('{"answer":"hello","confidence":0.9}');
  });

  test("preserves ResponseResource output as-is", async () => {
    const responseResource = {
      object: "response" as const,
      id: "resp_123",
      model: "gpt-4",
    };
    const payload = await capturePayload(
      buildResults(0.9, undefined, responseResource as unknown as Output),
    );
    const results = payload.results as Array<Record<string, unknown>>;
    const jobResults = results[0].jobResults as Array<Record<string, unknown>>;
    expect(jobResults[0].output).toEqual(responseResource);
  });

  test("serializes Error objects to strings", async () => {
    const payload = await capturePayload(
      buildResults(0.5, new Error("eval failed")),
    );
    const evalScore = extractFirstEvalScore(payload);
    expect(evalScore.error).toBe("Error: eval failed");
  });
});

describe("evaluatorqEffect sendResults", () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.ORQ_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) {
      delete process.env.ORQ_API_KEY;
    } else {
      process.env.ORQ_API_KEY = originalKey;
    }
  });

  test("false skips the upload", async () => {
    process.env.ORQ_API_KEY = "test-key";
    const fetchSpy = mock(async () =>
      Response.json({
        sheet_id: "s",
        manifest_id: "m",
        experiment_name: "test",
        rows_created: 1,
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    await Effect.runPromise(
      evaluatorqEffect("no-upload", {
        data: [{ inputs: {} }],
        jobs: [async () => ({ name: "job", output: "ok" })],
        print: false,
        sendResults: false,
      }),
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("uploads by default", async () => {
    process.env.ORQ_API_KEY = "test-key";
    const fetchSpy = mock(async () =>
      Response.json({
        sheet_id: "s",
        manifest_id: "m",
        experiment_name: "test",
        rows_created: 1,
      }),
    );
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    await Effect.runPromise(
      evaluatorqEffect("upload", {
        data: [{ inputs: {} }],
        jobs: [async () => ({ name: "job", output: "ok" })],
        print: false,
      }),
    );

    expect(fetchSpy).toHaveBeenCalled();
  });

  test("uploads to the same production host as the SDK clients", async () => {
    process.env.ORQ_API_KEY = "test-key";
    const originalBase = process.env.ORQ_BASE_URL;
    const originalRouter = process.env.ROUTER_BASE_URL;
    delete process.env.ORQ_BASE_URL;
    process.env.ROUTER_BASE_URL = "https://myproxy.example.com/openai";
    const urls: string[] = [];
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    try {
      await Effect.runPromise(
        evaluatorqEffect("proxy-router", {
          data: [{ inputs: {} }],
          jobs: [async () => ({ name: "job", output: "ok" })],
          print: false,
        }),
      );
    } finally {
      if (originalBase !== undefined) process.env.ORQ_BASE_URL = originalBase;
      if (originalRouter === undefined) {
        delete process.env.ROUTER_BASE_URL;
      } else {
        process.env.ROUTER_BASE_URL = originalRouter;
      }
    }

    expect(urls).toEqual([
      "https://my.orq.ai/v2/spreadsheets/evaluations/receive",
    ]);
  });
});

describe("sendResultsToOrq transport read timeout", () => {
  test("a transport headers timeout is not retried", async () => {
    const fetchSpy = mock(async () => {
      throw new TypeError("fetch failed", {
        cause: { code: "UND_ERR_HEADERS_TIMEOUT" },
      });
    });

    await expect(
      sendResultsToOrq({
        apiKey: "test-key",
        evaluationName: "timeout",
        results: [],
        startTime: new Date("2025-01-01T00:00:00Z"),
        endTime: new Date("2025-01-01T00:01:00Z"),
        baseUrl: "https://my.orq.ai",
        fetch: fetchSpy as unknown as typeof fetch,
        raiseOnError: true,
      }),
    ).rejects.toThrow(/timed out/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
