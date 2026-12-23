/** Usage errors (RangeError, BadParameter included) exit 2 and runtime errors exit 1, as in the Python CLI. */
export function reportFailure(error: unknown): void {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = error instanceof RangeError ? 2 : 1;
}
