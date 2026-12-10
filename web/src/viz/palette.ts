/**
 * One professional colour scheme for every chart: graphite and slate for the data, Digimore orange as
 * the single accent (ad spend, things to act on), and a muted pine and brick for profit and loss.
 * No bright traffic-light colours: status reads from position, labels and these two quiet tones.
 *
 * Each colour is a CSS variable (defined in styles.css for light and black mode), so charts follow the
 * theme without re-rendering. Use them in style props (fill, stroke, stopColor, background), not in SVG
 * presentation attributes, which do not resolve var().
 */
export const P = {
  ink: 'var(--p-ink)',
  slate: 'var(--p-slate)',
  steel: 'var(--p-steel)',
  mist: 'var(--p-mist)',
  fog: 'var(--p-fog)',
  haze: 'var(--p-haze)',
  accent: 'var(--p-accent)',
  accentSoft: 'var(--p-accent-soft)',
  accentDeep: 'var(--p-accent-deep)',
  gain: 'var(--p-gain)',
  loss: 'var(--p-loss)'
} as const;
