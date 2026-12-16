// RTL spike (docs/design/rtl-spike.md): the interface direction, for trying the app right-to-left.
// Not a product feature yet. Read, in order:
//   1. ?dir=rtl|ltr in the URL (remembered on this device);
//   2. localStorage `noteapp.dir`;
//   3. left-to-right.
// ?bidi=0|1 turns the per-paragraph automatic direction in the editor off or on (default: on
// whenever the interface is right-to-left, off otherwise), so before/after can be compared.
// When the language picker lands (i18n plan, P0), the direction comes from the chosen locale instead.

const DIR_KEY = 'noteapp.dir';
const BIDI_KEY = 'noteapp.bidi';
const RTL_LANGS = new Set(['ar', 'he', 'fa', 'ur', 'ps', 'yi', 'ckb', 'dv', 'sd', 'ug']);

export type Direction = 'ltr' | 'rtl';

/** Right-to-left for a BCP 47 tag, by its language subtag. */
export function directionOf(locale: string): Direction {
  return RTL_LANGS.has(locale.toLowerCase().split(/[-_]/)[0]!) ? 'rtl' : 'ltr';
}

function readParam(name: string, key: string, allowed: string[]): string | null {
  try {
    const v = new URLSearchParams(globalThis.location?.search ?? '').get(name);
    if (v !== null && allowed.includes(v)) {
      globalThis.localStorage?.setItem(key, v);
      return v;
    }
    const stored = globalThis.localStorage?.getItem(key);
    return stored !== null && stored !== undefined && allowed.includes(stored) ? stored : null;
  } catch {
    return null; // storage blocked
  }
}

let current: Direction = 'ltr';
let bidi = false;

/** Sets <html dir> (and lang, for an RTL try-out) once at start-up. */
export function initDirection(): Direction {
  current = (readParam('dir', DIR_KEY, ['ltr', 'rtl']) as Direction | null) ?? 'ltr';
  const b = readParam('bidi', BIDI_KEY, ['0', '1']);
  bidi = b === null ? current === 'rtl' : b === '1';
  const html = globalThis.document?.documentElement;
  if (html) {
    html.dir = current;
    html.classList.toggle('bidi-blocks', bidi); // per-item list indent (styles.css)
    if (current === 'rtl' && directionOf(html.lang || 'en') === 'ltr') html.lang = 'ar';
  }
  return current;
}

export const uiDirection = (): Direction => current;
export const isRtl = (): boolean => current === 'rtl';
/** Whether editor blocks get dir="auto" (their direction from their first strong character). */
export const bidiBlocks = (): boolean => bidi;

/**
 * Arrow keys by reading direction: 'forward' is ArrowRight left to right and ArrowLeft right to left
 * (tree expand, roving focus, resize handles, calendar days). Text carets are left to the browser.
 */
export function inlineArrow(key: string): 'forward' | 'back' | null {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  return (key === 'ArrowRight') !== isRtl() ? 'forward' : 'back';
}

/** A horizontal pointer movement in the reading direction (positive = towards the inline end). */
export const inlineDx = (dx: number): number => (isRtl() ? -dx : dx);
