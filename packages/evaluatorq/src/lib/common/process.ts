import { type ChildProcess, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";

export function isRelativeTo(path: string, root: string): boolean {
  return (
    path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)
  );
}

export function resolveLoose(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(resolveLoose(parent), basename(path));
  }
}

function killChild(child: ChildProcess): void {
  try {
    child.kill("SIGKILL");
  } catch {}
}

/**
 * Kill a detached child's process group, or its process tree with taskkill on Windows, where this is
 * best effort and not tested live. When the tree kill fails it kills the child alone and says why.
 */
export function killTree(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const pid = child.pid;
  if (pid === undefined) return null;
  if (platform === "win32") {
    const result = spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    if (!result.error && result.status === 0) return null;
    killChild(child);
    return result.error
      ? `taskkill could not end process tree ${pid}: ${result.error.message}`
      : `taskkill exited ${result.status} for process tree ${pid}: ${(result.stderr || result.stdout || "").trim().slice(0, 500)}`;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") killChild(child);
  }
  return null;
}

type ExitStep = (reason: string, options: { maxCleanupS?: number }) => void;

const cleanups = new Set<() => void>();
const exitSteps: ExitStep[] = [];
const installed = { exit: false, signals: false };

/** Seams tests replace: hook installation and the signals cleanup listens for. */
export const processHooks = {
  install: (): void => installExitHooks(),
  signals: (): NodeJS.Signals[] =>
    process.platform === "win32"
      ? ["SIGINT", "SIGTERM"]
      : ["SIGINT", "SIGTERM", "SIGHUP"],
};

/** Run `cleanup` once when the process exits or is signalled; the returned function forgets it. */
export function registerProcessCleanup(cleanup: () => void): () => void {
  cleanups.add(cleanup);
  processHooks.install();
  return () => {
    cleanups.delete(cleanup);
  };
}

/** Add a step that runs after the registered cleanups on every exit path. */
export function onProcessExit(step: ExitStep): void {
  exitSteps.push(step);
}

/** Run registered cleanups, then exit steps; one failing cleanup does not skip the others. */
export function runExitCleanups(
  reason: string,
  options: { maxCleanupS?: number } = {},
): void {
  for (const cleanup of [...cleanups]) {
    cleanups.delete(cleanup);
    try {
      cleanup();
    } catch (error) {
      console.warn(`Process cleanup failed: ${String(error)}`);
    }
  }
  for (const step of exitSteps) step(reason, options);
}

/**
 * A signal handler that cleans up, then chains to `previous` or, when nothing
 * else listens for the signal, restores the default action and re-raises it.
 */
export function makeSignalHandler(
  previous?: (signal: NodeJS.Signals) => void,
): (signal: NodeJS.Signals) => void {
  const handler = (signal: NodeJS.Signals): void => {
    runExitCleanups(signal, { maxCleanupS: 5 });
    if (previous) {
      previous(signal);
      return;
    }
    if (process.listenerCount(signal) <= 1) {
      process.removeListener(signal, handler);
      process.kill(process.pid, signal);
    }
  };
  return handler;
}

/** Install exit cleanup and termination signal hooks once. */
export function installExitHooks(): void {
  if (!installed.exit) {
    installed.exit = true;
    process.once("exit", () => runExitCleanups("atexit"));
  }
  if (!installed.signals) {
    installed.signals = true;
    for (const signal of processHooks.signals())
      process.on(signal, makeSignalHandler());
  }
}
