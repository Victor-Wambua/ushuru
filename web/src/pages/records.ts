import { api } from '../lib/api.ts';
import { dataTable, notice, pageHead, sectionTitle } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatAmount, formatDate, formatDateTime } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const R = S.records;

interface Books {
  report: { ok: boolean; checks: { id: string; label: string; ok: boolean; detail: string }[] };
  trialBalance: { account: string; name: string; debit: number; credit: number }[];
}
interface Audit {
  id: number;
  at: number;
  actorName: string;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string;
}
interface Period {
  kind: 'day' | 'month';
  key: string;
  closedAt: number;
  closedBy: string | null;
  overrideNote: string;
}

export async function recordsPage(): Promise<RenderResult> {
  const market = current()?.markets[0]?.id ?? 0;
  const [books, audit, periods] = await Promise.all([
    api.get<Books>('/api/books'),
    api.get<Audit[]>('/api/audit'),
    api.get<Period[]>(`/api/periods?market=${market}`),
  ]);
  const node = h(
    'div',
    { class: 'stack' },
    pageHead(R.title, R.lead),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(R.books),
      h('p', { class: 'muted' }, R.booksLead),
      books.report.ok ? notice('ok', R.allGood) : notice('bad', 'A check failed'),
      dataTable({
        caption: R.books,
        hideCaption: true,
        compact: true,
        rows: books.report.checks,
        columns: [
          { label: 'Check', rowHeader: true, cell: (r) => r.label },
          { label: 'Result', cell: (r) => (r.ok ? 'Passes' : 'Fails') },
          { label: 'Detail', cell: (r) => r.detail },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(R.trial),
      dataTable({
        caption: R.trial,
        hideCaption: true,
        compact: true,
        rows: books.trialBalance,
        columns: [
          { label: 'Account', rowHeader: true, cell: (r) => `${r.account} ${r.name}` },
          { label: 'Debit', num: true, cell: (r) => formatAmount(r.debit) },
          { label: 'Credit', num: true, cell: (r) => formatAmount(r.credit) },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(R.reports),
      dataTable({
        caption: R.reports,
        hideCaption: true,
        compact: true,
        empty: h('p', { class: 'muted' }, S.dashboard.none),
        rows: periods,
        columns: [
          {
            label: 'Report',
            rowHeader: true,
            cell: (r) =>
              h(
                'a',
                { href: `#/report/${r.kind}/${market}/${r.key}` },
                r.kind === 'day' ? formatDate(r.key) : r.key,
              ),
          },
          { label: 'Kind', cell: (r) => (r.kind === 'day' ? 'Day' : 'Month') },
          {
            label: 'Closed',
            cell: (r) => `${formatDateTime(r.closedAt)}${r.closedBy ? `, ${r.closedBy}` : ''}`,
          },
          { label: 'Note', cell: (r) => r.overrideNote || '—' },
        ],
      }),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(R.audit),
      h(
        'details',
        { class: 'fold' },
        h('summary', null, `Show the last ${audit.length} entries`),
        dataTable({
          caption: R.audit,
          hideCaption: true,
          compact: true,
          rows: audit,
          columns: [
            { label: 'When', rowHeader: true, cell: (r) => formatDateTime(r.at) },
            { label: 'Who', cell: (r) => `${r.actorName} (${r.actorRole})` },
            { label: 'Action', cell: (r) => h('span', { class: 'mono' }, r.action) },
            { label: 'On', cell: (r) => `${r.entity} ${r.entityId}` },
          ],
          wide: true,
        }),
      ),
    ),
  );
  return { title: R.title, node };
}
