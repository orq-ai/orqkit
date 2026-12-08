import {
  executeInsights,
  type InsightsCommandArguments,
} from "@orq-ai/evaluatorq/insights";

import { reportFailure } from "./failure.js";

export async function runInsights(
  options: InsightsCommandArguments,
): Promise<void> {
  try {
    const code = await executeInsights(options, {
      print: (message) => console.log(message),
    });
    if (code) process.exitCode = code;
  } catch (error) {
    reportFailure(error);
  }
}
