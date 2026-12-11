import type OpenAI from "openai";

import { resolveOrqHost } from "../orq-host.js";
import { envRaw } from "./env-config.js";

export const ORQ_ROUTER_SUFFIX = "/v3/router";
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

function stripSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

export class MissingLLMCredentialsError extends Error {
  override name = "MissingLLMCredentialsError";
}

export class ModelClientMismatchError extends Error {
  override name = "ModelClientMismatchError";
}

export type LLMProvider = "orq" | "openai" | "anthropic";

export const LLM_CREDENTIAL_PROVIDERS: Readonly<Record<string, LLMProvider>> = {
  ORQ_API_KEY: "orq",
  OPENAI_API_KEY: "openai",
  ANTHROPIC_API_KEY: "anthropic",
};

export interface ResolvedClient {
  client: OpenAI;
  owned: boolean;
  routesThroughOrq: boolean;
}

export function clientRoutesThroughOrq(
  client: { baseURL?: unknown } | null | undefined,
): boolean {
  const baseUrl = client?.baseURL;
  return (
    baseUrl !== null &&
    baseUrl !== undefined &&
    stripSlashes(String(baseUrl)).endsWith(ORQ_ROUTER_SUFFIX)
  );
}

export function clientProvider(client: unknown): string | null {
  const provider = (client as { evaluatorqProvider?: unknown } | null)
    ?.evaluatorqProvider;
  return typeof provider === "string" ? provider : null;
}

export function isAnthropicClient(client: unknown): boolean {
  return clientProvider(client) === "anthropic";
}

/**
 * The platform host for results of a run on this client.
 */
export function resolveResultsBaseUrl(
  client?: { baseURL?: unknown } | null,
): string {
  if (client && clientRoutesThroughOrq(client)) {
    const host = stripSlashes(String(client.baseURL));
    return stripSlashes(host.slice(0, -ORQ_ROUTER_SUFFIX.length));
  }
  return stripSlashes(resolveOrqHost());
}

export interface ResolveLlmClientOptions {
  extraApiKey?: string | null;
  orqHost?: string | null;
  honorOpenaiBaseUrl?: boolean;
  requireOrq?: boolean;
  maxRetries?: number;
}

export function configuredLlmProvider(
  options: { extraApiKey?: string | null; requireOrq?: boolean } = {},
): LLMProvider | null {
  if (options.extraApiKey) {
    return "orq";
  }
  for (const [key, provider] of Object.entries(LLM_CREDENTIAL_PROVIDERS)) {
    if (options.requireOrq && provider !== "orq") {
      break;
    }
    if (envRaw(key)) {
      return provider;
    }
  }
  return null;
}

export async function resolveLlmClient(
  configClient?: OpenAI | null,
  options: ResolveLlmClientOptions = {},
): Promise<ResolvedClient> {
  if (configClient) {
    return {
      client: configClient,
      owned: false,
      routesThroughOrq: clientRoutesThroughOrq(configClient),
    };
  }
  const {
    extraApiKey,
    orqHost,
    honorOpenaiBaseUrl = true,
    requireOrq = false,
    maxRetries,
  } = options;

  const provider = configuredLlmProvider({ extraApiKey, requireOrq });
  if (provider === null && requireOrq) {
    throw new MissingLLMCredentialsError(
      "ORQ routing is required for this target but no Orq credentials were found. Set ORQ_API_KEY (optionally ORQ_BASE_URL), or pass a pre-built Orq-routed client. The OPENAI_API_KEY and ANTHROPIC_API_KEY fallbacks are disabled here: ORQ agent targets must run on the Orq router.",
    );
  }
  if (provider === null) {
    throw new MissingLLMCredentialsError(
      "Missing LLM credentials. Set ORQ_API_KEY (optionally ORQ_BASE_URL), OPENAI_API_KEY (optionally OPENAI_BASE_URL) or ANTHROPIC_API_KEY, or pass a pre-built client.",
    );
  }

  if (provider === "anthropic") {
    const { AnthropicLLMClient, anthropicSdkFromEnv } = await import(
      "../anthropic/client.js"
    );
    return {
      client: new AnthropicLLMClient(
        await anthropicSdkFromEnv(maxRetries),
      ) as unknown as OpenAI,
      owned: true,
      routesThroughOrq: false,
    };
  }

  // Dynamic because `openai` is an optional peer and this ships from the root entry.
  const { default: OpenAIClient } = await import("openai");
  const retries = maxRetries === undefined ? {} : { maxRetries };

  if (provider === "orq") {
    const baseURL = orqHost
      ? `${stripSlashes(orqHost)}${ORQ_ROUTER_SUFFIX}`
      : `${stripSlashes(resolveOrqHost())}${ORQ_ROUTER_SUFFIX}`;
    return {
      client: new OpenAIClient({
        apiKey: extraApiKey || envRaw("ORQ_API_KEY"),
        baseURL,
        ...retries,
      }),
      owned: true,
      routesThroughOrq: true,
    };
  }

  // The SDK reads OPENAI_BASE_URL itself when baseURL is omitted, so opting out
  // has to name its default host.
  const baseURL = honorOpenaiBaseUrl
    ? envRaw("OPENAI_BASE_URL")
    : OPENAI_DEFAULT_BASE_URL;
  const client = new OpenAIClient({
    apiKey: envRaw("OPENAI_API_KEY"),
    ...(baseURL ? { baseURL } : {}),
    ...retries,
  });
  return {
    client,
    owned: true,
    routesThroughOrq: clientRoutesThroughOrq(client),
  };
}
