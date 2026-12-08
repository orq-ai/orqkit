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
