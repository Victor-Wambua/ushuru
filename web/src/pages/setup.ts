import {
  STALL_TYPE_LABEL,
  STALL_TYPES,
  WEEKDAY_NAMES,
  type ScheduleRow,
  type StallType,
} from '../../../shared/fees.ts';
import { parseKes } from '../../../shared/money.ts';
import type { StallRow } from '../../../server/domain/register.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  buildForm,
  confirmDialog,
  dataTable,
  notice,
  pageHead,
  sectionTitle,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, formatKes } from '../lib/format.ts';
import { go, refresh, type RenderResult } from '../lib/router.ts';
import { allowed, current } from '../lib/session.ts';
import { S } from '../strings.ts';

const U = S.setup;

interface SetupData {
  market: { id: number; code: string; name: string; tradingDays: number };
  sections: { id: number; code: string; name: string }[];
  stalls: StallRow[];
  schedules: ScheduleRow[];
  calendar: { date: string; kind: string; note: string }[];
  waivers: { date: string; reason: string; section: string | null }[];
  users: { name: string; role: string; username: string }[];
}

const fold = (title: string, body: HTMLElement | null): HTMLElement | null =>
  body ? h('details', { class: 'fold no-print' }, h('summary', null, title), body) : null;
const typeOptions = STALL_TYPES.map((t) => ({ value: t, label: STALL_TYPE_LABEL[t] }));

export async function setupPage(q: URLSearchParams): Promise<RenderResult> {
  const me = current();
  const marketId = q.get('market') ?? String(me?.markets[0]?.id ?? '');
  const d = await api.get<SetupData>(`/api/setup?market=${marketId}`);
  const manage = allowed('setup.manage');
  const m = d.market.id;
  const today = me?.today ?? '';
  const days = WEEKDAY_NAMES.filter((_n, i) => (d.market.tradingDays & (1 << i)) !== 0).join(', ');
  const saved = (extra = '') => {
    toast(`${U.saved} ${extra}`.trim());
    refresh();
  };

  const feeForm = manage
    ? buildForm({
        name: 'Add a fee',
        submitLabel: U.addFee,
        fields: [
          {
            name: 'stallType',
            label: U.type,
            kind: 'select',
            required: true,
            options: typeOptions,
          },
          {
            name: 'effectiveFrom',
            label: U.from,
            kind: 'date',
            required: true,
            hint: 'Tomorrow at the earliest.',
          },
          { name: 'dailyKes', label: `${U.daily} (KES)`, kind: 'kes', required: true, min: 1 },
          { name: 'weeklyKes', label: `${U.weekly} (KES)`, kind: 'kes', required: true, min: 1 },
          { name: 'monthlyKes', label: `${U.monthly} (KES)`, kind: 'kes', required: true, min: 1 },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            '/api/setup/schedules',
            {
              market: m,
              stallType: v.stallType,
              effectiveFrom: v.effectiveFrom,
              dailyKes: parseKes(v.dailyKes as string),
              weeklyKes: parseKes(v.weeklyKes as string),
              monthlyKes: parseKes(v.monthlyKes as string),
            },
            key,
          );
          saved();
        },
      }).el
    : null;

  const calendarForm = manage
    ? buildForm({
        name: 'Add a day',
        submitLabel: U.addDay,
        fields: [
          { name: 'date', label: 'Date', kind: 'date', required: true },
          {
            name: 'kind',
            label: 'What is it?',
            kind: 'select',
            required: true,
            options: [
              { value: 'holiday', label: 'Holiday: the market is closed' },
              { value: 'extra', label: 'Extra trading day' },
            ],
          },
          { name: 'note', label: 'Note', maxlength: 120 },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            '/api/setup/calendar',
            { market: m, date: v.date, kind: v.kind, note: v.note },
            key,
          );
          saved();
        },
      }).el
    : null;

  const waiverForm = manage
    ? buildForm({
        name: 'Waive a day',
        submitLabel: U.addWaiver,
        fields: [
          {
            name: 'date',
            label: 'Date',
            kind: 'date',
            required: true,
            value: today,
            hint: U.waiverHint,
          },
          {
            name: 'section',
            label: 'Which part of the market?',
            kind: 'select',
            required: true,
            options: [
              { value: '', label: 'The whole market' },
              ...d.sections.map((s) => ({
                value: String(s.id),
                label: `Section ${s.code}: ${s.name}`,
              })),
            ],
          },
          { name: 'reason', label: 'Reason', required: true, maxlength: 200 },
        ],
        onSubmit: async (v, key) => {
          const r = await api.post<{ paidBefore: number }>(
            '/api/waivers',
            {
              market: m,
              sectionId: v.section ? Number(v.section) : null,
              date: v.date,
              reason: v.reason,
            },
            key,
          );
          saved(
            r.paidBefore
              ? `${r.paidBefore} payment${r.paidBefore === 1 ? '' : 's'} made earlier were queued to refund.`
              : '',
          );
        },
      }).el
    : null;

  const exemptForm = manage
    ? buildForm({
        name: 'Exempt a stall',
        submitLabel: U.exempt,
        fields: [
          {
            name: 'stall',
            label: 'Stall',
            kind: 'select',
            required: true,
            options: d.stalls.map((s) => ({
              value: String(s.id),
              label: `${s.no} (${s.sectionName})`,
            })),
          },
          { name: 'fromDate', label: 'From', kind: 'date', required: true, value: today },
          { name: 'toDate', label: 'To', kind: 'date', required: true },
          { name: 'reason', label: 'Reason', required: true, maxlength: 200, hint: U.exemptHint },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            '/api/exemptions',
            { stallId: Number(v.stall), fromDate: v.fromDate, toDate: v.toDate, reason: v.reason },
            key,
          );
          saved();
        },
      }).el
    : null;

  const stallForm = manage
    ? buildForm({
        name: 'Register a stall',
        submitLabel: U.addStall,
        fields: [
          {
            name: 'no',
            label: 'Stall number',
            required: true,
            hint: 'A letter then digits, like A15. The letter is its section.',
            maxlength: 4,
          },
          {
            name: 'stallType',
            label: U.type,
            kind: 'select',
            required: true,
            options: typeOptions,
          },
          {
            name: 'firstName',
            label: 'Trader’s first name',
            required: true,
            maxlength: 40,
            hint: 'First name only. No ID number, no photo.',
          },
          {
            name: 'phone',
            label: 'Phone',
            kind: 'tel',
            hint: 'Optional. Stored encrypted and shown masked, so a collector can send a prompt without typing it.',
            autocomplete: 'off',
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            '/api/setup/stalls',
            { market: m, no: v.no, stallType: v.stallType, firstName: v.firstName, phone: v.phone },
            key,
          );
          saved();
        },
      }).el
    : null;

  const erase = (r: StallRow) =>
    r.traderId && r.traderName !== 'Removed'
      ? h(
          'button',
          {
            type: 'button',
            class: 'btn btn--small',
            'aria-label': `${U.erase}: stall ${r.no}`,
            onclick: () =>
              confirmDialog(
                U.erase,
                [h('p', null, U.eraseBody)],
                U.erase,
                async () => {
                  await api.post(`/api/traders/${r.traderId}/erase`, {});
                  saved();
                },
                true,
              ),
          },
          'Remove data',
        )
      : '—';

  const node = h(
    'div',
    { class: 'stack' },
    pageHead(U.title, U.lead),
    !manage ? notice('info', null, U.readOnly) : null,
    me && me.markets.length > 1
      ? h(
          'div',
          { class: 'field no-print' },
          h('label', { for: 'sm' }, U.market),
          h(
            'select',
            {
              id: 'sm',
              onchange: (e: Event) => go(`/setup?market=${(e.target as HTMLSelectElement).value}`),
            },
            ...me.markets.map((x) => h('option', { value: x.id, selected: x.id === m }, x.name)),
          ),
        )
      : null,
    h(
      'p',
      { class: 'muted' },
      `${d.market.name} (${d.market.code}). ${U.trading}: ${days}. ${d.stalls.length} stalls in ${d.sections.length} sections.`,
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(U.schedule),
      h('p', { class: 'hint' }, U.scheduleNote),
      dataTable({
        caption: U.schedule,
        hideCaption: true,
        compact: true,
        rows: [...d.schedules].sort(
          (a, b) =>
            a.stallType.localeCompare(b.stallType) ||
            a.effectiveFrom.localeCompare(b.effectiveFrom),
        ),
        columns: [
          {
            label: U.type,
            rowHeader: true,
            cell: (r) => STALL_TYPE_LABEL[r.stallType as StallType],
          },
          {
            label: U.from,
            cell: (r) =>
              `${formatDate(r.effectiveFrom)}${r.effectiveFrom > today ? ' (not started)' : ''}`,
          },
          { label: 'Day', num: true, cell: (r) => formatKes(r.dailyKes) },
          { label: 'Week', num: true, cell: (r) => formatKes(r.weeklyKes) },
          { label: 'Month', num: true, cell: (r) => formatKes(r.monthlyKes) },
        ],
      }),
      fold(U.addFee, feeForm),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(U.calendar),
      dataTable({
        caption: U.calendar,
        hideCaption: true,
        compact: true,
        empty: h('p', { class: 'muted' }, S.dashboard.none),
        rows: d.calendar,
        columns: [
          { label: 'Date', rowHeader: true, cell: (r) => formatDate(r.date) },
          { label: 'Kind', cell: (r) => (r.kind === 'holiday' ? 'Holiday' : 'Extra day') },
          { label: 'Note', cell: (r) => r.note || '—' },
        ],
      }),
      fold(U.addDay, calendarForm),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(U.waivers),
      dataTable({
        caption: U.waivers,
        hideCaption: true,
        compact: true,
        empty: h('p', { class: 'muted' }, S.dashboard.none),
        rows: d.waivers,
        columns: [
          { label: 'Date', rowHeader: true, cell: (r) => formatDate(r.date) },
          { label: 'Part', cell: (r) => r.section ?? 'Whole market' },
          { label: 'Reason', cell: (r) => r.reason },
        ],
      }),
      fold(U.addWaiver, waiverForm),
      fold(U.exempt, exemptForm),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(`${U.stalls} (${d.stalls.length})`),
      h(
        'details',
        { class: 'fold' },
        h('summary', null, `Show all ${d.stalls.length} stalls`),
        dataTable({
          caption: U.stalls,
          hideCaption: true,
          compact: true,
          rows: d.stalls,
          columns: [
            { label: 'Stall', rowHeader: true, cell: (r) => h('span', { class: 'mono' }, r.no) },
            { label: 'Section', cell: (r) => r.sectionName },
            { label: U.type, cell: (r) => STALL_TYPE_LABEL[r.stallType] },
            { label: 'Trader', cell: (r) => r.traderName ?? '—' },
            { label: 'Phone', cell: (r) => r.phoneMasked || '—' },
            ...(manage ? [{ label: 'Data', cell: erase }] : []),
          ],
          wide: true,
        }),
      ),
      fold(U.addStall, stallForm),
    ),
    h(
      'section',
      { class: 'stack-s' },
      sectionTitle(U.people),
      h(
        'ul',
        null,
        ...d.users.map((u) =>
          h('li', null, `${u.name}, ${S.roles[u.role as keyof typeof S.roles]} (${u.username})`),
        ),
      ),
    ),
  );
  return { title: U.title, node };
}
