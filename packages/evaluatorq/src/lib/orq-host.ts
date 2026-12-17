import { DEFAULT_ORQ_BASE_URL } from "./common/env-config.js";

const ROUTER_PATH = "/v3/router";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const warnedPlainHttp = new Set<string>();

export function parseHostUrl(name: string, value: string): URL {
  const invalid = new Error(`${name} is not a valid URL: "${value}"`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw invalid;
  }
  if (
    url.protocol === "http:" &&
    !LOCAL_HOSTNAMES.has(url.hostname) &&
    !warnedPlainHttp.has(url.origin)
  ) {
    warnedPlainHttp.add(url.origin);
    console.warn(
      `${name} uses plain http for ${url.origin}, so ORQ_API_KEY is sent to it unencrypted.`,
    );
  }
  return url;
}

function normalizeHost(name: string, value: string): string {
  const url = parseHostUrl(name, value);
  const prefix = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/v\d+\/router$/, "");
  return `${url.origin}${prefix}`;
}

/** The Orq platform host, from ORQ_BASE_URL or production. */
export function resolveOrqHost(): string {
  const orqBaseUrl = process.env.ORQ_BASE_URL;
  return orqBaseUrl
    ? normalizeHost("ORQ_BASE_URL", orqBaseUrl)
    : DEFAULT_ORQ_BASE_URL;
}

/** An explicit `baseUrl` param, normalised like ORQ_BASE_URL, else the resolved host. */
export function resolveOrqHostParam(baseUrl: string | undefined): string {
  return baseUrl ? normalizeHost("baseUrl", baseUrl) : resolveOrqHost();
}

/**
 * The Orq host for simulation.
 *
 * Simulation used to read ROUTER_BASE_URL. It is no longer read, as in Python,
 * so one set without ORQ_BASE_URL raises instead of moving a staging run onto
 * production. Everything else ignores it.
 */
export function resolveSimulationHost(): string {
  if (process.env.ROUTER_BASE_URL && !process.env.ORQ_BASE_URL) {
    throw new Error(
      "ROUTER_BASE_URL is no longer read; set ORQ_BASE_URL to the Orq host instead, e.g. https://my.staging.orq.ai.",
    );
  }
  return resolveOrqHost();
}

/** The router URL for simulation calls: the Orq host plus /v3/router. */
export function resolveRouterBaseUrl(): string {
  return `${resolveSimulationHost()}${ROUTER_PATH}`;
}
