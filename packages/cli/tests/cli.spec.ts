import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const entry = new URL("../src/bin/cli.ts", import.meta.url).pathname;
let home: string;

const orq = (...args: string[]) =>
  spawnSync(process.execPath, ["--conditions=development", entry, ...args], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", HOME: home, CODEX_HOME: home },
  });

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "orq-cli-"));
  await mkdir(join(home, "sessions"));
  await writeFile(
    join(home, "sessions", "rollout-wired.jsonl"),
    [
      { type: "session_meta", payload: { id: "wired" } },
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "find the flaky test" }],
        },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join("\n"),
  );
});

afterAll(() => rm(home, { recursive: true, force: true }));

test("agent-sessions passes its filters through and prints JSON", () => {
  const run = orq(
    "agent-sessions",
    "--source",
    "codex",
    "--text",
    "flaky",
    "--json",
  );
  expect(run.status).toBe(0);
  const listed = JSON.parse(run.stdout) as { session_id: string }[];
  expect(listed.map((row) => row.session_id)).toEqual(["wired"]);
  const missed = orq(
    "agent-sessions",
    "--source",
    "codex",
    "--text",
    "absent",
    "--json",
  );
  expect(JSON.parse(missed.stdout)).toEqual([]);
});

test.each([
  [["agent-sessions", "--from", "2026-13-01"], "invalid session date"],
  [["insights", "--source", "codex"], "session filters require --sessions"],
  [
    ["insights", "--query", "a", "--from-finder", "f.json"],
    "mutually exclusive",
  ],
])("usage errors exit 2: %p", (args, message) => {
  const run = orq(...args);
  expect(run.status).toBe(2);
  expect(run.stderr).toContain(message);
});

test("dashboard usage errors exit 2 while other commands keep Commander's 1", () => {
  const help = orq("dashboard", "--help");
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("Launch the dashboard");
  expect(orq("dashboard", "--port", "x").status).toBe(2);
  expect(orq("find", "--no-such-flag", "q").status).toBe(1);
});

test.each([[["redteam", "run"]], [["sim", "simulate"]], [["sim", "run"]]])(
  "bare %p prints its help and exits 2",
  (args) => {
    const run = orq(...args);
    expect(run.status).toBe(2);
    expect(run.stdout).toContain(`Usage: orq ${args.join(" ")}`);
  },
);

test("coding-agent build-image reports a missing container CLI as a usage error", () => {
  const run = orq(
    "coding-agent",
    "build-image",
    "--binary",
    "no-such-container-cli",
  );
  expect(run.status).toBe(2);
  expect(run.stderr).toContain(
    "Error: Invalid value for '--binary': 'no-such-container-cli' not found on PATH",
  );
});
