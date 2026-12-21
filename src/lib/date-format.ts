/**
 * Reuse date formatters (Bright, 21 Dec 2026). Building one is about 50 times
 * dearer than using it, and the Orders list built several for every order in
 * the period, on every redraw. Same locale, options and result; an unknown
 * timezone still throws, as `new Intl.DateTimeFormat` does.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

export function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, formatter);
  }
  return formatter;
}
