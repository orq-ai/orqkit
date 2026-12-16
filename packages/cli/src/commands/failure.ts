import { BadParameter } from "@orq-ai/evaluatorq/cli";

/** Usage errors (RangeError, BadParameter included) exit 2 and runtime errors exit 1, as in the Python CLI. */
export function reportFailure(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof RangeError ? 2 : 1;
}

/** Run a command body the way the Python CLI's run_guarded does; ORQ_DEBUG rethrows for the stack. */
export async function guarded(
  body: () => Promise<number> | number,
): Promise<void> {
  try {
    const code = await body();
    if (code) process.exitCode = code;
  } catch (error) {
    if (error instanceof BadParameter) {
      console.error(error.render());
      process.exitCode = 2;
      return;
    }
    if (process.env.ORQ_DEBUG) throw error;
    console.error(
      `Error: ${error instanceof Error ? error.message : String(error)}`,
    );
    console.error(
      "Set ORQ_DEBUG=1 to see the full traceback; report at https://github.com/orq-ai/orqkit/issues",
    );
    process.exitCode = 1;
  }
}
