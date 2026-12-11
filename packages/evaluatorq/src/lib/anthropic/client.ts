import { envRaw } from "../common/env-config.js";
import { MissingLLMCredentialsError } from "../common/llm-client.js";
import {
  type AnthropicMessage,
  buildMessagesRequest,
  type Params,
  toChatCompletion,
} from "./convert.js";
import { buildResponsesRequest, toResponse } from "./responses.js";

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

interface MessagesApi {
  create(body: Params, options?: Params): PromiseLike<unknown>;
}

export interface AnthropicSdkClient {
  messages: MessagesApi;
  beta: { messages: MessagesApi };
  baseURL?: string;
  maxRetries?: number;
  withOptions(options: Params): AnthropicSdkClient;
}

export interface PendingSdkClient {
  pending: Promise<AnthropicSdkClient>;
  maxRetries: number;
}

type AnthropicConstructor = new (options: {
  apiKey?: string;
  maxRetries?: number;
}) => unknown;

interface RefusalLog {
  logged: boolean;
}

function isModuleNotFound(error: unknown): boolean {
  const { code, message } = (error ?? {}) as {
    code?: unknown;
    message?: unknown;
  };
  return (
    (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") &&
    String(message).includes("@anthropic-ai/sdk")
  );
}

export async function anthropicSdkFromEnv(
  maxRetries?: number,
  load: () => Promise<{ default: unknown }> = () => import("@anthropic-ai/sdk"),
): Promise<AnthropicSdkClient> {
  let Anthropic: AnthropicConstructor;
  try {
    Anthropic = (await load()).default as AnthropicConstructor;
  } catch (error) {
    if (isModuleNotFound(error))
      throw new MissingLLMCredentialsError(
        "ANTHROPIC_API_KEY is the only LLM key set, but the @anthropic-ai/sdk package is not installed. Install it with: npm install @anthropic-ai/sdk (or: bun add @anthropic-ai/sdk), or set ORQ_API_KEY or OPENAI_API_KEY.",
        { cause: error },
      );
    throw new Error(
      `ANTHROPIC_API_KEY is the only LLM key set, but the installed @anthropic-ai/sdk package failed to import (${error instanceof Error ? error.message : String(error)}). Upgrade it with: npm install @anthropic-ai/sdk@latest.`,
      { cause: error },
    );
  }
  return new Anthropic({
    apiKey: envRaw("ANTHROPIC_API_KEY"),
    ...(maxRetries === undefined ? {} : { maxRetries }),
  }) as AnthropicSdkClient;
}

class Sender {
  constructor(
    private readonly client: PromiseLike<AnthropicSdkClient>,
    private readonly refusalLog: RefusalLog,
  ) {}

  async send(request: Params, options: Params): Promise<AnthropicMessage> {
    const client = await this.client;
    const message = (await ("fallbacks" in request
      ? client.beta.messages.create(
          { ...request, betas: [FALLBACK_BETA] },
          options,
        )
      : client.messages.create(request, options))) as AnthropicMessage;
    if (message.stop_reason === "refusal" && !this.refusalLog.logged) {
      this.refusalLog.logged = true;
      console.warn(
        'The Anthropic model refused a request (stop_reason "refusal"). Server-side fallbacks can retry it on another model: pass extraKwargs: { fallbacks: "default" } on the role\'s LLMCallConfig (Claude API only).',
      );
    }
    return message;
  }
}

/**
 * Takes the request body and options `llm-call` sends to an OpenAI client, so
 * the rest of evaluatorq reads the reply unchanged.
 */
export class AnthropicLLMClient {
  readonly evaluatorqProvider = "anthropic";
  // A provider key must never be mistaken for an Orq key, e.g. by the catalogue.
  readonly apiKey = undefined;
  readonly chat: {
    completions: { create(body: Params, options?: Params): Promise<Params> };
  };
  readonly responses: {
    create(body: Params, options?: Params): Promise<Params>;
  };

  readonly #source: AnthropicSdkClient | PendingSdkClient;
  readonly #refusalLog: RefusalLog;

  constructor(
    source: AnthropicSdkClient | PendingSdkClient,
    refusalLog: RefusalLog = { logged: false },
  ) {
    let client: PromiseLike<AnthropicSdkClient>;
    if ("pending" in source) {
      // The rejection surfaces at the first call; until then it is not unhandled.
      source.pending.catch(() => {});
      client = source.pending;
    } else if (typeof source.messages?.create !== "function") {
      throw new TypeError(
        `AnthropicLLMClient needs an Anthropic SDK client with messages.create, got ${(source as object)?.constructor?.name ?? typeof source}.`,
      );
    } else {
      client = Promise.resolve(source);
    }
    this.#source = source;
    this.#refusalLog = refusalLog;
    const sender = new Sender(client, refusalLog);
    this.chat = {
      completions: {
        create: async (body, options = {}) =>
          toChatCompletion(
            await sender.send(buildMessagesRequest(body), options),
          ),
      },
    };
    this.responses = {
      create: async (body, options = {}) =>
        toResponse(await sender.send(buildResponsesRequest(body), options)),
    };
  }

  get baseURL(): string | undefined {
    return "pending" in this.#source ? undefined : this.#source.baseURL;
  }

  get maxRetries(): number {
    return this.#source.maxRetries ?? 0;
  }

  withOptions(options: Params): AnthropicLLMClient {
    const source = this.#source;
    if ("pending" in source) {
      const maxRetries = options.maxRetries;
      return new AnthropicLLMClient(
        {
          pending: source.pending.then((client) => client.withOptions(options)),
          maxRetries:
            typeof maxRetries === "number" ? maxRetries : source.maxRetries,
        },
        this.#refusalLog,
      );
    }
    return new AnthropicLLMClient(
      source.withOptions(options),
      this.#refusalLog,
    );
  }
}
