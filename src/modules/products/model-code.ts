/**
 * Extracts a Digimore model code (e.g. "D-1200", "D-460 LITE", "DWS-6401K") from an Amazon product title.
 *
 * Titles are inconsistent: the model usually sits in trailing parentheses, sometimes at the start of the title,
 * may use non-breaking/unicode hyphens, mixed case ("lite"), or glue suffixes ("D-250PRO").
 * Colour words are dropped so colour variants share one model (and one COGS row).
 * The result is a *suggestion*: Product Master lets an admin override it.
 */

const SUFFIX_WORDS = new Set(['PRO', 'LITE', 'MAX', 'ULTRA', 'PLUS', 'MINI']);
const COLOUR_WORDS = new Set(['BLACK', 'WHITE', 'RED', 'PINK', 'BLUE', 'GREEN', 'GREY', 'GRAY']);

// Prefix "D" plus up to 3 letters (DA, DWS, DCS, DFM, DJM, DBX, DZA…), hyphen, number, optional letters.
const TOKEN = /\b(D[A-Z]{0,3})-(\d+(?:\.\d+)?)([A-Z]*)(?![A-Z0-9])/i;

export function normaliseTitle(title: string): string {
  return title
    .replace(/[‐-―−]/g, '-') // unicode hyphens/dashes, incl. non-breaking hyphen U+2011
    .replace(/ /g, ' ');
}

function splitToken(m: RegExpMatchArray): { code: string; gluedSuffix?: string } {
  const prefix = m[1].toUpperCase();
  const num = m[2];
  const letters = m[3].toUpperCase();
  if (letters && SUFFIX_WORDS.has(letters)) return { code: `${prefix}-${num}`, gluedSuffix: letters };
  return { code: `${prefix}-${num}${letters}` };
}

function cleanSuffix(rest: string): string[] {
  return rest
    .replace(/^[\s,-]+/, '')
    .split(/\s+/)
    .map(w => w.toUpperCase().replace(/[^A-Z0-9./-]/g, ''))
    .filter(w => w && !COLOUR_WORDS.has(w));
}

/** Returns the suggested model code, or null when the title carries no recognisable code. */
export function extractModelCode(title: string | null | undefined): string | null {
  if (!title) return null;
  const t = normaliseTitle(title);

  // 1) Parenthetical groups, last first: "(D-460 Lite)", "(D-1200 WL)", "(DWS-6401K Black)".
  const groups = [...t.matchAll(/\(([^()]*)\)/g)].map(g => g[1]).reverse();
  for (const g of groups) {
    const m = g.match(new RegExp(`^\\s*${TOKEN.source}`, 'i'));
    if (!m) continue;
    const { code, gluedSuffix } = splitToken(m);
    const rest = g.slice(m[0].length);
    if (rest.startsWith('/')) return `${code}${rest.trim().toUpperCase()}`; // "D-410/400"
    const words = [...(gluedSuffix ? [gluedSuffix] : []), ...cleanSuffix(rest)];
    return words.length ? `${code} ${words.join(' ')}` : code;
  }

  // 2) Code anywhere in the title: "DIGIMORE D-480 USB …", "D-1070 Professional …".
  const m = t.match(TOKEN);
  if (!m) return null;
  const { code, gluedSuffix } = splitToken(m);
  if (gluedSuffix) return `${code} ${gluedSuffix}`;
  const next = t.slice((m.index ?? 0) + m[0].length).trim().split(/\s+/)[0]?.toUpperCase().replace(/[^A-Z]/g, '');
  return next && SUFFIX_WORDS.has(next) ? `${code} ${next}` : code;
}
