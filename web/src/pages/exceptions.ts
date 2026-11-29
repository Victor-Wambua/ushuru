import type { ExceptionView } from '../../../server/domain/exceptions.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { buildForm, empty, openDialog, pageHead, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatDate, formatDateTime, formatKes } from '../lib/format.ts';
import { refresh, type RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';

const X = S.exceptions;

function decide(e: ExceptionView): void {
  openDialog(`${X.decide}: ${e.label}`, (close) => {
    const form = buildForm({
      name: 'Decide',
      submitLabel: X.decide,
      fields: [
        {
          name: 'resolution',
          label: 'What do you decide?',
          kind: 'select',
          required: true,
          value: e.options[0]?.id,
          options: e.options.map((o) => ({ value: o.id, label: o.label })),
        },
        ...(e.kind === 'dispute'
          ? [
              {
                name: 'targetStall',
                label: X.target,
                hint: 'Only for “Move to the right stall”, like A12.',
                maxlength: 6,
              },
            ]
          : []),
        { name: 'note', label: X.note, kind: 'textarea' as const, required: true, maxlength: 300 },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/exceptions/${e.id}/resolve`,
          {
            resolution: v.resolution,
            note: v.note,
            ...(v.targetStall ? { targetStall: v.targetStall } : {}),
          },
          key,
        );
        close();
        toast(X.done);
        refresh();
      },
    });
    const help = h('p', { class: 'hint', role: 'status' }, e.options[0]?.help ?? '');
    const sel = form.field('resolution').input as HTMLSelectElement;
    sel.addEventListener('change', () => {
      help.textContent = e.options.find((o) => o.id === sel.value)?.help ?? '';
    });
    return [h('p', null, e.details), help, form.el];
  });
}

export async function exceptionsPage(q: URLSearchParams): Promise<RenderResult> {
  const closed = q.get('status') === 'closed';
  const list = await api.get<ExceptionView[]>(
    `/api/exceptions?status=${closed ? 'closed' : 'open'}`,
  );
  const role = current()?.user.role;
  const card = (e: ExceptionView) => {
    const mine = role === 'officer' || (role === 'supervisor' && e.kind === 'stall_flag');
    return h(
      'article',
      { class: 'item', 'data-kind': e.kind },
      h(
        'div',
        { class: 'item-head' },
        h('h2', null, e.label),
        status(
          e.status === 'open' ? 'warn' : e.status === 'resolved' ? 'ok' : 'info',
          e.status === 'open' ? X.open : e.status === 'resolved' ? X.resolved : X.dismissed,
        ),
      ),
      h(
        'p',
        { class: 'muted' },
        [
          e.marketCode,
          e.stallNo ? `stall ${e.stallNo}` : null,
          e.amountKes ? formatKes(e.amountKes) : null,
          e.periodLabel,
          e.bizDate ? formatDate(e.bizDate) : null,
          e.channel,
          e.phoneMasked,
          e.mpesaReceipt,
          e.receiptNo ? `receipt ${e.receiptNo}` : null,
          formatDateTime(e.raisedAt),
        ]
          .filter(Boolean)
          .join(' · '),
      ),
      h('p', null, e.details),
      e.advice
        ? h(
            'div',
            { class: 'advice' },
            h('p', null, e.advice.why),
            h('ul', null, ...e.advice.steps.map((s) => h('li', null, s))),
          )
        : null,
      e.heldKes ? h('p', null, h('strong', null, `${X.held}: ${formatKes(e.heldKes)}`)) : null,
      e.status !== 'open'
        ? h(
            'p',
            { class: 'muted' },
            `${e.resolution}: ${e.resolutionNote}${e.resolvedAt ? ` (${formatDateTime(e.resolvedAt)})` : ''}`,
          )
        : null,
      e.status === 'open'
        ? mine
          ? h(
              'button',
              { type: 'button', class: 'btn btn--primary btn--small', onclick: () => decide(e) },
              X.decide,
            )
          : h('p', { class: 'hint' }, e.kind === 'stall_flag' ? X.flagOnly : X.onlyOfficer)
        : null,
    );
  };
  const node = h(
    'div',
    { class: 'stack' },
    pageHead(X.title, X.lead),
    h(
      'div',
      { class: 'seg no-print', role: 'group', 'aria-label': 'Show' },
      h(
        'a',
        { class: 'btn', 'aria-current': closed ? undefined : 'page', href: '#/exceptions' },
        X.open,
      ),
      h(
        'a',
        {
          class: 'btn',
          'aria-current': closed ? 'page' : undefined,
          href: '#/exceptions?status=closed',
        },
        X.closed,
      ),
    ),
    list.length ? h('div', { class: 'stack' }, ...list.map(card)) : empty(X.empty),
  );
  return { title: X.title, node };
}
