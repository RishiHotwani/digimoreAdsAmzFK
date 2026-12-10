/**
 * Product category. Names follow the internal FY2026 dashboard's Category Performance table.
 *
 * Source of truth, in order:
 *  1. product_master.category, set from an optional "Category" column in the Cost Master upload;
 *  2. otherwise a guess from the listing title, run on the first title segment (before the first "|"), which names the
 *     product itself; the rest of an Amazon title lists features ("5 Mic in", "with Headphones") that would mislead.
 */
export const CATEGORIES = [
  'Portable Amplifier Speaker', 'Wireless Microphone', 'BT Speaker', 'Lavalier Mic', 'Condenser Microphone Kit',
  'Audio Mixer', 'Power Amplifier', 'Wired Dynamic Mic', 'PA Amplifier', 'Wireless Connectors',
  // Not in the dashboard's top ten; used until the Cost Master supplies a category.
  'Installation Speaker', 'Gooseneck Mic', 'In-Ear Monitor', 'Audio Interface', 'Signal Processor', 'Accessories', 'Other'
] as const;
export type Category = (typeof CATEGORIES)[number] | string;

const RULES: Array<[RegExp, Category]> = [
  [/voice amplifier/, 'Portable Amplifier Speaker'],
  [/in[- ]ear monitor/, 'In-Ear Monitor'],
  [/party|boombox|trolley|stormbox|active speaker|bt speaker|bluetooth speaker|portable speaker|karaoke speaker/, 'BT Speaker'],
  [/wall speaker|ceiling|hanging speaker/, 'Installation Speaker'],
  [/mixer|mixing console/, 'Audio Mixer'],
  [/crossover|feedback|speaker management|processor/, 'Signal Processor'],
  [/pa amplifier|audio amplifier|audio system/, 'PA Amplifier'],
  [/power amplifier|class-[dh]|amplifier/, 'Power Amplifier'],
  [/\bstand\b/, 'Accessories'],
  [/lavalier|lapel|collar|button mic|clip-on/, 'Lavalier Mic'],
  [/transmitter|receiver(?!.*mic)|guitar system/, 'Wireless Connectors'],
  [/gooseneck/, 'Gooseneck Mic'],
  [/wireless.*(mic|headset)|(mic|headset).*wireless|uhf/, 'Wireless Microphone'],
  [/condenser/, 'Condenser Microphone Kit'],
  [/dynamic|podcast|microphone|\bmic\b/, 'Wired Dynamic Mic'],
  [/audio interface|sound card/, 'Audio Interface'],
  [/headphone/, 'Accessories'],
  [/speaker/, 'BT Speaker']
];

const PREFIX: Array<[RegExp, Category]> = [
  [/^(DWS|DCS|DCL)-/, 'Installation Speaker'],
  [/^(DA|DB|DZA)-/, 'PA Amplifier'],
  [/^D-\d{2}A\b/, 'Power Amplifier'],
  [/^DFM-/, 'Signal Processor'],
  [/^DT-/, 'BT Speaker']
];

export function categoryFor(modelCode: string, title: string | null | undefined, adminCategory?: string | null): Category {
  if (adminCategory?.trim()) return adminCategory.trim();
  const head = (title ?? '').split('|')[0].toLowerCase();
  for (const [re, c] of RULES) if (head && re.test(head)) return c;
  for (const [re, c] of PREFIX) if (re.test(modelCode.toUpperCase())) return c;
  return 'Other';
}
