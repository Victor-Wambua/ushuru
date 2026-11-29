import type { RoundStall, RoundView } from '../../../server/domain/rounds.ts';
import { api, ApiError } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { button, empty, notice, pageHead } from '../lib/components.ts';
import { h, replace } from '../lib/dom.ts';
import { formatDateLong, formatDateTime, formatKes, plural } from '../lib/format.ts';
import { Outbox, type OutboxEntry, type SendResult } from '../lib/outbox.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';
import { openStallSheet } from './stallSheet.ts';

const R = S.round;
type Filter = 'unpaid' | 'paid' | 'all';

const holdKey = (uid: number | null) => `ushuru-hold:${uid ?? 0}`;
const readHold = (uid: number | null): boolean => {
  try {
    return localStorage.getItem(holdKey(uid)) === '1';
  } catch {
    return false;
  }
};

let filter: Filter = 'unpaid';

/** One request that sends a queued cash entry exactly as it was made: same idempotency key, same time. */
const send = async (e: OutboxEntry): Promise<SendResult> => {
  try {
    const r = await api.post<{ outcome: 'recorded' | 'held' }>(
      '/api/charges/cash',
      { stallId: e.stallId, kind: e.kind, collectedAt: e.collectedAt },
      e.key,
    );
    return { kind: r.outcome };
  } catch (err) {
    if (err instanceof ApiError && (err.status === 0 || err.status === 429))
      return { kind: 'offline' };
    return { kind: 'refused', message: err instanceof Error ? err.message : 'Not accepted.' };
  }
};

export async function roundPage(): Promise<RenderResult> {
  const me = current();
  const market = me?.markets[0];
  if (!me || !market) throw new Error('No market is assigned to you yet.');
  const [view, options] = await Promise.all([
    api.get<RoundView>(`/api/round?market=${market.id}`),
    api.get<{ providers: ('simulator' | 'gateway' | 'sandbox')[]; allowScenarios: boolean }>(
      '/api/pay/options',
    ),
  ]);
  const outbox = new Outbox(localStorage, `ushuru-outbox:${me.user.id}`);
  let holding = readHold(me.user.id);
  const queuedByStall = new Map(outbox.queued().map((e) => [e.stallId, e]));
  const bar = h('div', { class: 'outbox no-print' });
  const list = h('div', { class: 'stack' });

  async function flush(manual = false): Promise<void> {
    if (outbox.queued().length === 0) return;
    if (!navigator.onLine) {
      if (manual) toast(S.outbox.stillOffline);
      return;
    }
    const r = await outbox.flush(send);
    toast(r.stopped ? S.outbox.stillOffline : S.outbox.result(r.recorded, r.held, r.failed));
    refresh();
  }

  const drawBar = (): void => {
    const queued = outbox.queued();
    const failed = outbox.failed();
    const offlineNow = !navigator.onLine;
    const toggle = h('input', {
      type: 'checkbox',
      id: 'hold',
      checked: holding || offlineNow,
      disabled: offlineNow,
      onchange: (e: Event) => {
        holding = (e.target as HTMLInputElement).checked;
        try {
          localStorage.setItem(holdKey(me.user.id), holding ? '1' : '0');
        } catch {
          /* the choice lasts until the page closes */
        }
        if (!holding) void flush();
        drawBar();
      },
    });
    replace(
      bar,
      h('div', { class: 'check' }, toggle, h('label', { for: 'hold' }, S.outbox.hold)),
      h('p', { class: 'hint' }, offlineNow ? S.outbox.offlineNow : S.outbox.holdHint),
      queued.length
        ? h(
            'div',
            { class: 'cluster' },
            h('strong', { role: 'status' }, S.outbox.heldCount(queued.length)),
            button(S.outbox.submit, {
              small: true,
              kind: 'primary',
              onclick: () => void flush(true),
            }),
          )
        : null,
      failed.length
        ? notice(
            'bad',
            S.outbox.failedTitle,
            h('p', null, S.outbox.failedHelp),
            h(
              'ul',
              null,
              ...failed.map((f) =>
                h(
                  'li',
                  null,
                  `${f.stallNo}: ${f.message ?? ''} `,
                  button(S.outbox.dismiss, {
                    small: true,
                    onclick: () => {
                      outbox.dismiss(f.key);
                      drawBar();
                    },
                  }),
                ),
              ),
            ),
          )
        : null,
    );
  };

  const stallRow = (s: RoundStall): HTMLElement => {
    const queued = queuedByStall.get(s.id);
    const state = queued ? 'queued' : s.state;
    const label = queued ? S.outbox.queued : (R.states[s.state] ?? s.state);
    const fee = formatKes(queued ? queued.amountKes : s.paid ? s.paid.amountKes : s.feeKes);
    const open = s.state === 'unpaid' || s.state === 'pending' || s.state === 'paid';
    return h(
      'li',
      null,
      h(
        'button',
        {
          type: 'button',
          class: `stall stall--${state}`,
          'data-stall': s.no,
          'data-state': state,
          'aria-haspopup': 'dialog',
          disabled: !open,
          // The accessible name is the visible text, in the same order, so what is read matches what is seen.
          'aria-label': `${s.no} ${s.trader ?? '—'} ${s.typeLabel} ${label} ${fee}`,
          onclick: () =>
            void openStallSheet({
              stallId: s.id,
              queued: !!queued,
              outbox,
              holding: () => holding,
              allowScenarios: options.allowScenarios,
              providers: options.providers,
              changed: () => refresh(),
            }).catch((e) => toast(e instanceof Error ? e.message : S.errors.loadFailed)),
        },
        // Spaces between the parts keep the visible text in the same words as the accessible name.
        h('span', { class: 'stall-no mono' }, s.no),
        ' ',
        h(
          'span',
          { class: 'stall-main' },
          h('span', { class: 'stall-name' }, s.trader ?? '—'),
          ' ',
          h('span', { class: 'stall-type' }, s.typeLabel),
        ),
        ' ',
        h(
          'span',
          { class: 'stall-side' },
          h('span', { class: 'stall-state' }, label),
          ' ',
          h('span', { class: 'stall-fee nowrap' }, fee),
        ),
      ),
    );
  };

  const isUnpaid = (s: RoundStall): boolean =>
    (s.state === 'unpaid' || s.state === 'pending') && !queuedByStall.has(s.id);
  const isPaid = (s: RoundStall): boolean => s.state === 'paid' || queuedByStall.has(s.id);
  const matches = (s: RoundStall): boolean =>
    filter === 'all' ? true : filter === 'paid' ? isPaid(s) : isUnpaid(s);

  const drawList = (): void => {
    const unpaid = view.stalls.filter(isUnpaid).length;
    const paid = view.stalls.filter(isPaid).length;
    const filters = h(
      'div',
      { class: 'filters no-print', role: 'group', 'aria-label': R.filter },
      ...(
        [
          ['unpaid', `${R.unpaid} (${unpaid})`],
          ['paid', `${R.paid} (${paid})`],
          ['all', `${R.all} (${view.stalls.length})`],
        ] as [Filter, string][]
      ).map(([f, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            'aria-pressed': String(filter === f),
            onclick: () => {
              filter = f;
              drawList();
            },
          },
          label,
        ),
      ),
    );
    const groups = new Map<string, RoundStall[]>();
    for (const s of view.stalls.filter(matches))
      groups.set(s.sectionCode, [...(groups.get(s.sectionCode) ?? []), s]);
    // A section with nothing left to collect is folded away, so a long list shows the work that is left.
    const sections = [...groups.entries()].map(([code, stalls]) => {
      const left = stalls.filter(isUnpaid).length;
      return h(
        'details',
        { class: 'section', open: filter !== 'all' || left > 0 },
        h(
          'summary',
          null,
          h('span', null, `Section ${code}: ${stalls[0]?.sectionName ?? ''}`),
          h(
            'span',
            { class: 'muted nowrap' },
            left > 0
              ? `${left} unpaid of ${stalls.length}`
              : `${plural(stalls.length, 'stall')}, all paid`,
          ),
        ),
        h('ul', { class: 'stalls' }, ...stalls.map(stallRow)),
      );
    });
    replace(
      list,
      filters,
      sections.length === 0 ? empty(R.empty) : h('div', { class: 'stack' }, ...sections),
    );
  };

  const sum = view.summary;
  const strip = h(
    'dl',
    { class: 'strip' },
    h(
      'div',
      null,
      h('dt', null, R.cash),
      h('dd', { class: 'nowrap' }, formatKes(sum.cash.amountKes)),
    ),
    h(
      'div',
      null,
      h('dt', null, R.prompts),
      h('dd', { class: 'nowrap' }, formatKes(sum.prompt.amountKes + sum.credit.amountKes)),
    ),
    h('div', null, h('dt', null, R.unpaidStalls), h('dd', null, String(sum.unpaid.count))),
    h(
      'div',
      null,
      h('dt', null, R.toBank),
      h('dd', { class: 'nowrap' }, formatKes(sum.cashToBankKes)),
    ),
  );

  const node = h(
    'div',
    { class: 'stack' },
    pageHead(R.title, `${R.lead(view.market.name)} ${formatDateLong(view.date)}.`),
    !view.marketDay ? notice('info', null, R.marketClosed) : null,
    view.dayClosed ? notice('warn', null, R.dayClosed) : null,
    view.status === 'acknowledged'
      ? notice(
          'info',
          null,
          R.signedOff,
          view.acknowledgedAt ? ` ${S.eod.signed(formatDateTime(view.acknowledgedAt))}` : '',
        )
      : null,
    bar,
    strip,
    list,
  );
  drawBar();
  drawList();
  window.addEventListener('online', () => void flush(), { once: true });
  if (!holding && navigator.onLine && outbox.queued().length > 0) void flush();
  return { title: R.title, node };
}
