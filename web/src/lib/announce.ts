import { h } from './dom.ts';

let region: HTMLElement | null = null;
let toasts: HTMLElement | null = null;

/** Polite live region for status changes, plus a visible toast. Both exist from first paint so screen readers hear them. */
export function mountLive(parent: HTMLElement): void {
  region = h('div', {
    class: 'sr-only',
    role: 'status',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });
  toasts = h('div', { class: 'live no-print' });
  parent.append(region, toasts);
}

export function announce(message: string): void {
  if (!region) return;
  region.textContent = '';
  setTimeout(() => {
    if (region) region.textContent = message;
  }, 50);
}

export function toast(message: string): void {
  announce(message);
  if (!toasts) return;
  const t = h('p', { class: 'toast' }, message);
  toasts.append(t);
  setTimeout(() => t.remove(), 5000);
}

/** Remove any toast still on screen, for example when someone signs out or another person signs in. */
export function clearToasts(): void {
  toasts?.replaceChildren();
}
