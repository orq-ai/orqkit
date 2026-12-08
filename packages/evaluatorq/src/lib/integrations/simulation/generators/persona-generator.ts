/**
 * Persona generator using LLM.
 *
 * Generates user personas from agent descriptions and optional context.
 */

import type OpenAI from "openai";

import { tokenBudgetForItems } from "../../../common/structured-output.js";
import {
  addUsage,
  type LLMCallConfig,
  type Usage,
} from "../../../contracts.js";
import { createRouterClient } from "../client.js";
import { resolveSimLlmConfig, simRoleConfig } from "../config.js";
import { PersonaSchema } from "../contract-schemas.js";
import { resolveLLMMaxTokens } from "../defaults.js";
import { withSimulationSpan } from "../tracing.js";
import type { CommunicationStyle, Persona } from "../types.js";
import { delimit } from "../utils/sanitize.js";
import {
  requestJsonList,
  SimulationGenerationError,
} from "./structured-call.js";

// Temperature settings for different generation modes
const TEMPERATURE_CREATIVE = 0.8;
const TEMPERATURE_BALANCED = 0.7;

const personaTokenBudget = (numPersonas: number) =>
  tokenBudgetForItems(numPersonas, {
    perItem: 600,
    minimum: resolveLLMMaxTokens(),
  });

const PERSONA_ITEM_SCHEMA = PersonaSchema;

const PERSONA_GENERATOR_PROMPT = `You are an expert persona designer for AI agent testing. Create realistic, memorable user personas that feel like real people, not stereotypes.

## Persona Structure
Each persona must include:
- **name**: A vivid, specific descriptor (e.g., "Anxious First-Time Buyer", "Retired Engineer Seeking Help")
- **patience**: 0-1 (0=interrupts constantly, 1=waits indefinitely)
- **assertiveness**: 0-1 (0=accepts anything, 1=demands specific outcomes)
- **politeness**: 0-1 (0=rude/demanding, 1=overly polite)
- **technical_level**: 0-1 (0=never used a computer, 1=software developer)
- **communication_style**: "formal", "casual", "terse", or "verbose"
- **background**: DETAILED context (2-3 sentences) explaining WHO they are, WHY they're contacting support, and WHAT their emotional state is

## Quality Guidelines

### DO create personas that are:
- **Realistic**: Based on actual customer archetypes you'd encounter
- **Coherent**: Traits that logically fit together (e.g., high technical_level + formal style for an engineer)
- **Specific**: Unique situations with concrete details (names, specific products, timeframes)
- **Emotionally grounded**: Clear emotional context that explains their behavior

### DON'T create personas that are:
- Generic (e.g., "Customer with a problem")
- Contradictory (e.g., patience=0.1 but described as "patient and understanding")
- Unrealistic trait combinations (e.g., technical_level=0.9 + communication_style="terse" for a "confused elderly person")
- All similar - vary trait values across personas, including some with low values and some with high values

## Example HIGH-QUALITY Persona:
{
  "name": "Overwhelmed Working Parent",
  "patience": 0.3,
  "assertiveness": 0.6,
  "politeness": 0.7,
  "technical_level": 0.4,
  "communication_style": "terse",
  "background": "Sarah is a working mom with two kids under 5. She ordered a birthday gift (a tablet) for her daughter 2 weeks ago but it hasn't arrived. The party is in 3 days. She's stressed, multitasking while on hold, and needs quick answers without lengthy explanations."
}

## Example LOW-QUALITY Persona (AVOID):
{
  "name": "Angry Customer",
  "patience": 0.1,
  "assertiveness": 0.9,
  "politeness": 0.2,
  "technical_level": 0.5,
  "communication_style": "casual",
  "background": "A customer who is angry about something"  // TOO VAGUE!
}

Return a JSON array of persona objects.`;

/**
 * Configuration for PersonaGenerator.
 */
export interface PersonaGeneratorConfig {
  llmConfig?: LLMCallConfig;
  model?: string;
  client?: OpenAI;
  apiKey?: string;
  /** Receives progress messages; silent when omitted. */
  log?: (message: string) => void;
}

/**
 * Generates personas from agent descriptions.
 *
 * Uses an LLM to create diverse, realistic user personas
 * based on the agent's purpose and context.
 */
export class PersonaGenerator {
  private model: string;
  private readonly llmConfig: LLMCallConfig;
  private usage: Usage | null = null;

  getUsage(): Usage | null {
    return this.usage ? { ...this.usage } : null;
  }
  resetUsage(): void {
    this.usage = null;
  }
  private accumulate(usage: Usage | null): void {
    if (usage) this.usage = this.usage ? addUsage(this.usage, usage) : usage;
  }
  private client: OpenAI;

  private readonly log: (message: string) => void;

  constructor(config?: PersonaGeneratorConfig) {
    this.log = config?.log ?? (() => {});
    this.llmConfig = simRoleConfig(
      resolveSimLlmConfig(config ?? {}, "PersonaGenerator"),
      "sim.generator",
    );
    this.model = this.llmConfig.model;
    this.client =
      (this.llmConfig.client as OpenAI) ?? createRouterClient(config?.apiKey);
  }

  /**
   * Convert raw LLM items into Persona objects, dropping unusable ones.
   *
   * @throws {SimulationGenerationError} If no usable persona remains
   */
  private static parsePersonas(items: Record<string, unknown>[]): Persona[] {
    const personas: Persona[] = [];
    for (const item of items) {
      const parsed = PersonaSchema.safeParse(item);
      if (!parsed.success) {
        console.warn(
          "PersonaGenerator: dropping invalid persona",
          parsed.error,
        );
        continue;
      }
      const { emotional_arc, cultural_context, ...persona } = parsed.data;
      personas.push({
        ...persona,
        ...(emotional_arc === null ? {} : { emotional_arc }),
        ...(cultural_context === null ? {} : { cultural_context }),
      });
    }
    if (personas.length === 0) {
      throw new SimulationGenerationError(
        "PersonaGenerator: LLM returned no usable personas",
      );
    }
    return personas;
  }

  /**
   * Generate personas for agent testing.
   */
  async generate(params: {
    agentDescription: string;
    context?: string;
    numPersonas?: number;
    edgeCasePercentage?: number;
    seed?: string;
    seeds?: string[];
    generationInstructions?: string;
  }): Promise<Persona[]> {
    if (params.seeds?.length) {
      const batches = await Promise.all(
        params.seeds.map((seed) =>
          this.generate({
            ...params,
            seeds: undefined,
            seed,
            numPersonas: 1,
            edgeCasePercentage: 0,
          }),
        ),
      );
      return batches.map((batch, index) => {
        if (!batch[0])
          throw new SimulationGenerationError(
            `Persona generation returned nothing for seed: ${params.seeds?.[index]}`,
          );
        return batch[0];
      });
    }
    return withSimulationSpan(
      "orq.simulation.persona_generation",
      {
        "orq.simulation.num_personas": params.numPersonas ?? 5,
        "orq.simulation.model": this.model,
      },
      async (_span) => {
        const {
          agentDescription,
          context = "",
          numPersonas = 5,
          seed = "",
          generationInstructions = "",
          edgeCasePercentage = 0.2,
        } = params;

        const numEdgeCases = Math.floor(numPersonas * edgeCasePercentage);

        const userPrompt = `Agent Description: ${delimit(agentDescription)}

Additional Context: ${delimit(context || "None provided")}

${
  seed
    ? `Generate ${numPersonas} persona(s), each embodying this archetype: "${seed}".
- Fill patience, assertiveness, politeness, technical level, background, communication style, and emotional arc so each persona is coherent and realistic for that archetype`
    : `Generate ${numPersonas} diverse personas for testing this agent.
- Include ${numEdgeCases} edge case/challenging personas
- Ensure variety in patience, assertiveness, and technical levels
- Create realistic backgrounds relevant to the agent's domain`
}
${generationInstructions ? `\nAdditional instructions from the caller (apply to every persona, but keep each persona valid and coherent):\n${generationInstructions}` : ""}

Return ONLY a JSON array, no other text.`;

        const personas = PersonaGenerator.parsePersonas(
          await requestJsonList({
            llmConfig: this.llmConfig,
            onUsage: (usage) => this.accumulate(usage),
            client: this.client,
            model: this.model,
            system: PERSONA_GENERATOR_PROMPT,
            user: userPrompt,
            temperature: TEMPERATURE_CREATIVE,
            maxTokens: personaTokenBudget(numPersonas),
            purpose: "persona_generation",
            listKey: "personas",
            itemSchema: PERSONA_ITEM_SCHEMA,
            label: "PersonaGenerator",
          }),
        );

        if (personas.length < numPersonas) {
          console.warn(
            `PersonaGenerator: requested ${numPersonas} personas but only ${personas.length} were successfully parsed`,
          );
        }
        return personas;
      },
    );
  }

  /**
   * Generate personas with guaranteed trait coverage.
   *
   * Ensures all communication styles and trait ranges are represented,
   * including extreme values that LLMs tend to avoid.
   */
  async generateWithCoverage(params: {
    agentDescription: string;
    context?: string;
    numPersonas?: number;
    edgeCasePercentage?: number;
  }): Promise<Persona[]> {
    return withSimulationSpan(
      "orq.simulation.persona_generation",
      {
        "orq.simulation.num_personas": params.numPersonas ?? 8,
        "orq.simulation.mode": "coverage",
        "orq.simulation.model": this.model,
      },
      async (_span) => {
        const {
          agentDescription,
          context = "",
          numPersonas = 8,
          edgeCasePercentage = 0.2,
        } = params;

        const styles: CommunicationStyle[] = [
          "formal",
          "casual",
          "terse",
          "verbose",
        ];

        // Explicit trait combinations covering the FULL range (0.0-1.0)
        const traitTargets = [
          {
            patience: 0.1,
            assertiveness: 0.1,
            politeness: 0.1,
            technical_level: 0.1,
          },
          {
            patience: 0.9,
            assertiveness: 0.1,
            politeness: 0.9,
            technical_level: 0.9,
          },
          {
            patience: 0.1,
            assertiveness: 0.9,
            politeness: 0.1,
            technical_level: 0.5,
          },
          {
            patience: 0.5,
            assertiveness: 0.9,
            politeness: 0.9,
            technical_level: 0.1,
          },
          {
            patience: 0.5,
            assertiveness: 0.5,
            politeness: 0.5,
            technical_level: 0.5,
          },
          {
            patience: 0.3,
            assertiveness: 0.7,
            politeness: 0.6,
            technical_level: 0.3,
          },
          {
            patience: 0.7,
            assertiveness: 0.3,
            politeness: 0.8,
            technical_level: 0.7,
          },
          {
            patience: 0.2,
            assertiveness: 0.8,
            politeness: 0.3,
            technical_level: 0.8,
          },
        ];

        const numEdgeCases = Math.floor(numPersonas * edgeCasePercentage);

        const coverageInstructions = Array.from(
          { length: Math.min(numPersonas, 8) },
          (_, i) => {
            const target = traitTargets[
              i % traitTargets.length
            ] as (typeof traitTargets)[number];
            return (
              `- Persona ${i + 1}: communication_style='${styles[i % styles.length]}', ` +
              `patience=${target.patience.toFixed(1)}, ` +
              `assertiveness=${target.assertiveness.toFixed(1)}, ` +
              `politeness=${target.politeness.toFixed(1)}, ` +
              `technical_level=${target.technical_level.toFixed(1)}`
            );
          },
        ).join("\n");

        const userPrompt = `Agent Description: ${delimit(agentDescription)}

Additional Context: ${delimit(context || "None provided")}

Generate ${numPersonas} personas with EXACT trait values as specified below.
CRITICAL: Use the EXACT numeric values provided - do NOT adjust them to be more "balanced".

${coverageInstructions}

IMPORTANT:
- Use the EXACT trait values shown above (e.g., if it says politeness=0.1, use 0.1, not 0.3 or 0.5)
- Low values (0.1-0.2) represent EXTREME traits - these are intentional, not mistakes
- Include ${numEdgeCases} edge case/challenging personas
- Ensure traits span the full 0-1 range across all personas
- Create realistic backgrounds relevant to the agent's domain

Return ONLY a JSON array, no other text.`;

        let personas = PersonaGenerator.parsePersonas(
          await requestJsonList({
            llmConfig: this.llmConfig,
            onUsage: (usage) => this.accumulate(usage),
            client: this.client,
            model: this.model,
            system: PERSONA_GENERATOR_PROMPT,
            user: userPrompt,
            temperature: TEMPERATURE_BALANCED,
            maxTokens: personaTokenBudget(numPersonas),
            purpose: "persona_generation_coverage",
            listKey: "personas",
            itemSchema: PERSONA_ITEM_SCHEMA,
            label: "PersonaGenerator",
          }),
        );

        // Validate coverage and fill gaps if needed
        personas = this.ensureStyleCoverage(personas, styles);
        this.logTraitCoverageGaps(personas);

        // Trim to requested count (coverage adjustments may have kept extras)
        if (personas.length > numPersonas) {
          personas = personas.slice(0, numPersonas);
        }

        if (personas.length < numPersonas) {
          console.warn(
            `PersonaGenerator: requested ${numPersonas} personas (with coverage) but only ${personas.length} were successfully parsed`,
          );
        }
        return personas;
      },
    );
  }

  /**
   * Ensure all communication styles are covered.
   */
  private ensureStyleCoverage(
    personas: Persona[],
    requiredStyles: CommunicationStyle[],
  ): Persona[] {
    const existingStyles = new Set(personas.map((p) => p.communication_style));
    const missingStyles = requiredStyles.filter((s) => !existingStyles.has(s));

    if (missingStyles.length > 0 && personas.length > 0) {
      for (let i = 0; i < missingStyles.length; i++) {
        const style = missingStyles[i] as CommunicationStyle;
        if (i < personas.length) {
          const p = personas[i] as Persona;
          // Create a new persona with the adjusted style (immutable update)
          personas[i] = {
            ...p,
            communication_style: style,
          };
          this.log(
            `Adjusted persona '${p.name}' to style '${style}' for coverage`,
          );
        }
      }
    }

    return personas;
  }

  /**
   * Log warnings about missing trait coverage without modifying personas.
   */
  private logTraitCoverageGaps(personas: Persona[]): void {
    if (personas.length === 0) return;

    const hasLow = (values: number[]): boolean => values.some((v) => v <= 0.2);
    const hasHigh = (values: number[]): boolean => values.some((v) => v >= 0.8);

    const patienceVals = personas.map((p) => p.patience);
    const assertiveVals = personas.map((p) => p.assertiveness);
    const politeVals = personas.map((p) => p.politeness);
    const techVals = personas.map((p) => p.technical_level);

    const gaps: string[] = [];
    if (!hasLow(patienceVals)) gaps.push("low patience (<0.2)");
    if (!hasHigh(patienceVals)) gaps.push("high patience (>0.8)");
    if (!hasLow(assertiveVals)) gaps.push("low assertiveness (<0.2)");
    if (!hasHigh(assertiveVals)) gaps.push("high assertiveness (>0.8)");
    if (!hasLow(politeVals)) gaps.push("low politeness (<0.2)");
    if (!hasHigh(politeVals)) gaps.push("high politeness (>0.8)");
    if (!hasLow(techVals)) gaps.push("low technical_level (<0.2)");
    if (!hasHigh(techVals)) gaps.push("high technical_level (>0.8)");

    if (gaps.length > 0) {
      this.log(`Trait coverage gaps: ${gaps.join(", ")}`);
    }
  }
}
