// Links in a note open on a click (OneNote style): a plain click, or Ctrl/Cmd+click, on a link's text opens it, on the
// click (not the press), and only when the pointer did not move between press and release, so dragging across a link still selects it.
// Web and mail links open outside the app (platform.openExternal: a new tab, or the system browser in the apps); links to
// the app itself (its own address, an in-app path, a notivelo:// path) navigate in place. Node views (page link pills,
// task lines, attachments) keep their own clicks. To edit a link: a click beside it puts the caret there; Ctrl/Cmd+K, or
// right-click > Edit link (./PrintSelectionMenu.tsx).
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { parseDeepLink, platform } from '../platform/index.ts';
import { safeLinkUrl } from './urls.ts';

/** The link (a link mark's <a>) under an event target in an editor, not one inside a node view. */
export function linkAt(target: EventTarget | null): HTMLAnchorElement | null {
  const el = target as Element | null;
  const a = el?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!a || !a.closest('.ProseMirror') || a.closest('[contenteditable="false"]:not(.ProseMirror)')) return null;
  return a;
}

/** Navigate the app without a router handle (React Router listens to popstate). */
function navigateInApp(path: string) {
  history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

/** Open a link's address: the app's own pages in place, everything else outside the app. */
export function openLinkHref(href: string) {
  const safe = safeLinkUrl(href);
  if (!safe) return;
  let url: URL;
  try {
    url = new URL(safe, location.href);
  } catch {
    return;
  }
  const web = url.protocol === 'http:' || url.protocol === 'https:';
  if (web && url.origin === location.origin) return navigateInApp(url.pathname + url.search + url.hash);
  if (!web && url.protocol !== 'mailto:' && url.protocol !== 'tel:') {
    const target = parseDeepLink(url.href);
    if (target?.kind === 'path') return navigateInApp(target.path);
  }
  platform.openExternal(url.href);
}

export const LinkClicks = Extension.create({
  name: 'linkClicks',
  addProseMirrorPlugins() {
    // Where the last left press went down (null after a click), to tell a click from a drag.
    let press: { x: number; y: number } | null = null;
    return [
      new Plugin({
        key: new PluginKey('linkClicks'),
        props: {
          handleDOMEvents: {
            mousedown: (_view, event) => {
              press = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
              return false;
            },
            click: (_view, event) => {
              const down = press;
              press = null;
              if (event.defaultPrevented || event.button !== 0 || event.altKey || event.shiftKey || event.detail > 1) return false;
              const a = linkAt(event.target);
              if (!a) return false;
              const mod = event.ctrlKey || event.metaKey;
              // A drag (it ends on the link, e.g. selecting text across it): no opening. Judged by how far the pointer
              // moved, not by the selection, which may still hold an earlier selection at click time.
              // (Ctrl/Cmd+click may select a node; it opens.)
              const still = down != null && Math.hypot(event.clientX - down.x, event.clientY - down.y) <= 4;
              if (!mod && !still) return false;
              event.preventDefault();
              openLinkHref(a.getAttribute('href') ?? '');
              return true;
            },
          },
        },
      }),
    ];
  },
});
