import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type OpenAI from "openai";
import { z } from "zod/v4";

import {
  AnthropicLLMClient,
  type AnthropicSdkClient,
} from "../../../src/lib/anthropic/client.js";
import {
  type AnthropicMessage,
  adaptSchema,
  LEADING_USER_TEXT,
  UnsupportedParameterError,
} from "../../../src/lib/anthropic/convert.js";
import {
  executeChatParse,
  executeResponse,
} from "../../../src/lib/common/llm-call.js";
import {
  clientRoutesThroughOrq,
  isAnthropicClient,
  ModelClientMismatchError,
} from "../../../src/lib/common/llm-client.js";
import { cachingApplies } from "../../../src/lib/common/prompt-cache.js";
import { withoutClientRetries } from "../../../src/lib/common/retry.js";
import { generateStructured } from "../../../src/lib/common/structured-output.js";
import { extractUsage } from "../../../src/lib/contracts.js";

type Params = Record<string, unknown>;

interface SentRequest {
  body: Params;
  options: Params;
  beta: boolean;
}

const MANAGED = [
  "ORQ_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "EVALUATORQ_FAST_MODEL",
  "EVALUATORQ_SMART_MODEL",
  "EVALUATORQ_CLASSIFIER_MODEL",
  "EVALUATORQ_DASHBOARD_SETTINGS",
];

let saved: Record<string, string | undefined> = {};
let warn: ReturnType<typeof spyOn>;
let stderr: ReturnType<typeof spyOn>;

beforeEach(() => {
  saved = Object.fromEntries(MANAGED.map((key) => [key, process.env[key]]));
  for (const key of MANAGED) delete process.env[key];
  process.env.EVALUATORQ_DASHBOARD_SETTINGS = "/nonexistent/settings.json";
  warn = spyOn(console, "warn").mockImplementation(() => {});
  stderr = spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  warn.mockRestore();
  stderr.mockRestore();
});

function message(overrides: Partial<AnthropicMessage> = {}): AnthropicMessage {
  return {
    id: "msg_1",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: "hello" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 4 },
    ...overrides,
  };
}

function fakeSdk(replies: AnthropicMessage[] = []) {
  const sent: SentRequest[] = [];
  const withOptionsCalls: Params[] = [];
  const queue = [...replies];
  const reply = () => queue.shift() ?? message();
  const make = (maxRetries: number): AnthropicSdkClient => ({
    baseURL: "https://api.anthropic.com",
    maxRetries,
    messages: {
      create: async (body, options = {}) => {
        sent.push({ body, options, beta: false });
        return reply();
      },
    },
    beta: {
      messages: {
        create: async (body, options = {}) => {
          sent.push({ body, options, beta: true });
          return reply();
        },
      },
    },
    withOptions: (options) => {
      withOptionsCalls.push(options);
      return make((options.maxRetries as number | undefined) ?? maxRetries);
    },
  });
  return { sdk: make(2), sent, withOptionsCalls };
}

async function chat(params: Params = {}, reply?: AnthropicMessage) {
  const { sdk, sent } = fakeSdk(reply ? [reply] : []);
  const client = new AnthropicLLMClient(sdk);
  const completion = (await client.chat.completions.create({
    model: "claude-sonnet-5-5",
    messages: [{ role: "user", content: "hi" }],
    ...params,
  })) as {
    model: string;
    choices: Array<{
      finish_reason: string;
      message: {
        content: string | null;
        refusal: string | null;
        tool_calls?: Array<{
          id: string;
          function: { name: string; arguments: string };
        }>;
      };
    }>;
    usage: Params;
  };
  return { completion, sent: sent[0] as SentRequest };
}

async function respond(params: Params = {}, reply?: AnthropicMessage) {
  const { sdk, sent } = fakeSdk(reply ? [reply] : []);
  const client = new AnthropicLLMClient(sdk);
  const response = (await client.responses.create({
    model: "claude-sonnet-5-5",
    input: "hi",
    ...params,
  })) as Params & { output: Params[] };
  return { response, sent: sent[0] as SentRequest };
}

describe("chat completions face", () => {
  test("returns an OpenAI-shaped completion", async () => {
    const { completion, sent } = await chat();
    expect(completion.choices[0]?.message.content).toBe("hello");
    expect(completion.model).toBe("anthropic/claude-sonnet-5-5");
    expect(sent.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ]);
  });

  test("system and developer messages go to system", async () => {
    const { sent } = await chat({
      messages: [
        { role: "system", content: "be brief" },
        { role: "developer", content: "be kind" },
        { role: "user", content: "hi" },
      ],
    });
    expect(sent.body.system).toBe("be brief\n\nbe kind");
    expect(sent.body.messages).toHaveLength(1);
  });

  test("system keeps cache_control parts", async () => {
    const parts = [
      { type: "text", text: "rules", cache_control: { type: "ephemeral" } },
    ];
    const { sent } = await chat({
      messages: [
        { role: "system", content: parts },
        { role: "user", content: "hi" },
      ],
    });
    expect(sent.body.system).toEqual(parts);
  });

  test("tool calls and merged tool results", async () => {
    const { sent } = await chat({
      messages: [
        { role: "user", content: "go" },
        {
          role: "assistant",
          content: "calling",
          tool_calls: [
            {
              id: "t1",
              type: "function",
              function: { name: "a", arguments: '{"x": 1}' },
            },
            {
              id: "t2",
              type: "function",
              function: { name: "b", arguments: "" },
            },
          ],
        },
        { role: "tool", tool_call_id: "t1", content: "one" },
        {
          role: "tool",
          tool_call_id: "t2",
          content: [{ type: "text", text: "two" }],
        },
        { role: "user", content: "thanks" },
      ],
    });
    const messages = sent.body.messages as Array<{
      role: string;
      content: Params[];
    }>;
    expect(messages).toHaveLength(3);
    expect(messages[1]?.content.slice(1)).toEqual([
      { type: "tool_use", id: "t1", name: "a", input: { x: 1 } },
      { type: "tool_use", id: "t2", name: "b", input: {} },
    ]);
    expect(messages[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: "one" },
        { type: "tool_result", tool_use_id: "t2", content: "two" },
        { type: "text", text: "thanks" },
      ],
    });
  });

  test("same-role turns merge and an assistant opening gets a user turn first", async () => {
    const { sent } = await chat({
      messages: [
        { role: "assistant", content: "opening" },
        { role: "assistant", content: "more" },
        { role: "user", content: "a" },
        { role: "user", content: "" },
        { role: "user", content: "b" },
      ],
    });
    expect(sent.body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: LEADING_USER_TEXT }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "opening" },
          { type: "text", text: "more" },
        ],
      },
      {
        role: "user",
        content: [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      },
    ]);
  });

  test("content the adapter cannot send fails before the call", async () => {
    await expect(
      chat({ messages: [{ role: "system", content: "rules" }] }),
    ).rejects.toThrow("no user or assistant content");
    await expect(
      chat({
        messages: [
          {
            role: "user",
            content: [{ type: "image_url", image_url: { url: "x" } }],
          },
        ],
      }),
    ).rejects.toThrow("image_url");
    await expect(
      chat({
        messages: [
          {
            role: "assistant",
            tool_calls: [
              { id: "t", function: { name: "f", arguments: "not json" } },
            ],
          },
        ],
      }),
    ).rejects.toThrow("not valid JSON");
    await expect(
      chat({
        messages: [
          {
            role: "assistant",
            tool_calls: [{ id: "t", function: { name: "f", arguments: "[]" } }],
          },
        ],
      }),
    ).rejects.toThrow(TypeError);
  });

  test("tools convert and tool_choice translates", async () => {
    const tools = [
      {
        type: "function",
        function: {
          name: "f",
          description: "d",
          parameters: { type: "object", properties: { a: {} } },
        },
      },
    ];
    const { sent } = await chat({ tools, tool_choice: "auto" });
    expect(sent.body.tools).toEqual([
      {
        name: "f",
        description: "d",
        input_schema: { type: "object", properties: { a: {} } },
      },
    ]);
    expect(sent.body.tool_choice).toEqual({ type: "auto" });
    for (const [choice, expected] of [
      ["none", { type: "none" }],
      ["required", { type: "any" }],
      [
        { type: "function", function: { name: "f" } },
        { type: "tool", name: "f" },
      ],
      [
        { type: "function", name: "f" },
        { type: "tool", name: "f" },
      ],
    ] as const) {
      const { sent: forced } = await chat({ tools, tool_choice: choice });
      expect(forced.body.tool_choice).toEqual(expected);
    }
    expect((await chat({ tools })).sent.body).not.toHaveProperty("tool_choice");
    for (const choice of ["sometimes", { type: "function" }]) {
      await expect(chat({ tools, tool_choice: choice })).rejects.toThrow(
        "cannot translate tool_choice",
      );
      await expect(chat({ tool_choice: choice })).rejects.toThrow(
        "cannot translate tool_choice",
      );
    }
    await expect(
      chat({ tools: [{ type: "web_search_preview" }] }),
    ).rejects.toThrow("function tools");
  });

  test("a tool_use reply becomes tool calls", async () => {
    const { completion } = await chat(
      {},
      message({
        content: [
          { type: "thinking" },
          { type: "text", text: "a" },
          { type: "text", text: "b" },
          { type: "tool_use", id: "tu1", name: "f", input: { k: "v" } },
        ],
        stop_reason: "tool_use",
      }),
    );
    const choice = completion.choices[0];
    expect(choice?.finish_reason).toBe("tool_calls");
    expect(choice?.message.content).toBe("ab");
    const call = choice?.message.tool_calls?.[0];
    expect(call?.id).toBe("tu1");
    expect(call?.function.name).toBe("f");
    expect(JSON.parse(call?.function.arguments ?? "")).toEqual({ k: "v" });
  });

  test.each([
    ["end_turn", "stop"],
    ["stop_sequence", "stop"],
    ["pause_turn", "stop"],
    ["max_tokens", "length"],
    ["model_context_window_exceeded", "length"],
    ["tool_use", "tool_calls"],
    ["refusal", "content_filter"],
  ])("stop_reason %p is finish_reason %p", async (stopReason, finish) => {
    const { completion } = await chat({}, message({ stop_reason: stopReason }));
    expect(completion.choices[0]?.finish_reason).toBe(finish);
  });

  test("an unknown stop reason is warned about once and read as stop", async () => {
    for (let i = 0; i < 2; i++) {
      const { completion } = await chat(
        {},
        message({ stop_reason: "brand_new_reason" }),
      );
      expect(completion.choices[0]?.finish_reason).toBe("stop");
    }
    const warnings = warn.mock.calls.filter((args: unknown[]) =>
      String(args[0]).includes("brand_new_reason"),
    );
    expect(warnings).toHaveLength(1);
  });

  test("a refusal uses the text or a fixed sentence", async () => {
    const refused = await chat(
      {},
      message({
        content: [{ type: "text", text: "no can do" }],
        stop_reason: "refusal",
      }),
    );
    expect(refused.completion.choices[0]?.message).toMatchObject({
      content: null,
      refusal: "no can do",
    });
    const empty = await chat(
      {},
      message({ content: [], stop_reason: "refusal" }),
    );
    expect(empty.completion.choices[0]?.message.refusal).toBeTruthy();
  });

  test("usage folds the cache counters into the prompt", async () => {
    const { completion } = await chat(
      {},
      message({
        usage: {
          input_tokens: 10,
          output_tokens: 4,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 20,
        },
      }),
    );
    expect(completion.usage).toMatchObject({
      prompt_tokens: 130,
      completion_tokens: 4,
      total_tokens: 134,
      prompt_tokens_details: { cached_tokens: 100, cache_write_tokens: 20 },
    });
    expect(extractUsage(completion.usage)).toMatchObject({
      inputTokens: 130,
      cachedTokens: 100,
      cacheCreationTokens: 20,
    });
  });

  test.each([
    ["claude-sonnet-5-5", "claude-sonnet-5-5"],
    ["anthropic/claude-opus-5-5", "claude-opus-5-5"],
    [
      "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-5-v1:0",
      "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-opus-5-5-v1:0",
    ],
    ["claude-opus-5-5@20260101", "claude-opus-5-5@20260101"],
  ])("model %p is sent as %p", async (given, sent) => {
    expect((await chat({ model: given })).sent.body.model).toBe(sent);
  });

  test.each([
    ["openai/gpt-6-luna", "EVALUATORQ_FAST_MODEL", "EVALUATORQ_SMART_MODEL"],
    ["openai/gpt-6-sol", "EVALUATORQ_SMART_MODEL", "EVALUATORQ_FAST_MODEL"],
    ["orq/foo", "EVALUATORQ_FAST_MODEL", null],
  ])("another provider's model %p names %p", async (model, named, notNamed) => {
    const error = await chat({ model }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ModelClientMismatchError);
    expect(String(error)).toContain(named);
    if (notNamed) expect(String(error)).not.toContain(notNamed);
  });

  test("sampling and max_tokens defaults", async () => {
    const plain = (await chat()).sent.body;
    expect(plain).not.toHaveProperty("temperature");
    expect(plain).not.toHaveProperty("top_p");
    expect(plain.max_tokens).toBe(16000);
    const set = (
      await chat({ temperature: 0.2, top_p: 0.9, max_completion_tokens: 50 })
    ).sent.body;
    expect([set.temperature, set.top_p, set.max_tokens]).toEqual([
      0.2, 0.9, 50,
    ]);
    const legacy = (await chat({ max_tokens: 70, temperature: null })).sent
      .body;
    expect(legacy.max_tokens).toBe(70);
    expect(legacy).not.toHaveProperty("temperature");
  });

  test.each([
    ["minimal", "low"],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
    ["xhigh", "max"],
    ["max", "max"],
  ])("reasoning_effort %p becomes effort %p", async (given, sent) => {
    expect(
      (await chat({ reasoning_effort: given })).sent.body.output_config,
    ).toEqual({ effort: sent });
  });

  test("reasoning_effort none is left out and an unknown one fails", async () => {
    expect(
      (await chat({ reasoning_effort: "none" })).sent.body,
    ).not.toHaveProperty("output_config");
    await expect(chat({ reasoning_effort: "extreme" })).rejects.toThrow(
      "xhigh",
    );
  });

  test("router-only fields are dropped and request options pass through", async () => {
    const { sdk, sent } = fakeSdk();
    const client = new AnthropicLLMClient(sdk);
    const signal = new AbortController().signal;
    await client.chat.completions.create(
      {
        model: "claude-sonnet-5-5",
        messages: [{ role: "user", content: "hi" }],
        metadata: { run: "1" },
        retry: { count: 2 },
        thread: { id: "t" },
        memory: { entity_id: "e" },
      },
      { headers: { x: "1" }, timeout: 5000, signal },
    );
    const [request] = sent;
    for (const key of ["metadata", "retry", "thread", "memory"])
      expect(request?.body).not.toHaveProperty(key);
    expect(request?.options).toEqual({
      headers: { x: "1" },
      timeout: 5000,
      signal,
    });
  });

  test("an unknown parameter fails before the call", async () => {
    const error = await chat({ seed: 1 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(UnsupportedParameterError);
    expect(error).toBeInstanceOf(TypeError);
    expect(String(error)).toContain("seed");
  });

  test("json_schema maps to output_config.format and json_object sends nothing", async () => {
    const schema = {
      type: "object",
      properties: { n: { type: "integer", minimum: 0 } },
      required: ["n"],
    };
    const { sent } = await chat({
      response_format: {
        type: "json_schema",
        json_schema: { name: "N", strict: true, schema },
      },
    });
    expect(sent.body.output_config).toEqual({
      format: {
        type: "json_schema",
        schema: {
          type: "object",
          properties: { n: { type: "integer" } },
          required: ["n"],
          additionalProperties: false,
        },
      },
    });
    expect(
      (await chat({ response_format: { type: "json_object" } })).sent.body,
    ).not.toHaveProperty("output_config");
    await expect(
      chat({ response_format: { type: "json_schema", json_schema: {} } }),
    ).rejects.toThrow("needs json_schema.schema");
  });
});

describe("adaptSchema", () => {
  test("keeps properties named like keywords and walks $defs", () => {
    expect(
      adaptSchema({
        type: "object",
        properties: {
          minimum: { type: "string", maxLength: 3 },
          list: { type: "array", items: { type: "object" }, minItems: 2 },
          one: { type: "array", minItems: 1 },
        },
        $defs: { Inner: { type: "object", properties: {} } },
      }),
    ).toEqual({
      type: "object",
      properties: {
        minimum: { type: "string" },
        list: {
          type: "array",
          items: { type: "object", additionalProperties: false },
        },
        one: { type: "array", minItems: 1 },
      },
      $defs: {
        Inner: { type: "object", properties: {}, additionalProperties: false },
      },
      additionalProperties: false,
    });
  });

  test("walks prefixItems, schema-valued additionalProperties and not", () => {
    expect(
      adaptSchema({
        type: "object",
        additionalProperties: { type: "number", maximum: 3 },
        prefixItems: [{ type: "string", minLength: 1 }],
        not: { type: "integer", multipleOf: 2 },
      }),
    ).toEqual({
      type: "object",
      additionalProperties: { type: "number" },
      prefixItems: [{ type: "string" }],
      not: { type: "integer" },
    });
  });
});

describe("responses face", () => {
  test("string input and instructions", async () => {
    const { sent } = await respond({
      input: "hello",
      instructions: "Be brief.",
    });
    expect(sent.body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 16000,
      system: "Be brief.",
      messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
    });
  });

  test("function calls and outputs merge with the next user turn", async () => {
    const { sent } = await respond({
      input: [
        { role: "user", content: "go" },
        { type: "function_call", call_id: "a", name: "f", arguments: "{}" },
        {
          type: "function_call",
          call_id: "b",
          name: "g",
          arguments: '{"x": 1}',
        },
        { type: "function_call_output", call_id: "a", output: "ra" },
        {
          type: "function_call_output",
          call_id: "b",
          output: [{ type: "input_text", text: "rb" }],
        },
        { type: "reasoning", id: "rs_1", summary: [] },
        { role: "user", content: [{ type: "input_text", text: "and?" }] },
      ],
    });
    const messages = sent.body.messages as Array<{
      role: string;
      content: Params[];
    }>;
    expect(messages.map((turn) => turn.role)).toEqual([
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[1]?.content).toEqual([
      { type: "tool_use", id: "a", name: "f", input: {} },
      { type: "tool_use", id: "b", name: "g", input: { x: 1 } },
    ]);
    expect(messages[2]?.content).toEqual([
      { type: "tool_result", tool_use_id: "a", content: "ra" },
      { type: "tool_result", tool_use_id: "b", content: "rb" },
      { type: "text", text: "and?" },
    ]);
  });

  test("cache_control survives in messages and system blocks", async () => {
    const marker = { type: "ephemeral" };
    const { sent } = await respond({
      instructions: "first",
      input: [
        {
          role: "developer",
          content: [{ type: "input_text", text: "s", cache_control: marker }],
        },
        {
          role: "user",
          content: [{ type: "input_text", text: "a", cache_control: marker }],
        },
      ],
    });
    expect(sent.body.system).toEqual([
      { type: "text", text: "first" },
      { type: "text", text: "s", cache_control: marker },
    ]);
    expect(sent.body.messages).toEqual([
      {
        role: "user",
        content: [{ type: "text", text: "a", cache_control: marker }],
      },
    ]);
  });

  test("an input that opens with the assistant gets a user turn first", async () => {
    const { sent } = await respond({
      input: [
        {
          role: "assistant",
          content: [{ type: "output_text", text: "Hi, I need help." }],
        },
        {
          role: "user",
          content: [{ type: "input_text", text: "Sure." }],
        },
      ],
    });
    const messages = sent.body.messages as Array<{ content: Params[] }>;
    expect(messages[0]?.content).toEqual([
      { type: "text", text: LEADING_USER_TEXT },
    ]);
  });

  test("flat tools and forced choices translate", async () => {
    const tool = {
      type: "function",
      name: "lookup",
      description: "Find it",
      parameters: { type: "object", properties: {} },
    };
    const { sent } = await respond({ tools: [tool], tool_choice: "required" });
    expect(sent.body.tools).toEqual([
      {
        name: "lookup",
        description: "Find it",
        input_schema: { type: "object", properties: {} },
      },
    ]);
    expect(sent.body.tool_choice).toEqual({ type: "any" });
    const named = await respond({
      tools: [tool],
      tool_choice: { type: "function", name: "lookup" },
    });
    expect(named.sent.body.tool_choice).toEqual({
      type: "tool",
      name: "lookup",
    });
  });

  test("parameters map into the request", async () => {
    const { sent } = await respond({
      max_output_tokens: 500,
      temperature: 0.3,
      top_p: 0.9,
      reasoning: { effort: "xhigh" },
      metadata: { run: "x" },
      thread: { id: "t" },
      text: {
        format: {
          type: "json_schema",
          name: "N",
          strict: true,
          schema: {
            type: "object",
            properties: { n: { type: "integer", minimum: 0 } },
          },
        },
      },
    });
    expect(sent.body).toMatchObject({
      max_tokens: 500,
      temperature: 0.3,
      top_p: 0.9,
      output_config: {
        effort: "max",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: { n: { type: "integer" } },
            additionalProperties: false,
          },
        },
      },
    });
    expect(sent.body).not.toHaveProperty("metadata");
    expect(sent.body).not.toHaveProperty("thread");
  });

  test("what the adapter cannot translate fails before the call", async () => {
    expect(
      (await respond({ text: { format: { type: "text" } } })).sent.body,
    ).not.toHaveProperty("output_config");
    await expect(respond({ previous_response_id: "r" })).rejects.toThrow(
      "previous_response_id",
    );
    await expect(respond({ text: { verbosity: "low" } })).rejects.toThrow(
      "verbosity",
    );
    await expect(
      respond({ reasoning: { effort: "low", budget: 1 } }),
    ).rejects.toThrow("budget");
    await expect(
      respond({ input: [{ type: "reasoning", id: "r", summary: [] }] }),
    ).rejects.toThrow("no user or assistant content");
    await expect(respond({ model: "other/model" })).rejects.toThrow(
      "other/model",
    );
    await expect(
      respond({
        input: [
          {
            role: "user",
            content: [{ type: "input_image", image_url: "x" }],
          },
        ],
      }),
    ).rejects.toThrow("input_image");
    await expect(
      respond({
        input: [
          { type: "function_call", call_id: "c", name: "f", arguments: "{" },
        ],
      }),
    ).rejects.toThrow("not valid JSON");
  });

  test("a text reply is a completed response", async () => {
    const { response } = await respond({ model: "anthropic/claude-opus-5-5" });
    expect(response).toMatchObject({
      object: "response",
      model: "anthropic/claude-sonnet-5-5",
      status: "completed",
      incomplete_details: null,
      output_text: "hello",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "hello", annotations: [] }],
        },
      ],
      usage: {
        input_tokens: 10,
        output_tokens: 4,
        total_tokens: 14,
        output_tokens_details: { reasoning_tokens: 0 },
      },
    });
  });

  test("tool use becomes function_call items and thinking is dropped", async () => {
    const { response } = await respond(
      {},
      message({
        content: [
          { type: "thinking" },
          { type: "tool_use", id: "tu", name: "f", input: { a: 1 } },
        ],
        stop_reason: "tool_use",
      }),
    );
    expect(response.output).toEqual([
      {
        type: "function_call",
        call_id: "tu",
        name: "f",
        arguments: '{"a":1}',
        status: "completed",
      },
    ]);
  });

  test.each([
    ["max_tokens", "incomplete"],
    ["model_context_window_exceeded", "incomplete"],
    ["pause_turn", "completed"],
  ])("stop_reason %p gives status %p", async (stopReason, status) => {
    const { response } = await respond(
      {},
      message({ stop_reason: stopReason }),
    );
    expect(response.status).toBe(status);
    expect(response.incomplete_details).toEqual(
      status === "incomplete" ? { reason: "max_output_tokens" } : null,
    );
  });

  test("a refusal is a refusal part", async () => {
    const { response } = await respond(
      {},
      message({ content: [], stop_reason: "refusal" }),
    );
    const content = response.output[0]?.content as Params[];
    expect(content[0]?.type).toBe("refusal");
    expect(content[0]?.refusal).toBeTruthy();
  });
});

describe("client", () => {
  test("reads like an OpenAI client and never like the router", () => {
    const { sdk, withOptionsCalls } = fakeSdk();
    const client = new AnthropicLLMClient(sdk);
    expect(isAnthropicClient(client)).toBe(true);
    expect(isAnthropicClient({})).toBe(false);
    expect(client.baseURL).toBe("https://api.anthropic.com");
    expect(clientRoutesThroughOrq(client)).toBe(false);
    expect(client.apiKey).toBeUndefined();
    expect(client.maxRetries).toBe(2);
    const quiet = withoutClientRetries(client);
    expect(quiet).not.toBe(client);
    expect(quiet).toBeInstanceOf(AnthropicLLMClient);
    expect(quiet.maxRetries).toBe(0);
    expect(withOptionsCalls).toEqual([{ maxRetries: 0 }]);
    expect(withoutClientRetries(quiet)).toBe(quiet);
  });

  test("refuses an object without messages.create", () => {
    expect(
      () => new AnthropicLLMClient({} as unknown as AnthropicSdkClient),
    ).toThrow(TypeError);
  });

  test("a pending SDK client is awaited at the first call", async () => {
    const { sdk, sent } = fakeSdk();
    const client = new AnthropicLLMClient({
      pending: Promise.resolve(sdk),
      maxRetries: 0,
    });
    expect(client.maxRetries).toBe(0);
    expect(client.baseURL).toBeUndefined();
    await client.withOptions({ timeout: 1 }).chat.completions.create({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(sent).toHaveLength(1);
  });

  test("a pending SDK client that fails to load fails the call, not the process", async () => {
    const client = new AnthropicLLMClient({
      pending: Promise.reject(new Error("no sdk")),
      maxRetries: 0,
    });
    await expect(
      client.responses.create({ model: "claude-sonnet-5-5", input: "hi" }),
    ).rejects.toThrow("no sdk");
  });

  test("fallbacks go to the beta endpoint", async () => {
    const { sdk, sent } = fakeSdk();
    const client = new AnthropicLLMClient(sdk);
    await client.chat.completions.create({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
      fallbacks: "default",
    });
    await client.responses.create({
      model: "claude-sonnet-5-5",
      input: "hi",
      fallbacks: "default",
    });
    await client.chat.completions.create({
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(sent.map((request) => request.beta)).toEqual([true, true, false]);
    expect(sent[0]?.body).toMatchObject({
      fallbacks: "default",
      betas: ["server-side-fallback-2026-07-01"],
    });
  });

  test("a refusal is warned about once across clones and faces", async () => {
    const refusal = () => message({ stop_reason: "refusal" });
    const { sdk } = fakeSdk([refusal(), refusal(), refusal()]);
    const client = new AnthropicLLMClient(sdk);
    const body = {
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "hi" }],
    };
    await client.chat.completions.create(body);
    await client.withOptions({ maxRetries: 0 }).chat.completions.create(body);
    const refusalWarnings = () =>
      warn.mock.calls.filter((args: unknown[]) =>
        String(args[0]).includes("refused a request"),
      );
    expect(refusalWarnings()).toHaveLength(1);
    await new AnthropicLLMClient(fakeSdk([refusal()]).sdk).responses.create({
      model: "claude-sonnet-5-5",
      input: "hi",
    });
    expect(refusalWarnings()).toHaveLength(2);
  });
});

describe("evaluatorq on the adapter", () => {
  const Answer = z.object({ answer: z.string() });
  const format = { name: "Answer", schema: Answer };

  test("a structured refusal comes back as message.refusal, not an error", async () => {
    const { sdk } = fakeSdk([message({ content: [], stop_reason: "refusal" })]);
    const { response } = await executeChatParse({
      client: new AnthropicLLMClient(sdk) as unknown as OpenAI,
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "q" }],
      span: undefined,
      timeoutMs: 5000,
      responseModel: format,
      injectTraceHeaders: false,
    });
    const choice = response.choices[0];
    expect(choice?.finish_reason).toBe("stop");
    expect(choice?.message.refusal).toBeTruthy();
    expect(choice?.message.parsed).toBeNull();
  });

  test("the ladder skips the forced tool rung", async () => {
    const { sdk, sent } = fakeSdk([
      message({ content: [] }),
      message({ content: [] }),
      message({ content: [{ type: "text", text: '{"answer":"json"}' }] }),
    ]);
    const result = await generateStructured(
      new AnthropicLLMClient(sdk) as unknown as OpenAI,
      {
        model: "claude-sonnet-5-5",
        messages: [{ role: "user", content: "q" }],
        responseFormat: format,
        maxTokens: 100,
        label: "test",
      },
    );
    expect(result.parsed).toEqual({ answer: "json" });
    expect(sent.some((request) => "tool_choice" in request.body)).toBe(false);
    expect(sent).toHaveLength(3);
  });

  test("executeResponse reads usage and output from the adapter", async () => {
    const { sdk } = fakeSdk([
      message({ content: [{ type: "text", text: '{"answer":"r"}' }] }),
    ]);
    const { response, usage } = await executeResponse({
      client: new AnthropicLLMClient(sdk) as unknown as OpenAI,
      model: "claude-sonnet-5-5",
      messages: [{ role: "user", content: "q" }],
      span: undefined,
      timeoutMs: 5000,
      responseModel: format,
      injectTraceHeaders: false,
    });
    expect((response as Params).output_parsed).toEqual({ answer: "r" });
    expect(usage).toMatchObject({ inputTokens: 10, outputTokens: 4 });
  });

  test("prompt caching applies on the adapter whatever the model id", () => {
    const client = new AnthropicLLMClient(fakeSdk().sdk);
    expect(cachingApplies(client, "claude-sonnet-5-5")).toBe(true);
    expect(
      cachingApplies({ baseURL: "https://api.openai.com/v1" }, "claude"),
    ).toBe(false);
  });

  test.each(["chat", "responses"])(
    "%s usage carries the cache-write split once",
    async (face) => {
      const reply = message({
        usage: {
          input_tokens: 2048,
          cache_read_input_tokens: 1800,
          cache_creation_input_tokens: 248,
          output_tokens: 503,
          cache_creation: {
            ephemeral_5m_input_tokens: 148,
            ephemeral_1h_input_tokens: 100,
          },
        },
      });
      const raw =
        face === "chat"
          ? (await chat({}, reply)).completion.usage
          : (await respond({}, reply)).response.usage;
      expect(extractUsage(raw)).toMatchObject({
        inputTokens: 2048 + 1800 + 248,
        cachedTokens: 1800,
        cacheCreationTokens: 248,
        cacheCreation1hTokens: 100,
        cacheCreation5mTokens: 148,
        totalTokens: 2048 + 1800 + 248 + 503,
      });
      const bare = message({
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 50,
        },
      });
      const plain =
        face === "chat"
          ? (await chat({}, bare)).completion.usage
          : (await respond({}, bare)).response.usage;
      expect(extractUsage(plain)).toMatchObject({
        cacheCreationTokens: 50,
        cacheCreation1hTokens: 0,
        cacheCreation5mTokens: 0,
      });
    },
  );
});
