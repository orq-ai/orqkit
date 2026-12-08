import type { DashboardArguments } from "@orq-ai/evaluatorq/dashboard";

export async function runDashboard(
  paths: string[],
  options: Omit<DashboardArguments, "paths"> & { browser?: boolean },
): Promise<void> {
  // Python keeps debug logs hidden by default; Bun prints console.debug always.
  if (!process.env.ORQ_DEBUG) console.debug = () => {};
  try {
    const { executeDashboard } = await import("@orq-ai/evaluatorq/dashboard");
    const { browser, ...rest } = options;
    const code = await executeDashboard(
      { ...rest, paths, noBrowser: browser === false },
      { print: (message: string) => console.log(message) },
    );
    if (code) process.exitCode = code;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
