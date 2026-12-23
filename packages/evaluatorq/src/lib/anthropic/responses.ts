import { isRecord } from "../common/records.js";
import {
  type AnthropicMessage,
  adaptSchema,
  applySharedParams,
  applyTools,
  asMapping,
  type Block,
  buildOutputConfig,
  buildSystem,
  cacheWriteSplit,
  contentBlocks,
  DEFAULT_MAX_TOKENS,
  decodeArguments,
  finishReasonFor,
  messageText,
  normalizeModel,
  orderTurns,
  type Params,
  REFUSAL_FALLBACK_TEXT,
  servedModel,
  TRUNCATING_STOP_REASONS,
  type Turn,
  UnsupportedParameterError,
  unknownKeys,
  usageCounts,
} from "./convert.js";

const SUPPORTED_KEYS = new Set([
  "model",
  "input",
  "instructions",
  "tools",
  "tool_choice",
  "temperature",
  "top_p",
  "max_output_tokens",
  "reasoning",
  "text",
  "fallbacks",
]);
const TEXT_TYPES = ["input_text", "output_text"];
const SURFACE = "responses.create";

function itemText(output: unknown): string {
  return contentBlocks(output, "tool", TEXT_TYPES, SURFACE)
    .map((block) => block.text)
    .join("");
}

export function convertInput(
  input: unknown,
  instructions: unknown,
): { system: string | Block[] | null; messages: Turn[] } {
  const items =
    typeof input === "string"
      ? [{ role: "user", content: input }]
      : ((input as unknown[] | undefined) ?? []);
  const systemBlocks: Block[] = [];
  if (typeof instructions === "string" && instructions) {
    systemBlocks.push({ type: "text", text: instructions });
  }
  const out: Turn[] = [];
  for (const item of items.map(asMapping)) {
    const kind = item.type ?? ("role" in item ? "message" : undefined);
    if (kind === "message") {
      const role = String(item.role);
      const blocks = contentBlocks(item.content, role, TEXT_TYPES, SURFACE);
      if (role === "system" || role === "developer") {
        systemBlocks.push(...blocks);
      } else if (role === "user" || role === "assistant") {
        if (blocks.length > 0) {
          out.push({ role, content: blocks });
        }
      } else {
        throw new Error(
          `The Anthropic adapter cannot convert an input message with role ${JSON.stringify(item.role)}.`,
        );
      }
    } else if (kind === "function_call") {
      out.push({
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: item.call_id,
            name: item.name,
            input: decodeArguments(item.arguments, item.call_id),
          },
        ],
      });
    } else if (kind === "function_call_output") {
      out.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: item.call_id,
            content: itemText(item.output),
          },
        ],
      });
    } else if (kind !== "reasoning") {
      throw new Error(
        `The Anthropic adapter cannot convert a Responses input item of type ${JSON.stringify(kind)}.`,
      );
    }
  }
  return { system: buildSystem(systemBlocks), messages: orderTurns(out) };
}

function outputFormat(text: unknown): Params | null {
  if (!isRecord(text) || Object.keys(text).length === 0) {
    return null;
  }
  const unknown = Object.keys(text)
    .filter((key) => key !== "format")
    .sort();
  if (unknown.length > 0) {
    throw new TypeError(
      `The Anthropic adapter does not support responses.create text options: ${unknown.join(", ")}`,
    );
  }
  const format = isRecord(text.format) ? text.format : null;
  if (
    format === null ||
    format.type === "text" ||
    format.type === "json_object"
  ) {
    return null;
  }
  if (format.type !== "json_schema") {
    throw new Error(
      `The Anthropic adapter does not support text.format type ${JSON.stringify(format.type)}.`,
    );
  }
  if (format.schema === null || format.schema === undefined) {
    throw new Error("text.format of type json_schema needs a schema.");
  }
  return { type: "json_schema", schema: adaptSchema(format.schema) };
}

function effort(reasoning: unknown): unknown {
  if (!isRecord(reasoning) || Object.keys(reasoning).length === 0) {
    return null;
  }
  const allowed = new Set(["effort", "summary", "generate_summary"]);
  const unknown = Object.keys(reasoning)
    .filter((key) => !allowed.has(key))
    .sort();
  if (unknown.length > 0) {
    throw new TypeError(
      `The Anthropic adapter does not support responses.create reasoning options: ${unknown.join(", ")}`,
    );
  }
  return reasoning.effort;
}

export function buildResponsesRequest(params: Params): Params {
  const unknown = unknownKeys(params, SUPPORTED_KEYS);
  if (unknown.length > 0) {
    throw new UnsupportedParameterError(
      `The Anthropic adapter does not support responses.create parameters: ${unknown.join(", ")}`,
    );
  }
  const { system, messages } = convertInput(params.input, params.instructions);
  if (messages.length === 0) {
    throw new Error(
      "The Anthropic adapter has no user or assistant content to send: every input item was empty, a system item or a reasoning item.",
    );
  }
  const request: Params = {
    model: normalizeModel(String(params.model)),
    max_tokens: params.max_output_tokens ?? DEFAULT_MAX_TOKENS,
    messages,
  };
  if (system !== null) {
    request.system = system;
  }
  applyTools(request, params.tools, params.tool_choice);
  applySharedParams(
    request,
    params,
    buildOutputConfig(outputFormat(params.text), effort(params.reasoning)),
  );
  return request;
}

export function convertResponseUsage(message: AnthropicMessage): Params {
  const { prompt, completion, cacheRead, cacheWrite } = usageCounts(message);
  return {
    input_tokens: prompt,
    output_tokens: completion,
    total_tokens: prompt + completion,
    input_tokens_details: {
      cached_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      cache_creation_tokens: cacheWrite,
      ...cacheWriteSplit(message),
    },
    output_tokens_details: { reasoning_tokens: 0 },
  };
}

export function toResponse(message: AnthropicMessage): Params {
  const text = messageText(message);
  const output: Params[] = [];
  const outputMessage = (part: Params) => ({
    id: message.id,
    type: "message",
    role: "assistant",
    status: "completed",
    content: [part],
  });
  const refused = message.stop_reason === "refusal";
  if (refused) {
    output.push(
      outputMessage({
        type: "refusal",
        refusal: text || REFUSAL_FALLBACK_TEXT,
      }),
    );
  } else if (text) {
    output.push(outputMessage({ type: "output_text", text, annotations: [] }));
  }
  for (const block of message.content) {
    if (block.type === "tool_use") {
      output.push({
        type: "function_call",
        call_id: block.id,
        name: block.name,
        arguments: JSON.stringify(block.input),
        status: "completed",
      });
    }
  }
  // Only for its warning about an unknown stop reason.
  finishReasonFor(message.stop_reason);
  const truncated = TRUNCATING_STOP_REASONS.has(message.stop_reason ?? "");
  return {
    id: message.id,
    object: "response",
    created_at: Date.now() / 1000,
    model: servedModel(message),
    output,
    // The OpenAI SDK adds this convenience field to every created response.
    output_text: refused ? "" : text,
    status: truncated ? "incomplete" : "completed",
    incomplete_details: truncated ? { reason: "max_output_tokens" } : null,
    error: null,
    parallel_tool_calls: true,
    tool_choice: "auto",
    tools: [],
    usage: convertResponseUsage(message),
  };
}
