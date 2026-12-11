import { DEFAULT_ORQ_BASE_URL } from "./common/env-config.js";

const ROUTER_PATH = "/v3/router";

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const warnedPlainHttp = new Set<string>();
let warnedRouterBaseUrl = false;
let warnedRouterOverride = false;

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

function warnRouterBaseUrlDeprecated(): void {
  if (!warnedRouterBaseUrl) {
    warnedRouterBaseUrl = true;
    console.warn("ROUTER_BASE_URL is deprecated; set ORQ_BASE_URL instead.");
  }
}

function hostFromOrqBaseUrl(value: string): string {
  const url = parseHostUrl("ORQ_BASE_URL", value);
  const prefix = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/v\d+\/router$/, "");
  return `${url.origin}${prefix}`;
}

/**
 * The Orq platform host, from ORQ_BASE_URL or production.
 *
 * `includeDeprecatedRouterUrl` also reads ROUTER_BASE_URL when ORQ_BASE_URL is
 * unset, taking the host from a `/vN/router` URL. Callers that used to follow
 * ROUTER_BASE_URL pass it, since ignoring it would move a staging run onto
 * production. Any other router URL could be a proxy, so platform data then
 * needs ORQ_BASE_URL.
 * Remove the option together with ROUTER_BASE_URL support.
 */
export function resolveOrqHost({
  includeDeprecatedRouterUrl = false,
}: {
  includeDeprecatedRouterUrl?: boolean;
} = {}): string {
  const orqBaseUrl = process.env.ORQ_BASE_URL;
  if (orqBaseUrl) {
    return hostFromOrqBaseUrl(orqBaseUrl);
  }
  const routerBaseUrl = includeDeprecatedRouterUrl
    ? process.env.ROUTER_BASE_URL
    : undefined;
  if (!routerBaseUrl) {
    return DEFAULT_ORQ_BASE_URL;
  }
  warnRouterBaseUrlDeprecated();
  const url = parseHostUrl("ROUTER_BASE_URL", routerBaseUrl);
  const route = url.pathname.match(/^(.*)\/v\d+\/router\/?$/);
  if (!route) {
    throw new Error(
      "ROUTER_BASE_URL does not identify an Orq platform host; set ORQ_BASE_URL explicitly for platform operations.",
    );
  }
  return `${url.origin}${route[1]}`;
}

/**
 * The router URL for simulation calls.
 *
 * ORQ_BASE_URL wins. ROUTER_BASE_URL still works with a warning, because
 * ignoring it would silently move staging users onto production.
 */
export function resolveRouterBaseUrl(): string {
  const routerBaseUrl = process.env.ROUTER_BASE_URL;
  const orqBaseUrl = process.env.ORQ_BASE_URL;
  if (orqBaseUrl) {
    if (routerBaseUrl && !warnedRouterOverride) {
      warnedRouterOverride = true;
      console.warn(
        "ROUTER_BASE_URL is ignored because ORQ_BASE_URL is also set. Remove ROUTER_BASE_URL to avoid ambiguity.",
      );
    }
    return `${hostFromOrqBaseUrl(orqBaseUrl)}${ROUTER_PATH}`;
  }
  if (!routerBaseUrl) {
    return `${DEFAULT_ORQ_BASE_URL}${ROUTER_PATH}`;
  }
  warnRouterBaseUrlDeprecated();
  parseHostUrl("ROUTER_BASE_URL", routerBaseUrl);
  return routerBaseUrl;
}
