import { describe, expect, it } from "bun:test";
import { inspect } from "node:util";

import {
  buildOrqClient,
  DashboardAuth,
  resolveDashboardAuth,
} from "../../../src/lib/dashboard/auth.js";
import type { DashboardSettings } from "../../../src/lib/trace-finder/settings.js";

const profile = {
  name: "dev",
  apiKey: "sk-test",
  server: "https://my.orq.ai/",
  active: true,
};
const settings = (k: Partial<DashboardSettings>) => k as DashboardSettings;

describe("dashboard auth", () => {
  it("environment credentials ignore a proxy-only ROUTER_BASE_URL", async () => {
    const saved = {
      ORQ_BASE_URL: process.env.ORQ_BASE_URL,
      ROUTER_BASE_URL: process.env.ROUTER_BASE_URL,
    };
    delete process.env.ORQ_BASE_URL;
    process.env.ROUTER_BASE_URL = "https://proxy.example/custom";
    try {
      expect(
        (await resolveDashboardAuth(settings({ orqAuthMethod: "environment" })))
          .baseUrl,
      ).toBe("https://my.orq.ai");
      expect(
        (await resolveDashboardAuth(settings({ orqAuthMethod: "cli_oauth" })))
          .baseUrl,
      ).toBe("https://my.orq.ai");
      expect(
        (
          await resolveDashboardAuth(
            settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
            { profiles: [{ ...profile, server: null }] },
          )
        ).baseUrl,
      ).toBe("https://my.orq.ai");
      expect(
        (
          await resolveDashboardAuth(
            settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
            { profiles: [profile] },
          )
        ).baseUrl,
      ).toBe(profile.server);
      expect(
        (
          await resolveDashboardAuth(
            settings({
              orqAuthMethod: "cli_oauth",
              orqOauthServer: "https://explicit.example",
            }),
          )
        ).baseUrl,
      ).toBe("https://explicit.example");
      process.env.ORQ_BASE_URL = "https://platform.example/prefix";
      expect(
        (await resolveDashboardAuth(settings({ orqAuthMethod: "environment" })))
          .baseUrl,
      ).toBe("https://platform.example/prefix");
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("resolves profiles and rejects masked keys", async () => {
    const resolved = await resolveDashboardAuth(
      settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
      { profiles: [profile] },
    );
    expect(resolved.label).toBe("CLI profile dev");
    await expect(
      resolveDashboardAuth(
        settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
        {
          profiles: [{ ...profile, apiKey: "sk-***" }],
        },
      ),
    ).rejects.toThrow("has no usable API key");
    expect(
      (
        await resolveDashboardAuth(
          settings({ orqAuthMethod: "cli_oauth", orqOauthServer: null }),
        )
      ).baseUrl,
    ).toBe("https://my.orq.ai");
    expect(JSON.stringify(resolved)).not.toContain("sk-test");
    expect(inspect(resolved)).not.toContain("sk-test");
    expect(resolved.apiKey).toBe("sk-test");
  });

  it.each([
    [{ orqAuthMethod: "cli_profile" }, [], "Choose an Orq CLI API-key profile"],
    [
      { orqAuthMethod: "cli_profile", orqProfile: "missing" },
      [profile],
      "Orq CLI profile missing is unavailable",
    ],
    [
      { orqAuthMethod: "cli_profile", orqProfile: "dev" },
      [{ ...profile, apiKey: "sk-****" }],
      "has no usable API key",
    ],
    [
      { orqAuthMethod: "cli_profile", orqProfile: "dev" },
      [{ ...profile, apiKey: null }],
      "has no usable API key",
    ],
    [
      { orqAuthMethod: "stored_api_key", orqApiKeyCiphertext: null },
      [],
      "No saved API key is available",
    ],
    [{ orqAuthMethod: "bogus" }, [], "Unknown dashboard authentication method"],
  ])("rejects %j", async (partial, profiles, message) => {
    await expect(
      resolveDashboardAuth(settings(partial as Partial<DashboardSettings>), {
        profiles: profiles as never,
      }),
    ).rejects.toThrow(message);
  });

  it("builds an SDK client against the auth base URL for API-key methods", async () => {
    const client = (await buildOrqClient(
      new DashboardAuth("environment", "sk-test", "https://sdk.example"),
    )) as unknown as { _options: { serverURL: string } };
    expect(client._options.serverURL).toBe("https://sdk.example");
  });

  it.skipIf(Bun.which("orq") === null)(
    "builds a CLI client scoped to the workspace and project for cli_oauth",
    async () => {
      const client = (await buildOrqClient(
        new DashboardAuth("cli_oauth", null, "https://cli.example"),
        { workspace: "ws", project: "proj" },
      )) as unknown as {
        cli: { serverUrl: string; workspace: string; project: string };
      };
      expect(client.cli).toMatchObject({
        serverUrl: "https://cli.example",
        workspace: "ws",
        project: "proj",
      });
    },
  );
});
