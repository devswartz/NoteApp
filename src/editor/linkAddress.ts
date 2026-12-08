// What people type in the link editor's Address field (LinkEditor.tsx). Pure, so tests/editor.test.ts runs it in node.

/** Does the address look like a URL (or an email, or a path), rather than words to search pages for? */
export function looksLikeUrl(raw: string): boolean {
  const v = raw.trim();
  if (!v) return false;
  if (/^[a-z][a-z0-9+.-]*:\S+$/i.test(v) || /^(\/|#|www\.)/i.test(v)) return true;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return true;
  return /^[^\s/]+\.[a-z]{2,}(:\d+)?([/?#]\S*)?$/i.test(v);
}

/** Normalise what people type: "example.com" → "https://example.com". */
export function normaliseUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url) return null;
  if (/^(https?:|mailto:|tel:|notivelo:)/i.test(url)) return url;
  if (/^\/|^#/.test(url)) return url;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url)) return `mailto:${url}`;
  if (/^(javascript|data|vbscript):/i.test(url)) return null;
  return `https://${url}`;
}
