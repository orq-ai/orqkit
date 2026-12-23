import OpenAI from "openai";

import {
  AnthropicLLMClient,
  anthropicSdkFromEnv,
} from "../../anthropic/client.js";
import { envRaw } from "../../common/env-config.js";
import { resolveRouterBaseUrl } from "../../orq-host.js";

/** The client every simulation component uses to reach the router. */
export function createRouterClient(apiKey = process.env.ORQ_API_KEY): OpenAI {
  if (!apiKey && process.env.OPENAI_API_KEY) {
    return new OpenAI({ apiKey: process.env.OPENAI_API_KEY, maxRetries: 0 });
  }
  if (!apiKey && envRaw("ANTHROPIC_API_KEY")) {
    // Built synchronously here, so the SDK import is awaited at the first call.
    return new AnthropicLLMClient({
      pending: anthropicSdkFromEnv(0),
      maxRetries: 0,
    }) as unknown as OpenAI;
  }
  if (!apiKey) {
    throw new Error(
      "ORQ_API_KEY environment variable is not set. Set it, OPENAI_API_KEY or ANTHROPIC_API_KEY, or pass apiKey or client in config.",
    );
  }
  return new OpenAI({ baseURL: resolveRouterBaseUrl(), apiKey, maxRetries: 0 });
}
