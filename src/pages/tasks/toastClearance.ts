// How much of the screen's bottom the bulk bar takes, as --bulk-bar-clearance on <html>: the toasts sit above it
// (styles.css), so a toast's Undo is never where Done is. Measured, as the bar's height and place differ by width.

/** A bar's ref callback. */
export function toastClearance(bar: HTMLElement | null) {
  if (!bar) return;
  const root = document.documentElement;
  const measure = () => root.style.setProperty('--bulk-bar-clearance', `${Math.max(0, Math.round(window.innerHeight - bar.getBoundingClientRect().top))}px`);
  measure();
  const sizes = new ResizeObserver(measure);
  sizes.observe(bar);
  window.addEventListener('resize', measure);
  return () => {
    sizes.disconnect();
    window.removeEventListener('resize', measure);
    root.style.removeProperty('--bulk-bar-clearance');
  };
}
