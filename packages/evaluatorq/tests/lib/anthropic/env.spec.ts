import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";

import {
  AnthropicLLMClient,
  anthropicSdkFromEnv,
  FALLBACK_BETA,
} from "../../../src/lib/anthropic/client.js";
import { ENV_VARS } from "../../../src/lib/common/env-config.js";
import {
  configuredLlmProvider,
  MissingLLMCredentialsError,
  resolveLlmClient,
} from "../../../src/lib/common/llm-client.js";
import { createRouterClient } from "../../../src/lib/integrations/simulation/client.js";
import { LLMConfig } from "../../../src/lib/redteam/config.js";
import { validateCredentialsAndDeps } from "../../../src/lib/redteam/runner-validation.js";

interface Seen {
  url: URL;
  headers: Headers;
  body: Record<string, unknown>;
}

let seen: Seen[] = [];

const server = Bun.serve({
  port: 0,
  async fetch(request) {
    seen.push({
      url: new URL(request.url),
      headers: request.headers,
      body: (await request.json()) as Record<string, unknown>,
    });
    return Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content: [{ type: "text", text: '{"ok": true}' }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 2 },
    });
  },
});

afterAll(() => server.stop(true));

const MANAGED = [
  "ORQ_API_KEY",
  "ORQ_BASE_URL",
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
];

let saved: Record<string, string | undefined> = {};
let warn: ReturnType<typeof spyOn>;

beforeEach(() => {
  seen = [];
  saved = Object.fromEntries(MANAGED.map((key) => [key, process.env[key]]));
  for (const key of MANAGED) delete process.env[key];
  warn = spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  warn.mockRestore();
});

function onlyAnthropic(): void {
  process.env.ANTHROPIC_API_KEY = "sk-ant-test";
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`;
}

const hi = {
  model: "anthropic/claude-sonnet-5-5",
  messages: [{ role: "user", content: "hi" }],
};

describe("provider precedence", () => {
  test("ORQ beats OpenAI beats Anthropic", () => {
    expect(configuredLlmProvider()).toBeNull();
    process.env.ANTHROPIC_API_KEY = "a";
    expect(configuredLlmProvider()).toBe("anthropic");
    process.env.OPENAI_API_KEY = "o";
    expect(configuredLlmProvider()).toBe("openai");
    process.env.ORQ_API_KEY = "q";
    expect(configuredLlmProvider()).toBe("orq");
  });

  test("requireOrq ignores the other keys and an explicit key picks Orq", () => {
    process.env.ANTHROPIC_API_KEY = "a";
    expect(configuredLlmProvider({ requireOrq: true })).toBeNull();
    expect(configuredLlmProvider({ extraApiKey: "e" })).toBe("orq");
  });

  test("ANTHROPIC_API_KEY is a registered secret", () => {
    expect(ENV_VARS.get("ANTHROPIC_API_KEY")).toMatchObject({
      kind: "raw",
      secret: true,
    });
  });
});

describe("resolveLlmClient", () => {
  test("only ANTHROPIC_API_KEY resolves the adapter, which talks to Anthropic", async () => {
    onlyAnthropic();
    const resolved = await resolveLlmClient(null, { maxRetries: 0 });
    expect(resolved.client).toBeInstanceOf(AnthropicLLMClient);
    expect(resolved.owned).toBe(true);
    expect(resolved.routesThroughOrq).toBe(false);
    expect(resolved.client.maxRetries).toBe(0);
    await resolved.client.chat.completions.create(hi as never);
    const [request] = seen;
    expect(request?.url.pathname).toBe("/v1/messages");
    expect(request?.url.searchParams.has("beta")).toBe(false);
    expect(request?.headers.get("x-api-key")).toBe("sk-ant-test");
    expect(request?.headers.get("anthropic-beta")).toBeNull();
    expect(request?.body).toEqual({
      model: "claude-sonnet-5-5",
      max_tokens: 16000,
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    });
  });

  test("the SDK default retry budget is kept when none is asked for", async () => {
    onlyAnthropic();
    expect((await resolveLlmClient()).client.maxRetries).toBe(2);
  });

  test("an OpenAI or Orq key still wins over the Anthropic one", async () => {
    onlyAnthropic();
    process.env.OPENAI_API_KEY = "o";
    expect((await resolveLlmClient()).client).not.toBeInstanceOf(
      AnthropicLLMClient,
    );
  });

  test("requireOrq disables the Anthropic fallback", async () => {
    onlyAnthropic();
    const error = await resolveLlmClient(null, { requireOrq: true }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(MissingLLMCredentialsError);
    expect(String(error)).toContain(
      "The OPENAI_API_KEY and ANTHROPIC_API_KEY fallbacks are disabled here",
    );
  });

  test("no key names all three", async () => {
    const error = await resolveLlmClient().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MissingLLMCredentialsError);
    for (const key of ["ORQ_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"])
      expect(String(error)).toContain(key);
  });
});

describe("a missing SDK", () => {
  test("is a credentials error that names the package", async () => {
    const missing = Object.assign(
      new Error("Cannot find package '@anthropic-ai/sdk'"),
      { code: "ERR_MODULE_NOT_FOUND" },
    );
    const error = await anthropicSdkFromEnv(0, () =>
      Promise.reject(missing),
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MissingLLMCredentialsError);
    expect(String(error)).toContain("npm install @anthropic-ai/sdk");
    expect(String(error)).toContain("ORQ_API_KEY or OPENAI_API_KEY");
  });

  test("that is installed but broken is not reported as missing", async () => {
    const error = await anthropicSdkFromEnv(0, () =>
      Promise.reject(new SyntaxError("bad export")),
    ).catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(MissingLLMCredentialsError);
    expect(String(error)).toContain("failed to import (bad export)");
  });
});

describe("on the wire", () => {
  test("fallbacks use the beta endpoint with the beta header and the body field", async () => {
    onlyAnthropic();
    const { client } = await resolveLlmClient(null, { maxRetries: 0 });
    await client.chat.completions.create({
      ...hi,
      fallbacks: "default",
      temperature: 0.2,
    } as never);
    const [request] = seen;
    expect(request?.url.searchParams.get("beta")).toBe("true");
    expect(request?.headers.get("anthropic-beta")).toContain(FALLBACK_BETA);
    expect(request?.body).toMatchObject({
      fallbacks: "default",
      temperature: 0.2,
    });
    expect(request?.body).not.toHaveProperty("betas");
  });

  test("router-only fields never reach Anthropic and headers do", async () => {
    onlyAnthropic();
    const { client } = await resolveLlmClient(null, { maxRetries: 0 });
    await client.responses.create(
      {
        model: "claude-sonnet-5-5",
        input: [
          {
            role: "user",
            content: [
              {
                type: "input_text",
                text: "long",
                cache_control: { type: "ephemeral" },
              },
            ],
          },
        ],
        metadata: { run: "1" },
        retry: { count: 2 },
        thread: { id: "t" },
        memory: { entity_id: "e" },
      } as never,
      { headers: { traceparent: "00-abc" } },
    );
    const [request] = seen;
    for (const key of ["metadata", "retry", "thread", "memory"])
      expect(request?.body).not.toHaveProperty(key);
    expect(request?.headers.get("traceparent")).toBe("00-abc");
    expect(request?.body.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "long", cache_control: { type: "ephemeral" } },
        ],
      },
    ]);
  });
});

describe("pre-flights", () => {
  test("red teaming accepts the Anthropic key alone", () => {
    const options = {
      config: new LLMConfig(),
      replay: null,
      mode: "dynamic" as const,
    };
    expect(() => validateCredentialsAndDeps(options)).toThrow(
      "or ANTHROPIC_API_KEY to use Claude directly",
    );
    process.env.ANTHROPIC_API_KEY = "a";
    expect(() => validateCredentialsAndDeps(options)).not.toThrow();
  });

  test("the simulation client falls back to the adapter, with no SDK retries", async () => {
    expect(() => createRouterClient()).toThrow("ANTHROPIC_API_KEY");
    onlyAnthropic();
    const client = createRouterClient();
    expect(client).toBeInstanceOf(AnthropicLLMClient);
    expect(client.maxRetries).toBe(0);
    await client.chat.completions.create(hi as never);
    expect(seen).toHaveLength(1);
  });
});
