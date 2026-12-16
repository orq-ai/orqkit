/**
 * Shared LLM call for generators that return a JSON list.
 *
 * Asks for a strict JSON schema response and raises instead of returning an
 * empty list, so a failed generation cannot pass as a run with nothing to test.
 */

import type OpenAI from "openai";
import { z } from "zod/v4";

import { extractJsonFromResponse } from "../../../common/extract-json.js";
import { resolveLLMMaxTokens } from "../defaults.js";
import { withTracedLLMCall } from "../tracing.js";
import { sendStrictThenLoose, toStrictSchema } from "../utils/strict-schema.js";

const TIMEOUT_MS = 300_000;

/** Raised when a generator cannot produce usable output. */
export class SimulationGenerationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SimulationGenerationError";
  }
}

/** A string with something other than whitespace in it. */
export const nonBlankString = z
  .string()
  .refine((value) => value.trim().length > 0, "must not be blank");

/** Output tokens for a list of `count` items, so a longer list is not cut off. */
export function tokenBudgetForItems(count: number, perItem: number): number {
  return Math.max(resolveLLMMaxTokens(), perItem * count);
}

export interface JsonListRequest<T> {
  client: OpenAI;
  model: string;
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
  purpose: string;
  /** Key the schema wraps the list under, since schemas need an object root. */
  listKey: string;
  itemSchema: z.ZodObject;
  /**
   * Checks and converts each returned item. The strict schema is not enforced
   * when a model rejects it, so every item goes through this one.
   */
  parseItem: z.ZodType<T>;
  /** Used in error messages, e.g. "PersonaGenerator". */
  label: string;
}

/**
 * Request a JSON list from the LLM.
 *
 * A 400 rejecting the strict schema retries once with the same schema without
 * strict; a second rejection is raised. A truncated response is never retried:
 * the same limit would truncate again.
 */
export async function requestJsonList<T>(
  request: JsonListRequest<T>,
): Promise<T[]> {
  const {
    client,
    model,
    system,
    user,
    temperature,
    maxTokens,
    purpose,
    listKey,
    itemSchema,
    parseItem,
    label,
  } = request;

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    { role: "user", content: user },
  ];

  const schema = toStrictSchema(z.object({ [listKey]: z.array(itemSchema) }));
  const response = await withTracedLLMCall(
    { model, temperature, maxTokens, purpose },
    messages,
    async ({ headers, record }) => {
      const res = await sendStrictThenLoose(label, (strict) =>
        client.chat.completions.create(
          {
            model,
            messages,
            temperature,
            max_tokens: maxTokens,
            response_format: {
              type: "json_schema",
              json_schema: { name: listKey, strict, schema },
            },
          },
          { headers, timeout: TIMEOUT_MS },
        ),
      );
      record(res);
      return res;
    },
  );

  const choice = response.choices[0];
  if (choice?.finish_reason === "length") {
    throw new SimulationGenerationError(
      `${label}: response truncated at max_tokens=${maxTokens}`,
    );
  }

  const refusal = choice?.message.refusal;
  if (refusal) {
    throw new SimulationGenerationError(`${label}: model refused: ${refusal}`);
  }

  const content = choice?.message.content;
  if (!content?.trim()) {
    throw new SimulationGenerationError(`${label}: empty response from LLM`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonFromResponse(content));
  } catch (err) {
    throw new SimulationGenerationError(
      `${label}: response was not valid JSON: ${content.slice(0, 200)}`,
      { cause: err },
    );
  }

  const list = Array.isArray(parsed)
    ? parsed
    : (parsed as Record<string, unknown> | null)?.[listKey];
  if (!Array.isArray(list)) {
    throw new SimulationGenerationError(
      `${label}: expected a JSON array or an object with '${listKey}'`,
    );
  }

  const items: T[] = [];
  list.forEach((item, i) => {
    const result = parseItem.safeParse(item);
    if (result.success) {
      items.push(result.data);
    } else {
      console.warn(
        `${label}: dropping item ${i}: ${describeIssues(item, result.error)}`,
      );
    }
  });
  if (items.length === 0) {
    throw new SimulationGenerationError(
      `${label}: LLM returned no usable ${listKey}`,
    );
  }
  return items;
}

function describeIssues(item: unknown, error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const value = issue.path.reduce<unknown>(
        (node, key) =>
          node !== null && typeof node === "object"
            ? (node as Record<PropertyKey, unknown>)[key]
            : undefined,
        item,
      );
      const where = issue.path.length > 0 ? issue.path.join(".") : "item";
      return `${where} ${issue.message} (got ${JSON.stringify(value)})`;
    })
    .join("; ");
}
