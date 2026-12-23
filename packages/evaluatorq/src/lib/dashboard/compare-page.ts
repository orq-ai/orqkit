import { loadTypedReport } from "../common/dashboard/library.js";
import { esc } from "../common/reports/html-helpers.js";
import { htmlResponse } from "./http.js";
import { page } from "./shell.js";
import { reportBackLink } from "./view.js";

export async function errorPage(
  message: string,
  status: number,
  surface: string,
): Promise<Response> {
  const body =
    '<header class="report-hero"><h2 class="report-hero-title">Run comparison</h2></header>' +
    `<p class="sim-empty">${esc(message)}</p>`;
  return htmlResponse(
    await page("Compare", body, {
      activeSurface: surface,
      backHtml: reportBackLink(surface),
    }),
    status,
  );
}

export async function loadComparePair<T>(
  query: URLSearchParams,
  roots: readonly string[],
  surface: string,
  noun: string,
): Promise<Response | { ridA: string; ridB: string; runA: T; runB: T }> {
  const ridA = query.get("a") || "";
  const ridB = query.get("b") || "";
  if (!ridA || !ridB)
    return errorPage("Pick two runs to compare.", 400, surface);
  if (ridA === ridB)
    return errorPage("Pick two different runs to compare.", 400, surface);
  const [statusA, runA] = await loadTypedReport<T>(ridA, roots, surface);
  const [statusB, runB] = await loadTypedReport<T>(ridB, roots, surface);
  if (statusA === "error" || statusB === "error")
    return errorPage(
      `Run ${statusA === "error" ? "A" : "B"} could not be loaded (the report may be corrupt).`,
      422,
      surface,
    );
  if (runA === null || runB === null)
    return errorPage(
      `Run ${runA === null ? "A" : "B"} was not found or is not a ${noun} run.`,
      404,
      surface,
    );
  return { ridA, ridB, runA, runB };
}

export async function comparePage(
  body: string,
  surface: string,
): Promise<Response> {
  return htmlResponse(
    await page("Compare", body, {
      activeSurface: surface,
      backHtml: reportBackLink(surface),
    }),
  );
}
