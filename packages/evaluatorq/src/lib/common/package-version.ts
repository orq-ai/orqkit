import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// src/lib/common and dist/lib/common both sit three levels below the package root.
export const PACKAGE_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

/** This package's version from its package.json, or null when it cannot be read. */
export function packageVersion(): string | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof parsed.version === "string") return parsed.version;
  } catch (error) {
    console.warn(`Could not read the evaluatorq package version: ${error}`);
  }
  return null;
}
