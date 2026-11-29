import type { PayRequestView } from '../../../server/domain/payRequests.ts';
import { PROVIDER_LABEL } from '../../../shared/gateway.ts';
import { ApiError } from './api.ts';
import { announce } from './announce.ts';
import { notice } from './components.ts';
import { h, replace, type Child } from './dom.ts';
import { formatKes } from './format.ts';
import { receiptSheet } from './receiptView.ts';
import { S } from '../strings.ts';

const P = S.pay;
/** About 1.5 s at first, then easing off. The last value repeats. */
const BACKOFF_MS = [1_500, 1_500, 2_000, 3_000, 4_000, 5_000];
const LATE_WATCH_MS = 45_000;

export interface ProgressOptions {
  first: PayRequestView;
  /** Ask where the payment stands. Called about every 1.5 seconds, slower later, and not at all while the page is hidden. */
  fetchState: (id: string) => Promise<PayRequestView>;
  /** Buttons shown under a settled payment, and under a waiting one (for example to cancel it). */
  actions?: (v: PayRequestView) => Child[];
  /** Called once when the payment settles with a receipt. */
  onPaid?: (v: PayRequestView) => void;
  /** Called each time the state changes, so the page behind can refresh its balances. */
  onChange?: (v: PayRequestView) => void;
}

/**
 * A panel that follows one payment until the gateway has decided. "Confirming" is shown while M-Pesa verifies a
 * success (10 to 30 seconds): nothing is marked paid until the server says it is recorded. A late success, an
 * amount that does not match and a payment held for review are shown as needing a person, never as paid. When the
 * state changes the panel is announced and scrolled into view, so the person sees the result without hunting.
 */
export function progressPanel(o: ProgressOptions): HTMLElement {
  let view = o.first;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paidSignalled = false;
  const panel = h('div', {
    class: 'progress',
    role: 'group',
    'aria-label': 'Payment progress',
    tabindex: '-1',
  });

  const draw = (changed: boolean): void => {
    const paid =
      view.status === 'succeeded' && (view.receipt !== null || view.heldForReview || view.isTest);
    const bad = ['failed', 'cancelled', 'timed_out', 'abandoned'].includes(view.status);
    const review = view.status === 'needs_review' || view.heldForReview;
    const title = review
      ? P.needsPerson
      : paid
        ? P.paid
        : bad
          ? P.failed
          : view.status === 'creating'
            ? P.sending
            : P.confirming;
    const waiting = !paid && !bad && !review;
    replace(
      panel,
      h(
        'h3',
        null,
        waiting ? h('span', { class: 'pulse', 'aria-hidden': 'true' }) : null,
        waiting ? ' ' : '',
        title,
      ),
      h(
        'p',
        null,
        paid && view.receipt && !view.heldForReview
          ? P.paidLine(formatKes(view.chargedKes), view.receipt.receiptNo)
          : view.message,
      ),
      h(
        'p',
        { class: 'hint' },
        `${P.reference}: ${view.id} · ${PROVIDER_LABEL[view.provider]} · ${formatKes(view.chargedKes)}${view.phoneMasked ? ` · ${view.phoneMasked}` : ''}`,
      ),
      view.receipt && !view.heldForReview ? receiptSheet(view.receipt) : null,
      view.receipt && !view.heldForReview ? h('p', { class: 'hint' }, P.keepCode) : null,
      o.actions ? h('div', { class: 'cluster no-print' }, ...o.actions(view)) : null,
    );
    announce(title);
    if (changed) {
      o.onChange?.(view);
      panel.scrollIntoView({ block: 'nearest' });
    }
    if (view.status === 'succeeded' && view.receipt && !paidSignalled) {
      paidSignalled = true;
      panel.focus({ preventScroll: true });
      o.onPaid?.(view);
    }
  };

  const settled = () =>
    ['succeeded', 'failed', 'cancelled', 'needs_review', 'creating'].includes(view.status);
  const tick = async (): Promise<void> => {
    if (!document.contains(panel)) return;
    if (document.hidden) {
      document.addEventListener('visibilitychange', () => void tick(), { once: true });
      return;
    }
    try {
      const next = await o.fetchState(view.id);
      const changed = next.status !== view.status || next.heldForReview !== view.heldForReview;
      view = next;
      if (changed) draw(true);
    } catch (e) {
      const wait = e instanceof ApiError ? (e.retryAfterSeconds ?? 0) : 0;
      if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000));
    }
    // A timed-out or cancelled prompt is watched a little longer: a late success is held for a person, never counted as paid.
    const lateWatch =
      (view.status === 'timed_out' || view.status === 'abandoned') &&
      Date.now() < view.expiresAt + LATE_WATCH_MS;
    if (!lateWatch && (settled() || view.status === 'timed_out' || view.status === 'abandoned'))
      return;
    attempt += 1;
    timer = setTimeout(() => void tick(), BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
  };

  draw(false);
  if (!settled() || view.status === 'timed_out' || view.status === 'abandoned')
    timer = setTimeout(() => void tick(), 1_200);
  window.addEventListener('hashchange', () => timer && clearTimeout(timer), { once: true });
  return panel;
}

export const failureNotice = (err: unknown): HTMLElement =>
  notice('bad', P.failed, err instanceof Error ? err.message : String(err));
