/**
 * Shared defaults for the simulation integration.
 */

/** Model used for the user simulator, judge and generators. */
export const DEFAULT_SIMULATION_MODEL = "openai/gpt-6-luna";

/** The simulation model: EVALUATORQ_FAST_MODEL, as in Python's fast role, or the default. */
export function resolveSimulationModel(): string {
  return process.env.EVALUATORQ_FAST_MODEL?.trim() || DEFAULT_SIMULATION_MODEL;
}

const DEFAULT_LLM_MAX_TOKENS = 10_000;

const warnedLLMMaxTokens = new Set<string>();

/**
 * Output tokens for one simulation LLM call, and the floor for generator calls.
 * Reasoning models spend these before they answer, so a small budget ends the
 * call with no answer at all.
 */
export function resolveLLMMaxTokens(): number {
  const raw = process.env.EVALUATORQ_LLM_MAX_TOKENS;
  if (raw === undefined) {
    return DEFAULT_LLM_MAX_TOKENS;
  }
  const value = /^\d+$/.test(raw.trim()) ? Number(raw) : 0;
  if (Number.isSafeInteger(value) && value >= 1) {
    return value;
  }
  if (!warnedLLMMaxTokens.has(raw)) {
    warnedLLMMaxTokens.add(raw);
    console.warn(
      `EVALUATORQ_LLM_MAX_TOKENS must be a positive integer, got "${raw}"; using ${DEFAULT_LLM_MAX_TOKENS}.`,
    );
  }
  return DEFAULT_LLM_MAX_TOKENS;
}
