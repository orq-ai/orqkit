import {
  executeSessions,
  type SessionArguments,
} from "@orq-ai/evaluatorq/local-sessions";

import { reportFailure } from "./failure.js";

export async function runSessions(options: SessionArguments): Promise<void> {
  try {
    const code = await executeSessions(options, {
      print: (message) => console.log(message),
      warn: (message) => console.error(message),
    });
    if (code) process.exitCode = code;
  } catch (error) {
    reportFailure(error);
  }
}
