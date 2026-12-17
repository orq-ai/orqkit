import { ModelClientMismatchError } from "../common/llm-client.js";
import { ROLE_ENV, rolesResolvingTo } from "../common/model-roles.js";
import { isRecord } from "../common/records.js";

export type Params = Record<string, unknown>;
export type Block = Record<string, unknown>;

export interface Turn {
  role: "user" | "assistant";
  content: Block[];
}

export interface AnthropicContentBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
}

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: {
    ephemeral_1h_input_tokens?: number | null;
    ephemeral_5m_input_tokens?: number | null;
  } | null;
}

export interface AnthropicMessage {
  id: string;
  model: string;
  content: AnthropicContentBlock[];
  stop_reason: string | null;
  usage: AnthropicUsage;
}

export const DEFAULT_MAX_TOKENS = 16000;
export const PROVIDER_PREFIX = "anthropic/";
export const REFUSAL_FALLBACK_TEXT =
  "The model declined to answer this request.";
export const LEADING_USER_TEXT = "(The conversation starts here.)";

// The JS SDK has no extra_body, so llm-call merges the router-only body keys
// (retry, thread, memory) into the request next to metadata.
export const ORQ_ONLY_PARAMS = new Set([
  "metadata",
  "retry",
  "thread",
  "memory",
]);

export class UnsupportedParameterError extends TypeError {
  override name = "UnsupportedParameterError";
}

const FINISH_REASONS: Readonly<Record<string, string>> = {
  end_turn: "stop",
  stop_sequence: "stop",
  pause_turn: "stop",
  max_tokens: "length",
  model_context_window_exceeded: "length",
  tool_use: "tool_calls",
  refusal: "content_filter",
};

export const TRUNCATING_STOP_REASONS = new Set([
  "max_tokens",
  "model_context_window_exceeded",
]);

const unknownStopReasonsLogged = new Set<string>();

export function finishReasonFor(stopReason: string | null): string {
  const reason = stopReason || "end_turn";
  const mapped = FINISH_REASONS[reason];
  if (mapped !== undefined) {
    return mapped;
  }
  if (!unknownStopReasonsLogged.has(reason)) {
    unknownStopReasonsLogged.add(reason);
    console.warn(
      `The Anthropic adapter does not know stop_reason "${reason}"; reporting it as finish_reason "stop". A reply cut off for this reason would look complete.`,
    );
  }
  return "stop";
}

const EFFORT_LEVELS: Readonly<Record<string, string | null>> = {
  none: null,
  minimal: "low",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "max",
  max: "max",
};

const SUPPORTED_KEYS = new Set([
  "model",
  "messages",
  "tools",
  "tool_choice",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "reasoning_effort",
  "response_format",
  "fallbacks",
]);

const UNSUPPORTED_SCHEMA_KEYWORDS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
  "uniqueItems",
]);

export function unknownKeys(
  params: Params,
  supported: ReadonlySet<string>,
): string[] {
  return Object.keys(params)
    .filter((key) => !supported.has(key) && !ORQ_ONLY_PARAMS.has(key))
    .sort();
}

/**
 * Walks only schema positions, so a property that happens to be named
 * `minimum` survives.
 */
export function adaptSchema(schema: unknown): unknown {
  if (!isRecord(schema)) {
    return schema;
  }
  const out: Params = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYWORDS.has(key)) {
      continue;
    }
    if (key === "minItems" && value !== 0 && value !== 1) {
      continue;
    }
    if (
      (key === "properties" || key === "$defs" || key === "definitions") &&
      isRecord(value)
    ) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, sub]) => [name, adaptSchema(sub)]),
      );
    } else if (
      ["anyOf", "allOf", "oneOf", "prefixItems"].includes(key) &&
      Array.isArray(value)
    ) {
      out[key] = value.map(adaptSchema);
    } else if (
      key === "items" ||
      key === "additionalProperties" ||
      key === "not"
    ) {
      out[key] = adaptSchema(value);
    } else {
      out[key] = value;
    }
  }
  if (out.type === "object" && !("additionalProperties" in out)) {
    out.additionalProperties = false;
  }
  return out;
}

export function responseFormatToOutputFormat(
  responseFormat: unknown,
): Params | null {
  if (responseFormat === null || responseFormat === undefined) {
    return null;
  }
  const param = isRecord(responseFormat) ? responseFormat : {};
  const kind = param.type;
  if (kind === "json_object" || kind === "text") {
    return null;
  }
  if (kind !== "json_schema") {
    throw new Error(
      `The Anthropic adapter does not support response_format type ${JSON.stringify(kind)}.`,
    );
  }
  const jsonSchema = isRecord(param.json_schema) ? param.json_schema : {};
  if (jsonSchema.schema === null || jsonSchema.schema === undefined) {
    throw new Error(
      "response_format of type json_schema needs json_schema.schema.",
    );
  }
  return { type: "json_schema", schema: adaptSchema(jsonSchema.schema) };
}

function joinNames(names: readonly string[]): string {
  return names.length === 1
    ? names[0]
    : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

function roleVariablesFor(model: string): string {
  const names = rolesResolvingTo(model).map((role) => ROLE_ENV[role]);
  if (names.length === 0) {
    // Embedding is left out: an embedding model never reaches a Claude chat call.
    const chatRoles = Object.entries(ROLE_ENV)
      .filter(([role]) => role !== "embedding")
      .map(([, env]) => env);
    return `the model argument of the call, or the ${joinNames(chatRoles)} role variables`;
  }
  return names.length === 1
    ? `the ${names[0]} role variable`
    : `the ${joinNames(names)} role variables`;
}

/**
 * Any provider prefix other than `anthropic/` is a configuration mistake, so it
 * fails here instead of reaching the API as a 404. Bedrock inference-profile
 * ARNs contain a slash and pass through.
 */
export function normalizeModel(model: string): string {
  if (model.startsWith(PROVIDER_PREFIX)) {
    return model.slice(PROVIDER_PREFIX.length);
  }
  if (model.includes("/") && !model.startsWith("arn:")) {
    throw new ModelClientMismatchError(
      `An Anthropic client needs a Claude model id, got "${model}". Set the model explicitly, for example through ${roleVariablesFor(model)}, to a name such as "claude-sonnet-5-5" or "anthropic/claude-sonnet-5-5".`,
    );
  }
  return model;
}

export function asMapping(value: unknown): Params {
  if (isRecord(value)) {
    return value;
  }
  throw new TypeError(
    `The Anthropic adapter cannot convert ${value === null ? "null" : typeof value}; pass an object.`,
  );
}

function textPart(part: Params): Block {
  const block: Block = { type: "text", text: part.text ?? "" };
  if (part.cache_control !== null && part.cache_control !== undefined) {
    block.cache_control = part.cache_control;
  }
  return block;
}

export function contentBlocks(
  content: unknown,
  role: string,
  textTypes: readonly string[] = ["text"],
  surface = "chat.completions.create",
): Block[] {
  if (content === null || content === undefined) {
    return [];
  }
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  const blocks: Block[] = [];
  for (const raw of content as unknown[]) {
    const part = asMapping(raw);
    const partType = part.type;
    if (typeof partType === "string" && textTypes.includes(partType)) {
      const block = textPart(part);
      if (block.text) {
        blocks.push(block);
      }
    } else if (partType === "refusal" && role === "assistant") {
      blocks.push({ type: "text", text: part.refusal ?? "" });
    } else {
      throw new Error(
        `The Anthropic adapter cannot convert a ${JSON.stringify(partType)} content part in a ${role} message of ${surface}; only text parts are supported.`,
      );
    }
  }
  return blocks;
}

export function decodeArguments(raw: unknown, callId: unknown): Params {
  if (!raw) {
    return {};
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(String(raw));
  } catch (error) {
    throw new Error(
      `Tool call ${JSON.stringify(callId)} has arguments that are not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(decoded)) {
    throw new TypeError(
      `Tool call ${JSON.stringify(callId)} has arguments that are not a JSON object.`,
    );
  }
  return decoded;
}

/**
 * The Messages API needs a user turn first, but a conversation can start with
 * an assistant turn: from its second turn on, the simulated user's request is
 * the transcript with roles swapped.
 */
export function orderTurns(turns: readonly Turn[]): Turn[] {
  const merged: Turn[] = [];
  for (const turn of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === turn.role) {
      merged[merged.length - 1] = {
        role: turn.role,
        content: [...last.content, ...turn.content],
      };
    } else {
      merged.push(turn);
    }
  }
  if (merged[0]?.role === "assistant") {
    merged.unshift({
      role: "user",
      content: [{ type: "text", text: LEADING_USER_TEXT }],
    });
  }
  return merged;
}

export function buildSystem(blocks: readonly Block[]): string | Block[] | null {
  if (blocks.length === 0) {
    return null;
  }
  if (blocks.some((block) => "cache_control" in block)) {
    return [...blocks];
  }
  return blocks.map((block) => block.text).join("\n\n");
}

export function convertMessages(messages: readonly unknown[]): {
  system: string | Block[] | null;
  messages: Turn[];
} {
  const systemBlocks: Block[] = [];
  const out: Turn[] = [];
  let pendingResults: Block[] = [];
  const flushResults = () => {
    if (pendingResults.length > 0) {
      out.push({ role: "user", content: pendingResults });
      pendingResults = [];
    }
  };

  for (const message of messages.map(asMapping)) {
    const { role } = message;
    if (role === "tool") {
      pendingResults.push({
        type: "tool_result",
        tool_use_id: message.tool_call_id,
        content: contentBlocks(message.content, "tool")
          .map((block) => block.text)
          .join(""),
      });
      continue;
    }
    flushResults();
    if (role === "system" || role === "developer") {
      systemBlocks.push(...contentBlocks(message.content, role));
    } else if (role === "user") {
      const blocks = contentBlocks(message.content, "user");
      if (blocks.length > 0) {
        out.push({ role: "user", content: blocks });
      }
    } else if (role === "assistant") {
      const blocks = contentBlocks(message.content, "assistant");
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      for (const call of calls.map(asMapping)) {
        const fn = asMapping(call.function ?? {});
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: fn.name,
          input: decodeArguments(fn.arguments, call.id),
        });
      }
      if (blocks.length > 0) {
        out.push({ role: "assistant", content: blocks });
      }
    } else {
      throw new Error(
        `The Anthropic adapter cannot convert a message with role ${JSON.stringify(role)}.`,
      );
    }
  }
  flushResults();
  return { system: buildSystem(systemBlocks), messages: orderTurns(out) };
}

/** Takes both shapes: Chat Completions nests the definition under `function`. */
export function convertTools(tools: readonly unknown[]): Block[] {
  return tools.map(asMapping).map((tool) => {
    if (tool.type !== "function") {
      throw new Error(
        `The Anthropic adapter only supports function tools, got ${JSON.stringify(tool.type)}.`,
      );
    }
    const fn = isRecord(tool.function) ? tool.function : tool;
    const item: Block = {
      name: fn.name,
      input_schema: fn.parameters || { type: "object", properties: {} },
    };
    if (fn.description) {
      item.description = fn.description;
    }
    return item;
  });
}

/**
 * Claude Opus 5.5, Sonnet 5.5 and Fable 5.1 and later answer a forced choice
 * with HTTP 400; other Claude models accept it, so the decision is left to the
 * API.
 */
export function convertToolChoice(toolChoice: unknown): Block | null {
  if (toolChoice === null || toolChoice === undefined) {
    return null;
  }
  if (toolChoice === "auto" || toolChoice === "none") {
    return { type: toolChoice };
  }
  if (toolChoice === "required") {
    return { type: "any" };
  }
  if (isRecord(toolChoice) && toolChoice.type === "function") {
    const name = isRecord(toolChoice.function)
      ? toolChoice.function.name
      : toolChoice.name;
    if (typeof name === "string" && name) {
      return { type: "tool", name };
    }
  }
  throw new Error(
    `The Anthropic adapter cannot translate tool_choice=${JSON.stringify(toolChoice)}.`,
  );
}

export function applyTools(
  request: Params,
  tools: unknown,
  toolChoice: unknown,
): void {
  // Checked even without tools, so an untranslatable value fails the same way.
  const choice = convertToolChoice(toolChoice);
  if (Array.isArray(tools) && tools.length > 0) {
    request.tools = convertTools(tools);
    if (choice !== null) {
      request.tool_choice = choice;
    }
  }
}

export function buildOutputConfig(
  outputFormat: Params | null,
  effort: unknown,
): Params {
  const outputConfig: Params = {};
  if (outputFormat !== null) {
    outputConfig.format = outputFormat;
  }
  if (effort !== null && effort !== undefined) {
    if (typeof effort !== "string" || !(effort in EFFORT_LEVELS)) {
      throw new Error(
        `reasoning_effort=${JSON.stringify(effort)} is not supported; use one of ${Object.keys(EFFORT_LEVELS).sort().join(", ")}.`,
      );
    }
    const mapped = EFFORT_LEVELS[effort];
    if (mapped !== null) {
      outputConfig.effort = mapped;
    }
  }
  return outputConfig;
}

export function applySharedParams(
  request: Params,
  params: Params,
  outputConfig: Params,
): void {
  for (const key of ["temperature", "top_p"]) {
    if (params[key] !== null && params[key] !== undefined) {
      request[key] = params[key];
    }
  }
  if (Object.keys(outputConfig).length > 0) {
    request.output_config = outputConfig;
  }
  if (params.fallbacks !== null && params.fallbacks !== undefined) {
    request.fallbacks = params.fallbacks;
  }
}

export function buildMessagesRequest(params: Params): Params {
  const unknown = unknownKeys(params, SUPPORTED_KEYS);
  if (unknown.length > 0) {
    throw new UnsupportedParameterError(
      `The Anthropic adapter does not support chat.completions.create parameters: ${unknown.join(", ")}`,
    );
  }
  const { system, messages } = convertMessages(
    (params.messages as unknown[] | undefined) ?? [],
  );
  if (messages.length === 0) {
    throw new Error(
      "The Anthropic adapter has no user or assistant content to send: every message was empty or a system message.",
    );
  }
  const maxTokens = params.max_completion_tokens ?? params.max_tokens;
  const request: Params = {
    model: normalizeModel(String(params.model)),
    max_tokens: maxTokens ?? DEFAULT_MAX_TOKENS,
    messages,
  };
  if (system !== null) {
    request.system = system;
  }
  applyTools(request, params.tools, params.tool_choice);
  applySharedParams(
    request,
    params,
    buildOutputConfig(
      responseFormatToOutputFormat(params.response_format),
      params.reasoning_effort,
    ),
  );
  return request;
}

export function usageCounts(message: AnthropicMessage): {
  prompt: number;
  completion: number;
  cacheRead: number;
  cacheWrite: number;
} {
  const { usage } = message;
  const cacheRead = usage.cache_read_input_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  return {
    prompt: usage.input_tokens + cacheRead + cacheWrite,
    completion: usage.output_tokens,
    cacheRead,
    cacheWrite,
  };
}

/** Empty without a breakdown, so such a payload carries no zero-valued tier keys. */
export function cacheWriteSplit(
  message: AnthropicMessage,
): Record<string, number> {
  const tiers = message.usage.cache_creation;
  if (!tiers) {
    return {};
  }
  const split = {
    cache_creation_1h_tokens: tiers.ephemeral_1h_input_tokens || 0,
    cache_creation_5m_tokens: tiers.ephemeral_5m_input_tokens || 0,
  };
  return Object.values(split).some(Boolean) ? split : {};
}

export function convertUsage(message: AnthropicMessage): Params {
  const { prompt, completion, cacheRead, cacheWrite } = usageCounts(message);
  return {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion,
    prompt_tokens_details: {
      cached_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      cache_creation_tokens: cacheWrite,
      ...cacheWriteSplit(message),
    },
  };
}

export function messageText(message: AnthropicMessage): string {
  return message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

export function servedModel(message: AnthropicMessage): string {
  const bare = message.model.startsWith(PROVIDER_PREFIX)
    ? message.model.slice(PROVIDER_PREFIX.length)
    : message.model;
  return `${PROVIDER_PREFIX}${bare}`;
}

export function toChatCompletion(message: AnthropicMessage): Params {
  let text = messageText(message);
  const toolCalls = message.content
    .filter((block) => block.type === "tool_use")
    .map((block) => ({
      id: block.id,
      type: "function",
      function: { name: block.name, arguments: JSON.stringify(block.input) },
    }));
  const finishReason = finishReasonFor(message.stop_reason);
  let refusal: string | null = null;
  if (message.stop_reason === "refusal") {
    refusal = text || REFUSAL_FALLBACK_TEXT;
    text = "";
  }
  return {
    id: message.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: servedModel(message),
    choices: [
      {
        index: 0,
        finish_reason: finishReason,
        logprobs: null,
        message: {
          role: "assistant",
          content: text || (toolCalls.length > 0 || refusal ? null : ""),
          refusal,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    usage: convertUsage(message),
  };
}
