const PY_INT = /^\s*[+-]?\d(?:_?\d)*\s*$/;

/** Python `int()` of a form value, or null when Python would raise. */
export function pyInt(raw: string | null | undefined): number | null {
  return raw !== null && raw !== undefined && PY_INT.test(raw)
    ? Number(raw.trim().replaceAll("_", ""))
    : null;
}

export const signed = (text: string): string =>
  text.startsWith("-") ? text : `+${text}`;

export const minuteStamp = (iso: string): string =>
  `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
