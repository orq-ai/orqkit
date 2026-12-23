import {
  sumStructuredUsage,
  warnUnreadConfigFields,
} from "../../../common/structured-output.js";

/**
 * First message generator using LLM.
 *
 * Generates contextually appropriate first messages based on persona and scenario.
 */

/**
 * First message generator using LLM.
 *
 * Generates contextually appropriate first messages based on persona and scenario.
 */

import type OpenAI from "openai";

import { executeResponse } from "../../../common/llm-call.js";
import {
  firstResponsesRefusal,
  responsesOutputText,
  responsesStopReason,
} from "../../../common/responses.js";
import {
  isRetryableError,
  withoutClientRetries,
  withRetry,
} from "../../../common/retry.js";
import type { LLMCallConfig, Usage } from "../../../contracts.js";
import { createRouterClient } from "../client.js";
import { resolveSimLlmConfig, simRoleConfig } from "../config.js";
import { resolveLLMMaxTokens } from "../defaults.js";
import { recordLLMInput, withLLMSpan, withSimulationSpan } from "../tracing.js";
import type { Persona, Scenario } from "../types.js";
import {
  buildPersonaSystemPrompt,
  buildScenarioUserContext,
} from "../utils/prompt-builders.js";
import { SimulationGenerationError } from "./structured-call.js";

// Temperature setting for message generation

const TIMEOUT_MS = 60_000;

// Attempts for a reply with no usable text.
const CONTENT_ATTEMPTS = 3;

export class FirstMessageGenerationError extends SimulationGenerationError {
  override name = "FirstMessageGenerationError";
}

/**
 * True when one pair can be dropped: unusable output or a transient provider
 * failure. Auth and request errors would hit every pair, so they abort the batch.
 */
export function isRecoverableFirstMessageFailure(err: unknown): boolean {
  return err instanceof SimulationGenerationError || isRetryableError(err);
}

const FIRST_MESSAGE_PROMPT = `You are generating the authentic first message a user would type to a support agent.

## Your Task
Create a realistic opening message that sounds like an ACTUAL customer, not a script.

## Guidelines

### Voice Matching (based on persona traits):
- **Communication style "terse"**: Short sentences, minimal pleasantries, gets straight to the point
- **Communication style "verbose"**: Detailed explanations, context, multiple sentences
- **Communication style "formal"**: Professional language, complete sentences, "Dear", "Sincerely"
- **Communication style "casual"**: Contractions, slang, emojis if appropriate, friendly tone

- **Low patience (0-0.3)**: Frustrated tone, urgency indicators ("I've been waiting", "This is ridiculous")
- **High patience (0.7-1.0)**: Calm, understanding, may apologize for bothering

- **Low politeness (0-0.3)**: Direct, potentially demanding, no pleasantries
- **High politeness (0.7-1.0)**: "Please", "Thank you", "I appreciate your help"

- **Low technical level (0-0.3)**: Simple language, may describe problems in non-technical terms
- **High technical level (0.7-1.0)**: Technical terminology, specific error codes, detailed descriptions

### Emotional States:
- **Frustrated**: Caps for emphasis, exclamation marks, expressions of disappointment
- **Confused**: Questions, uncertainty ("I'm not sure if...", "Am I doing something wrong?")
- **Urgent**: Time pressure mentioned, immediate action requested
- **Happy**: Positive tone, compliments, appreciation
- **Neutral**: Matter-of-fact, balanced

### Message Length:
- Keep messages 50-200 characters for "terse" style
- Allow 150-400 characters for "verbose" style
- Target 80-250 characters for "casual" or "formal"

### DO:
- Include specific details from the scenario context
- Sound like a real person typing quickly (minor imperfections are OK)
- Match the emotional intensity to the starting_emotion

### DON'T:
- Start with "Dear Support" unless formal style with high politeness
- Be overly long unless verbose style
- Use robotic language ("I am writing to inquire about...")

Return ONLY the message text. No quotes, no explanations, no labels.`;

/**
 * Configuration for FirstMessageGenerator.
 */
export interface FirstMessageGeneratorConfig {
  llmConfig?: LLMCallConfig;
  model?: string;
  client?: OpenAI;
  apiKey?: string;
  /** Receives progress messages; silent when omitted. */
  log?: (message: string) => void;
}

/**
 * Generates first messages for simulations.
 *
 * Creates contextually appropriate opening messages based on
 * persona characteristics and scenario context.
 */
export class FirstMessageGenerator {
  private model: string;
  private usage: Usage | null = null;

  getUsage(): Usage | null {
    return this.usage;
  }
  private readonly llmConfig: LLMCallConfig;
  private client: OpenAI;

  private readonly log: (message: string) => void;

  constructor(config?: FirstMessageGeneratorConfig) {
    this.log = config?.log ?? (() => {});
    this.llmConfig = simRoleConfig(
      resolveSimLlmConfig(config ?? {}, "FirstMessageGenerator"),
      "sim.generator",
    );
    warnUnreadConfigFields(
      this.llmConfig,
      [
        "model",
        "client",
        "temperature",
        "timeoutMs",
        "reasoningEffort",
        "extraKwargs",
        "extraBody",
      ],
      { caller: "FirstMessageGenerator" },
    );
    this.model = this.llmConfig.model;
    this.client = withoutClientRetries(
      (this.llmConfig.client as OpenAI) ?? createRouterClient(config?.apiKey),
    );
  }

  /**
   * Generate a first message for a simulation.
   *
   * Uses the Persona's toSystemPrompt() and Scenario's toUserContext()
   * methods to build the context for generation.
   *
   * @param persona - User persona
   * @param scenario - Scenario context
   * @returns Generated first message string
   * @throws {SimulationGenerationError} If the LLM returns no usable message
   *   after retrying, or truncates it. There is no canned fallback: the caller
   *   fails that datapoint instead.
   */
  async generate(
    persona: Persona,
    scenario: Scenario,
    signal?: AbortSignal,
  ): Promise<string> {
    return withSimulationSpan(
      "orq.simulation.first_message_generation",
      {
        "orq.simulation.persona": persona.name,
        "orq.simulation.scenario": scenario.name,
        "orq.simulation.model": this.model,
      },
      async (_span) => {
        const personaContext = buildPersonaSystemPrompt(persona);
        const scenarioContext = buildScenarioUserContext(scenario);

        const userPrompt = `PERSONA:
${personaContext}

SCENARIO:
${scenarioContext}

Generate the FIRST message this user would send to start the conversation.
The message should immediately convey their goal and emotional state.
Keep it natural - this is how they would actually open a conversation.`;

        const llmMessages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] =
          [
            { role: "system", content: FIRST_MESSAGE_PROMPT },
            { role: "user", content: userPrompt },
          ];

        const maxTokens = resolveLLMMaxTokens();
        for (let attempt = 1; attempt <= CONTENT_ATTEMPTS; attempt++) {
          const response = await withLLMSpan(
            {
              model: this.model,
              operation: "responses",
              temperature: this.llmConfig.temperature ?? undefined,
              maxTokens,
              purpose: "first_message",
            },
            async (llmSpan) => {
              recordLLMInput(
                llmSpan,
                llmMessages.map((m) => ({
                  role: m.role,
                  content: typeof m.content === "string" ? m.content : "",
                })),
              );

              const { response, usage } = await withRetry(
                () =>
                  executeResponse({
                    client: this.client,
                    model: this.model,
                    messages: llmMessages,
                    span: llmSpan,
                    timeoutMs: this.llmConfig.resolveTimeoutMs(TIMEOUT_MS),
                    maxOutputTokens: maxTokens,
                    ...this.llmConfig.setValues(
                      "temperature",
                      "reasoningEffort",
                      "extraBody",
                      "extraKwargs",
                    ),
                    signal,
                  }),
                { label: "FirstMessageGenerator.generate", signal },
              );
              this.usage = sumStructuredUsage([this.usage, usage]);
              const res = response;
              return res;
            },
          );

          if (responsesStopReason(response) === "length") {
            // The same limit would truncate again, so this is not retried.
            throw new FirstMessageGenerationError(
              `FirstMessageGenerator: response truncated at max_tokens=${maxTokens}`,
            );
          }

          const message = responsesOutputText(response)
            .trim()
            .replace(/^["']|["']$/g, "");
          if (firstResponsesRefusal(response) === null && message) {
            this.log(
              `Generated first message: ${message.substring(0, 100)}...`,
            );
            return message;
          }
          console.warn(
            `FirstMessageGenerator: empty message on attempt ${attempt} of ${CONTENT_ATTEMPTS}`,
          );
        }

        throw new FirstMessageGenerationError(
          `FirstMessageGenerator: empty message for persona '${persona.name}' and scenario '${scenario.name}'`,
        );
      },
    );
  }
}
