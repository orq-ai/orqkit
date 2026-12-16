import type { TokenUsage } from "../types.js";

/** Add `more` onto `into` in place. */
export function addUsage(into: TokenUsage, more: TokenUsage): void {
  into.prompt_tokens += more.prompt_tokens;
  into.completion_tokens += more.completion_tokens;
  into.total_tokens += more.total_tokens;
}
