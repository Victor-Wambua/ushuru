import type { VerifyResult } from '../../../server/domain/receipts.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { buildForm, button, notice } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { go } from '../lib/router.ts';
import { receiptSheet, statusNotice } from '../lib/receiptView.ts';
import { S } from '../strings.ts';

const V = S.verify;

function codeForm(initial = ''): HTMLElement {
  const form = buildForm({
    name: 'Check a receipt',
    submitLabel: V.check,
    fields: [
      {
        name: 'code',
        label: V.code,
        required: true,
        value: initial,
        hint: V.codeHint,
        maxlength: 40,
        autocomplete: 'off',
        enterkeyhint: 'go',
      },
    ],
    onSubmit: async (v) => {
      go(`/verify/${encodeURIComponent(v.code as string)}`);
    },
  });
  const input = form.field('code').input;
  input.setAttribute('autocapitalize', 'characters');
  input.setAttribute('spellcheck', 'false');
  return form.el;
}

export function verifyEntryPage(): HTMLElement {
  return h(
    'div',
    { class: 'stack narrow' },
    h(
      'div',
      { class: 'page-head' },
      h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, V.title), h('p', null, V.lead)),
    ),
    codeForm(),
    h('p', { class: 'hint' }, V.scanNote),
  );
}

function reportForm(code: string): HTMLElement {
  const done = h('div', { 'aria-live': 'polite' });
  const form = buildForm({
    name: 'Report a problem',
    submitLabel: V.reportSend,
    fields: [
      {
        name: 'note',
        label: V.reportLabel,
        kind: 'textarea',
        required: true,
        maxlength: 300,
        hint: V.reportHint,
      },
    ],
    onSubmit: async (v, key) => {
      await api.post('/api/public/disputes', { code, note: v.note }, key);
      form.el.hidden = true;
      done.replaceChildren(notice('ok', null, V.reportDone));
      announce(V.reportDone);
    },
  });
  return h('details', { class: 'fold no-print' }, h('summary', null, V.report), form.el, done);
}

export async function verifyResultPage(code: string): Promise<HTMLElement> {
  let result: VerifyResult;
  try {
    result = await api.get<VerifyResult>(`/api/public/verify?code=${encodeURIComponent(code)}`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 429)
      return h(
        'div',
        { class: 'stack narrow' },
        h('h1', { id: 'page-title', tabindex: '-1' }, V.title),
        notice('warn', null, V.rateLimited),
        codeForm(code),
      );
    throw e;
  }
  if (!result.valid)
    return h(
      'div',
      { class: 'stack narrow' },
      h('h1', { id: 'page-title', tabindex: '-1' }, V.notFound),
      notice('bad', null, V.notFoundBody),
      codeForm(code),
    );
  return h(
    'div',
    { class: 'stack' },
    h('h1', { id: 'page-title', tabindex: '-1' }, V.title),
    statusNotice(result),
    receiptSheet(result),
    h(
      'div',
      { class: 'cluster no-print' },
      button(S.common.print, { onclick: () => window.print() }),
      h('a', { class: 'btn', href: '#/verify' }, V.check),
    ),
    result.status === 'valid' ? reportForm(result.code) : null,
  );
}
