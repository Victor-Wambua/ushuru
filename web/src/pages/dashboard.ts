import type { Dashboard, DashboardView } from '../../../server/domain/reports.ts';
import { api, ApiError } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  button,
  buildForm,
  dataTable,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, formatDateLong, formatKes } from '../lib/format.ts';
import { go, refresh, type RenderResult } from '../lib/router.ts';
import { allowed, current } from '../lib/session.ts';
import { S } from '../strings.ts';

const D = S.dashboard;

function closeDayDialog(d: Dashboard): void {
  openDialog(D.closeDay, (close) => {
    const body = h('div', { class: 'stack' });
    const attempt = async (note?: string) => {
      try {
        await api.post('/api/days/close', {
          market: d.market.id,
          date: d.date,
          ...(note ? { overrideNote: note } : {}),
        });
        close();
        toast(`${formatDate(d.date)} is closed. The report is frozen.`);
        go(`/report/day/${d.market.id}/${d.date}`);
      } catch (e) {
        if (e instanceof ApiError && e.code === 'rounds_open') {
          const form = buildForm({
            name: 'Close without sign-off',
            submitLabel: D.closeDay,
            fields: [
              {
                name: 'note',
                label: 'Why is the day closed without every sign-off?',
                kind: 'textarea',
                required: true,
                maxlength: 300,
                hint: e.message,
              },
            ],
            onSubmit: async (v) => attempt(v.note as string),
          });
          body.replaceChildren(form.el);
          return;
        }
        body.replaceChildren(
          notice('bad', 'The day was not closed', e instanceof Error ? e.message : String(e)),
        );
      }
    };
    body.append(
      h(
        'p',
        null,
        `Closing ${formatDateLong(d.date)} freezes its figures in a report. After that no new fee can be recorded for the day: money that arrives late is held for a revenue officer.`,
      ),
      h('p', null, 'The collectors should have signed off first.'),
      h(
        'div',
        { class: 'dialog-actions' },
        button(S.common.cancel, { onclick: close }),
        button(D.closeDay, { kind: 'primary', onclick: () => void attempt() }),
      ),
    );
    return [body];
  });
}

const bar = (value: number, total: number): HTMLElement => {
  const el = h(
    'span',
    { class: 'meter', 'aria-hidden': 'true' },
    h('span', { class: 'meter-fill' }),
  );
  (el.firstElementChild as HTMLElement).style.setProperty(
    '--w',
    String(total > 0 ? Math.min(1, value / total) : 0),
  );
  return el;
};

export async function dashboardPage(q: URLSearchParams): Promise<RenderResult> {
  const me = current();
  const market = q.get('market') ?? String(me?.markets[0]?.id ?? '');
  const view = (q.get('view') ?? 'day') as DashboardView;
  const date = q.get('date') ?? me?.today ?? '';
  const d = await api.get<Dashboard>(`/api/dashboard?market=${market}&view=${view}&date=${date}`);
  const nav = (over: Record<string, string>) =>
    `/dashboard?${new URLSearchParams({ market: String(d.market.id), view: d.view, date: d.date, ...over })}`;

  const controls = h(
    'form',
    {
      class: 'filters-form no-print',
      'aria-label': 'Choose what to show',
      onsubmit: (e: Event) => e.preventDefault(),
    },
    d.markets.length > 1
      ? h(
          'div',
          { class: 'field' },
          h('label', { for: 'dm' }, D.market),
          h(
            'select',
            {
              id: 'dm',
              onchange: (e: Event) => go(nav({ market: (e.target as HTMLSelectElement).value })),
            },
            ...d.markets.map((m) =>
              h('option', { value: m.id, selected: m.id === d.market.id }, m.name),
            ),
          ),
        )
      : null,
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'dd' }, D.date),
      h('input', {
        id: 'dd',
        type: 'date',
        value: d.date,
        max: d.today,
        onchange: (e: Event) => {
          const v = (e.target as HTMLInputElement).value;
          if (v) go(nav({ date: v }));
        },
      }),
    ),
    h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': 'Period' },
      ...(['day', 'week', 'month'] as DashboardView[]).map((v) =>
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            'aria-pressed': String(d.view === v),
            onclick: () => go(nav({ view: v })),
          },
          D.views[v],
        ),
      ),
    ),
  );

  const t = d.totals;
  const figures = h(
    'div',
    { class: 'figures' },
    h(
      'div',
      { class: 'figure' },
      h('p', { class: 'figure-label' }, D.expected),
      h('p', { class: 'figure-value nowrap', 'data-testid': 'expected' }, formatKes(t.expectedKes)),
    ),
    h(
      'div',
      { class: 'figure' },
      h('p', { class: 'figure-label' }, D.collected),
      h('p', { class: 'figure-value nowrap', 'data-testid': 'collected' }, formatKes(t.netKes)),
      t.refundsKes ? h('p', { class: 'hint' }, `${D.refunds}: ${formatKes(t.refundsKes)}`) : null,
    ),
    h(
      'div',
      { class: 'figure' },
      h('p', { class: 'figure-label' }, D.rate),
      h('p', { class: 'figure-value', 'data-testid': 'rate' }, `${t.ratePercent}%`),
      bar(t.netKes, t.expectedKes),
    ),
  );

  const attention = h(
    'ul',
    { class: 'attention' },
    h(
      'li',
      null,
      h(
        'span',
        null,
        h('a', { href: '#/banking' }, `${D.cashAwaiting}: `),
        h('span', { class: 'nowrap' }, formatKes(d.cash.totalKes)),
        d.cash.oldestDate ? ` (oldest: ${formatDate(d.cash.oldestDate)})` : '',
      ),
    ),
    h('li', null, h('a', { href: '#/exceptions' }, `${D.exceptions}: ${d.exceptionsOpen}`)),
    h(
      'li',
      null,
      `${D.variances}: ${d.variances.length ? d.variances.map((v) => `${v.kind === 'shortage' ? 'short' : 'over'} ${formatKes(v.amountKes)} (${v.collectorName}, ${formatDate(v.forDate)})`).join('; ') : D.none}`,
    ),
  );

  const canClose = allowed('day.close');
  const actions: HTMLElement[] = [];
  if (d.view === 'day') {
    if (d.dayClosed)
      actions.push(
        h('a', { class: 'btn', href: `#/report/day/${d.market.id}/${d.date}` }, D.reportOpen),
      );
    else if (canClose && d.date <= d.today && d.days[0]?.marketDay)
      actions.push(button(D.closeDay, { kind: 'primary', onclick: () => closeDayDialog(d) }));
  }
  if (d.view === 'month') {
    if (d.monthClosed)
      actions.push(
        h(
          'a',
          { class: 'btn', href: `#/report/month/${d.market.id}/${d.date.slice(0, 7)}` },
          D.reportOpen,
        ),
      );
    else if (canClose && d.to < d.today)
      actions.push(
        button(D.closeMonth, {
          onclick: async (e) => {
            const b = e.currentTarget as HTMLButtonElement;
            b.disabled = true;
            try {
              await api.post('/api/months/close', {
                market: d.market.id,
                period: d.date.slice(0, 7),
              });
              toast('Month closed.');
              refresh();
            } catch (err) {
              toast(err instanceof Error ? err.message : S.errors.notSaved);
              b.disabled = false;
            }
          },
        }),
      );
  }

  const counts = d.counts;
  const node = h(
    'div',
    { class: 'stack' },
    pageHead(`${d.market.name}: ${D.title}`, D.lead, ...actions),
    controls,
    h(
      'p',
      { class: 'muted', role: 'status' },
      `${D.asOf(formatDate(d.from), formatDate(d.to))}${d.dayClosed ? ` · ${D.closed}` : ''}`,
    ),
    figures,
    d.view === 'day'
      ? h(
          'p',
          { class: 'muted' },
          `${D.counts}: ${counts.chargeable} ${D.chargeable}, ${counts.paid} paid, ${counts.unpaid} unpaid, ${counts.exempt} ${D.exempt}, ${counts.waived} ${D.waived}, ${counts.inactive} ${D.inactive}.`,
        )
      : null,
    attention,
    h(
      'div',
      { class: 'cols' },
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(D.byChannel),
        dataTable({
          caption: D.byChannel,
          hideCaption: true,
          compact: true,
          rows: [
            ['M-Pesa prompt', t.byChannel.prompt],
            ['Cash', t.byChannel.cash],
            ['Paid from credit', t.byChannel.credit],
          ] as [string, number][],
          columns: [
            { label: 'Channel', rowHeader: true, cell: (r) => r[0] },
            { label: 'Collected', num: true, cell: (r) => formatKes(r[1]) },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(D.byCollector),
        dataTable({
          caption: D.byCollector,
          hideCaption: true,
          compact: true,
          empty: h('p', { class: 'muted' }, D.none),
          rows: d.byCollector,
          columns: [
            { label: 'Collector', rowHeader: true, cell: (r) => r.name },
            { label: 'Cash', num: true, cell: (r) => formatKes(r.cashKes) },
            { label: 'M-Pesa', num: true, cell: (r) => formatKes(r.promptKes + r.creditKes) },
            { label: 'Total', num: true, cell: (r) => formatKes(r.totalKes) },
          ],
        }),
      ),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(D.heat),
      dataTable({
        caption: D.bySection,
        hideCaption: true,
        compact: true,
        rows: d.sections,
        columns: [
          { label: 'Section', rowHeader: true, cell: (r) => `${r.code}: ${r.name}` },
          { label: 'Expected', num: true, cell: (r) => formatKes(r.expectedKes) },
          { label: 'Collected', num: true, cell: (r) => formatKes(r.collectedKes) },
          {
            label: 'Rate',
            num: true,
            cell: (r) =>
              h(
                'span',
                {
                  class: `heat heat--${r.ratePercent >= 85 ? 'low' : r.ratePercent >= 60 ? 'mid' : 'high'}`,
                },
                `${r.ratePercent}%`,
              ),
          },
          {
            label: d.view === 'day' ? 'Unpaid' : 'Unpaid days',
            num: true,
            cell: (r) => String(r.unpaidStallDays),
          },
        ],
      }),
    ),
    d.view !== 'day'
      ? h(
          'section',
          { class: 'stack-s' },
          sectionTitle(D.days),
          dataTable({
            caption: D.days,
            hideCaption: true,
            compact: true,
            rows: d.days.filter((r) => r.marketDay),
            columns: [
              {
                label: 'Day',
                rowHeader: true,
                cell: (r) =>
                  h('a', { href: `#${nav({ view: 'day', date: r.date })}` }, formatDate(r.date)),
              },
              { label: 'Status', cell: (r) => (r.closed ? D.closed : D.open) },
              { label: 'Expected', num: true, cell: (r) => formatKes(r.expectedKes) },
              { label: 'Collected', num: true, cell: (r) => formatKes(r.collectedKes) },
              { label: 'Rate', num: true, cell: (r) => `${r.ratePercent}%` },
            ],
          }),
        )
      : h(
          'section',
          { class: 'stack-s' },
          sectionTitle(`${D.unpaidList} (${d.unpaid.length})`),
          dataTable({
            caption: D.unpaidList,
            hideCaption: true,
            compact: true,
            empty: notice('ok', null, 'Every chargeable stall has paid.'),
            rows: d.unpaid,
            columns: [
              { label: 'Stall', rowHeader: true, cell: (r) => h('span', { class: 'mono' }, r.no) },
              { label: 'Trader', cell: (r) => r.trader ?? '—' },
              { label: 'Fee', num: true, cell: (r) => formatKes(r.feeKes) },
              { label: 'State', cell: (r) => (r.pending ? 'Waiting' : 'Unpaid') },
            ],
          }),
        ),
  );
  return { title: D.title, node };
}
