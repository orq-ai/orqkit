// The schema commands derive their output from the zod validators; this checks the result
// against field facts generated from the pinned Python models (fixtures/python_cli_schemas.py).
import { describe, expect, test } from "bun:test";

import { executeSimSchema } from "../../src/lib/integrations/simulation/cli.js";
import { executeRedteamSchema } from "../../src/lib/redteam/cli.js";
import python from "./fixtures/python-cli-schema-fields.json" with {
  type: "json",
};

type Fields = (typeof python)[keyof typeof python];
type Schema = {
  title: string;
  additionalProperties?: boolean;
  required?: string[];
  properties: Record<string, { default?: unknown; minimum?: number }>;
};

// Python's deprecated config aliases, which the TS CLI does not accept.
const DROPPED_ALIASES = new Set([
  "evaluation_name",
  "evaluation_description",
  "orq_results_path",
  "exit_on_failure",
  "report",
]);

function printed(run: (print: (line: string) => void) => void): Schema {
  const out: string[] = [];
  run((line) => out.push(line));
  return JSON.parse(out.join("\n")) as Schema;
}

const cases: [keyof typeof python, Schema][] = [
  ["RedTeamCliConfig", printed((print) => executeRedteamSchema({}, { print }))],
  [
    "RedTeamReport",
    printed((print) => executeRedteamSchema({ output: true }, { print })),
  ],
  ["SimulateCliConfig", printed((print) => executeSimSchema({}, { print }))],
  [
    "GenerateAndSimulateCliConfig",
    printed((print) => executeSimSchema({ command: "run" }, { print })),
  ],
  [
    "SimulationRun",
    printed((print) => executeSimSchema({ output: true }, { print })),
  ],
];

describe("schema commands match the pinned Python models", () => {
  for (const [name, schema] of cases) {
    const py: Fields = python[name];
    test(`${name} has Python's fields`, () => {
      expect(schema.title).toBe(py.title);
      expect(Object.keys(schema.properties).sort()).toEqual(
        py.properties.filter((key) => !DROPPED_ALIASES.has(key)),
      );
    });

    test(`${name} has Python's defaults and required fields`, () => {
      for (const [key, value] of Object.entries(py.defaults)) {
        if (DROPPED_ALIASES.has(key)) continue;
        expect([key, schema.properties[key]?.default]).toEqual([key, value]);
      }
      expect((schema.required ?? []).sort()).toEqual(py.required);
    });

    if (name.endsWith("Config"))
      test(`${name} rejects unknown keys like Python`, () => {
        expect(schema.additionalProperties).toBe(py.additionalProperties);
      });
  }

  test("numeric bounds survive the derivation", () => {
    const simulate = cases[2]?.[1] as Schema;
    const bound = (key: string) => {
      const property = simulate.properties[key] as {
        minimum?: number;
        exclusiveMinimum?: number;
        anyOf?: { minimum?: number; exclusiveMinimum?: number }[];
      };
      const node =
        property.anyOf?.find(
          (item) => "minimum" in item || "exclusiveMinimum" in item,
        ) ?? property;
      return node.minimum ?? node.exclusiveMinimum;
    };
    expect(bound("max_turns")).toBe(1);
    expect(bound("target_agent_timeout_ms")).toBe(0);
    expect(bound("max_target_retries")).toBe(0);
    expect(bound("max_tool_result_chars")).toBe(0);
  });
});
