import { buildCliOauthClients } from "../common/cli-oauth.js";
import { DEFAULT_ORQ_BASE_URL, envText } from "../common/env-config.js";
import {
  listOrqProfiles,
  type OrqProfile,
  resolveOrqClient,
} from "../common/orq-client.js";
import { resolveOrqHost } from "../orq-host.js";
import {
  type DashboardSettings,
  readStoredDashboardApiKey,
} from "../trace-finder/settings.js";

export type AuthMethod = DashboardSettings["orqAuthMethod"];

const METHOD_LABELS: Record<AuthMethod, string> = {
  environment: "ORQ_API_KEY",
  cli_oauth: "CLI OAuth",
  cli_profile: "CLI API-key profile",
  stored_api_key: "Saved API key",
};

export class DashboardAuth {
  readonly #apiKey: string | null;
  readonly #profile: OrqProfile | null;

  constructor(
    readonly method: AuthMethod,
    apiKey: string | null,
    readonly baseUrl: string,
    profile: OrqProfile | null = null,
  ) {
    this.#apiKey = apiKey;
    this.#profile = profile;
  }

  get apiKey(): string | null {
    return this.#apiKey;
  }

  get profile(): OrqProfile | null {
    return this.#profile;
  }

  get label(): string {
    if (this.method === "cli_profile" && this.profile)
      return `CLI profile ${this.profile.name}`;
    return METHOD_LABELS[this.method] ?? "Orq credentials";
  }

  toJSON(): Record<string, unknown> {
    return {
      method: this.method,
      baseUrl: this.baseUrl,
      profile: this.profile?.name ?? null,
    };
  }
}

export async function resolveDashboardAuth(
  settings: DashboardSettings,
  options: { profiles?: readonly OrqProfile[] } = {},
): Promise<DashboardAuth> {
  const method = settings.orqAuthMethod;
  if (method === "environment")
    return new DashboardAuth(
      method,
      envText("ORQ_API_KEY") ?? null,
      resolveOrqHost(),
    );
  if (method === "cli_profile") {
    const name = settings.orqProfile;
    if (!name)
      throw new Error("Choose an Orq CLI API-key profile in Settings.");
    const available = options.profiles ?? (await listOrqProfiles());
    const profile = available.find((p) => p.name === name);
    if (!profile)
      throw new Error(
        `Orq CLI profile ${name} is unavailable. Choose a credential in Settings.`,
      );
    if (!profile.apiKey || profile.apiKey.includes("*"))
      throw new Error(
        `Orq CLI profile ${name} has no usable API key. Choose a credential in Settings.`,
      );
    return new DashboardAuth(
      method,
      profile.apiKey,
      profile.server || DEFAULT_ORQ_BASE_URL,
      profile,
    );
  }
  if (method === "stored_api_key") {
    const key = await readStoredDashboardApiKey(settings);
    if (!key)
      throw new Error("No saved API key is available. Enter one in Settings.");
    return new DashboardAuth(
      method,
      key,
      settings.orqProfileHost || DEFAULT_ORQ_BASE_URL,
    );
  }
  if (method === "cli_oauth")
    return new DashboardAuth(
      method,
      null,
      settings.orqOauthServer || DEFAULT_ORQ_BASE_URL,
    );
  throw new Error(
    "Unknown dashboard authentication method. Choose one in Settings.",
  );
}

export interface ScopeOptions {
  workspace?: string | null;
  project?: string | null;
}

export async function buildOrqClient(
  auth: DashboardAuth,
  scope: ScopeOptions = {},
) {
  if (auth.method === "cli_oauth")
    return buildCliOauthClients(
      auth.baseUrl,
      scope.workspace,
      scope.project,
    )[0];
  return resolveOrqClient(auth.apiKey, auth.baseUrl);
}
