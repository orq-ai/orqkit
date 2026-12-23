export const ISSUES_URL = "https://github.com/orq-ai/orqkit/issues";

export function reportUnexpectedError(error: unknown): never {
  if (process.env.EQ_DEBUG) throw error;
  console.error(
    `Error: ${error instanceof Error ? error.message : String(error)}`,
  );
  console.error(
    `Set EQ_DEBUG=1 to see the full stack trace; report at ${ISSUES_URL}`,
  );
  process.exit(1);
}
