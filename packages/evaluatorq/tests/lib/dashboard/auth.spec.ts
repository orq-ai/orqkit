import { describe, expect, it } from "bun:test";
import { inspect } from "node:util";

import { cliProcess } from "../../../src/lib/common/cli-oauth.js";
import {
  accountIdentity,
  accountLabel,
  authIdentity,
  authStatus,
  buildOrqClient,
  DashboardAuth,
  resolveDashboardAuth,
  verifiedAccountIdentity,
} from "../../../src/lib/dashboard/auth.js";
import type { DashboardSettings } from "../../../src/lib/trace-finder/settings.js";

// Expected hashes computed by the Python auth.py helpers on the same fields.
const profile = {
  name: "dev",
  apiKey: "sk-test",
  server: "https://my.orq.ai/",
  active: true,
};
const auth = new DashboardAuth(
  "cli_profile",
  "sk-test",
  "https://my.orq.ai/",
  profile,
);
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

  it("hashes account and scope like Python", async () => {
    expect(await accountIdentity(auth)).toBe(
      "e266b3da4a57f3c8d9631a1d3ab965ea33c209c027d6fd9bf6f8b90bb1112e2b",
    );
    expect(
      await authIdentity(
        auth,
        settings({ orqWorkspace: "wé", orqProjectId: null }),
      ),
    ).toBe("8f15e83c5280b5fc9566b8bd6b3257eca5dc3c3ad51d7c016f76ec72740be331");
  });

  it("verifies one workspace and falls back to projects on 403", async () => {
    const one = { data: [{ id: "ws1" }], hasMore: false };
    const viaWorkspace = await verifiedAccountIdentity(
      new DashboardAuth("environment", "k", "HTTPS://My.Orq.AI/api/"),
      { workspaces: { list: async () => one }, projects: {} },
    );
    expect(viaWorkspace).toBe(
      "d2f5453675002bf00d2a0138d568ffda61f40f1c544b8764c7be067526fdbb0b",
    );
    const forbidden = Object.assign(new Error("no"), { statusCode: 403 });
    await expect(
      verifiedAccountIdentity(auth, {
        workspaces: { list: async () => Promise.reject(forbidden) },
        projects: {
          list: async () => ({
            data: [{ projectId: "a" }, { projectId: "b" }],
          }),
        },
      }),
    ).rejects.toThrow("did not verify exactly one project");
  });

  it("resolves profiles and rejects masked keys", async () => {
    const resolved = await resolveDashboardAuth(
      settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
      { profiles: [profile] },
    );
    expect(resolved.label).toBe("CLI profile dev");
    expect(accountLabel(resolved)).toBe("dev on my.orq.ai");
    await expect(
      resolveDashboardAuth(
        settings({ orqAuthMethod: "cli_profile", orqProfile: "dev" }),
        {
          profiles: [{ ...profile, apiKey: "sk-***" }],
        },
      ),
    ).rejects.toThrow("has no usable API key");
    const oauth = await resolveDashboardAuth(
      settings({ orqAuthMethod: "cli_oauth", orqOauthServer: null }),
    );
    expect(accountLabel(oauth)).toBe("CLI OAuth on my.orq.ai");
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

it("auth status probes the real CLI client facade", async () => {
  const original = { ...cliProcess };
  const captured: string[][] = [];
  cliProcess.which = () => "/fixture/orq";
  cliProcess.runAsync = async (args) => {
    captured.push(args);
    return { returncode: 0, stdout: '{"values":[]}', stderr: "" };
  };
  try {
    expect(
      await authStatus({
        settings: async () =>
          settings({
            orqAuthMethod: "cli_oauth",
            orqWorkspace: null,
            orqProjectId: null,
          }),
        resolve: async () =>
          new DashboardAuth("cli_oauth", null, "https://my.orq.ai"),
      }),
    ).toEqual({ status: "valid", method: "cli_oauth" });
    expect(captured[0]).toContain("list-facet-values");
  } finally {
    Object.assign(cliProcess, original);
  }
});
