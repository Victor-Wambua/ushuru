import { BUCKET_LABEL, BUCKETS, type Bucket } from '../../../shared/risk.ts';
import { parseKes } from '../../../shared/money.ts';
import { isDate, isPeriod } from '../../../shared/time.ts';
import { ApiError, keyFor } from './api.ts';
import { announce } from './announce.ts';
import { h, nextId, type Child } from './dom.ts';
import { formatAmount, formatKes, plural } from './format.ts';
import { S } from '../strings.ts';

// ---- small pieces -----------------------------------------------------------------------------------

export function notice(
  kind: 'info' | 'ok' | 'warn' | 'bad',
  title: string | null,
  ...body: Child[]
): HTMLElement {
  return h(
    'div',
    { class: `notice notice--${kind}`, ...(kind === 'bad' ? { role: 'alert' } : {}) },
    title ? h('strong', null, title) : null,
    ...body,
  );
}

export function button(
  label: Child,
  opts: {
    kind?: 'primary' | 'quiet' | 'danger';
    small?: boolean;
    block?: boolean;
    type?: 'button' | 'submit';
    onclick?: (e: MouseEvent) => void;
    disabled?: boolean;
    id?: string;
    ariaLabel?: string;
  } = {},
): HTMLButtonElement {
  return h(
    'button',
    {
      type: opts.type ?? 'button',
      class: [
        'btn',
        opts.kind ? `btn--${opts.kind}` : '',
        opts.small ? 'btn--small' : '',
        opts.block ? 'btn--block' : '',
      ]
        .filter(Boolean)
        .join(' '),
      onclick: opts.onclick,
      disabled: opts.disabled,
      id: opts.id,
      'aria-label': opts.ariaLabel,
    },
    label,
  );
}

export const linkButton = (
  label: string,
  href: string,
  kind?: 'primary' | 'quiet',
): HTMLAnchorElement => h('a', { class: `btn${kind ? ` btn--${kind}` : ''}`, href }, label);

export function status(kind: 'ok' | 'warn' | 'bad' | 'info', text: string): HTMLElement {
  return h('span', { class: `status status--${kind}` }, text);
}

export function pageHead(title: string, lead?: Child, ...actions: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'page-head' },
    h(
      'div',
      null,
      h('h1', { id: 'page-title', tabindex: '-1' }, title),
      lead ? h('p', null, lead) : null,
    ),
    actions.length ? h('div', { class: 'cluster no-print' }, ...actions) : null,
  );
}

export function sectionTitle(title: string, ...right: Child[]): HTMLElement {
  return h(
    'div',
    { class: 'section-title' },
    h('h2', null, title),
    right.length ? h('div', { class: 'cluster no-print' }, ...right) : null,
  );
}

export function kv(rows: [string, Child][]): HTMLElement {
  return h(
    'dl',
    { class: 'kv' },
    ...rows.flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v)]),
  );
}

export const empty = (title: string, hint?: string): HTMLElement =>
  h(
    'div',
    { class: 'notice notice--info' },
    h('strong', null, title),
    hint ? h('p', null, hint) : null,
  );

// ---- tables -------------------------------------------------------------------------------------------

export interface Column<T> {
  label: string;
  num?: boolean;
  /** Cell content. */
  cell: (row: T) => Child;
  /** Heading for the stacked "card" layout; defaults to the label. */
  cardLabel?: string;
  /** The cell is the row header (first column). */
  rowHeader?: boolean;
}

/**
 * A real table (caption, header cells, scope). On narrow screens CSS lays each row out as a card using
 * the data-label of each cell, and explicit ARIA roles keep the table semantics for screen readers.
 */
export function dataTable<T>(opts: {
  caption: string;
  columns: Column<T>[];
  rows: readonly T[];
  footer?: Child[];
  hideCaption?: boolean;
  empty?: Child;
  /** A table with many columns switches to stacked cards earlier (below 52rem of its own width instead of 36rem). */
  wide?: boolean;
  /** Keep a real table at every width, in a smaller type, for short tables of numbers (a schedule, a fee list). */
  compact?: boolean;
}): HTMLElement {
  if (opts.rows.length === 0 && opts.empty) return h('div', null, opts.empty as Child);
  const head = h(
    'tr',
    { role: 'row' },
    ...opts.columns.map((c) =>
      h('th', { scope: 'col', role: 'columnheader', class: c.num ? 'num' : '' }, c.label),
    ),
  );
  const body = opts.rows.map((r) =>
    h(
      'tr',
      { role: 'row' },
      ...opts.columns.map((c) =>
        c.rowHeader
          ? h(
              'th',
              {
                scope: 'row',
                role: 'rowheader',
                'data-label': c.cardLabel ?? c.label,
                class: c.num ? 'num' : '',
              },
              c.cell(r),
            )
          : h(
              'td',
              { role: 'cell', 'data-label': c.cardLabel ?? c.label, class: c.num ? 'num' : '' },
              c.cell(r),
            ),
      ),
    ),
  );
  const wrap = h(
    'div',
    // A table that may scroll sideways is a region a keyboard can reach and a screen reader can name.
    opts.compact
      ? { class: 'table-wrap', role: 'region', tabindex: '0', 'aria-label': opts.caption }
      : { class: 'table-wrap' },
    h(
      'table',
      { class: opts.compact ? 'compact' : 'cards', role: 'table' },
      h('caption', { class: opts.hideCaption ? 'sr-only' : '' }, opts.caption),
      h('thead', { role: 'rowgroup' }, head),
      h('tbody', { role: 'rowgroup' }, ...body),
      opts.footer ? h('tfoot', { role: 'rowgroup' }, ...opts.footer) : null,
    ),
  );
  // Switch between a real table and stacked cards by the table's own width, not the screen's,
  // so a table in a narrow column or beside the sidebar still reads well.
  const table = wrap.querySelector('table') as HTMLTableElement;
  if (opts.compact) return wrap;
  // rem follows the reader's text size, so a larger text size switches to cards sooner.
  const apply = (width: number) => {
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    table.classList.toggle('is-cards', width < (opts.wide ? 52 : 36) * rem);
  };
  if (typeof ResizeObserver === 'undefined') apply(window.innerWidth);
  else
    new ResizeObserver((entries) =>
      requestAnimationFrame(() => apply(entries[0]?.contentRect.width ?? window.innerWidth)),
    ).observe(wrap);
  return wrap;
}

export const money = (n: number): HTMLElement => h('span', { class: 'nowrap' }, formatKes(n));

// ---- instalment ladder and risk bars ------------------------------------------------------------------

export type LadderState = 'paid' | 'late' | 'due' | 'upcoming';
const LADDER_WORD: Record<LadderState, string> = {
  paid: 'paid',
  late: 'late',
  due: 'due today',
  upcoming: 'not yet due',
};

/**
 * The plan at a glance: one square per payment (the deposit first). Every square has its number and a
 * word for its state, and the state also changes its shape, so colour is never the only signal.
 */
export function ladder(
  steps: { seq: number; state: LadderState; partial: boolean }[],
  label = 'Payments on this plan',
): HTMLElement {
  return h(
    'ol',
    { class: 'ladder', 'aria-label': label },
    ...steps.map((s) =>
      h(
        'li',
        { class: `ladder-step ladder-step--${s.state}${s.partial ? ' is-partial' : ''}` },
        h(
          'span',
          { class: 'ladder-num', 'aria-hidden': 'true' },
          s.seq === 0 ? 'D' : String(s.seq),
        ),
        h(
          'span',
          { class: 'sr-only' },
          `${s.seq === 0 ? 'Deposit' : `Instalment ${s.seq}`}: ${LADDER_WORD[s.state]}${s.partial ? ', part paid' : ''}`,
        ),
      ),
    ),
  );
}

const RISK_CLASS: Record<Bucket, string> = { '1-7': 'r-1', '8-30': 'r-2', '30+': 'r-3' };

/** The three late buckets as a bar and a table-like legend: each has its words, plans, amount and percent. */
export function riskBars(
  buckets: Record<Bucket, { plans: number; outstandingKes: number; percent: number }>,
  totalKes: number,
): HTMLElement {
  return h(
    'div',
    { class: 'risk', role: 'group', 'aria-label': 'Portfolio at risk, by how late' },
    h(
      'div',
      { class: 'risk-bar', 'aria-hidden': 'true' },
      ...BUCKETS.map((b) => {
        const span = h('span', { class: RISK_CLASS[b] });
        span.style.setProperty(
          '--w',
          String(totalKes > 0 ? buckets[b].outstandingKes / totalKes : 0),
        );
        return span;
      }),
    ),
    h(
      'ul',
      { class: 'risk-legend' },
      ...BUCKETS.map((b) =>
        h(
          'li',
          null,
          h('span', { class: `swatch ${RISK_CLASS[b]}`, 'aria-hidden': 'true' }),
          h('span', null, BUCKET_LABEL[b]),
          h('span', { class: 'num' }, formatKes(buckets[b].outstandingKes)),
          h(
            'span',
            { class: 'num muted' },
            `${plural(buckets[b].plans, 'plan')}, ${buckets[b].percent}%`,
          ),
        ),
      ),
    ),
  );
}

// ---- dialog ----------------------------------------------------------------------------------------------

/** A native <dialog>: focus is trapped, Escape closes, focus returns to what opened it. */
export function openDialog(
  title: string,
  build: (close: () => void) => Child[],
): HTMLDialogElement {
  const opener = document.activeElement as HTMLElement | null;
  const dlg = h('dialog', { 'aria-labelledby': 'dlg-title' });
  const close = () => dlg.close();
  dlg.append(
    h('div', { class: 'dialog-body' }, h('h2', { id: 'dlg-title' }, title), ...build(close)),
  );
  dlg.addEventListener('close', () => {
    dlg.remove();
    opener?.focus?.();
  });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

export function confirmDialog(
  title: string,
  body: Child[],
  confirmLabel: string,
  onConfirm: () => Promise<void> | void,
  danger = false,
): void {
  openDialog(title, (close) => {
    const err = h('div');
    const ok = button(confirmLabel, { kind: danger ? 'danger' : 'primary' });
    ok.addEventListener('click', async () => {
      ok.disabled = true;
      try {
        await onConfirm();
        close();
      } catch (e) {
        err.replaceChildren(
          notice('bad', 'That did not work', e instanceof Error ? e.message : String(e)),
        );
        ok.disabled = false;
      }
    });
    return [
      ...body,
      err,
      h('div', { class: 'dialog-actions' }, button(S.common.cancel, { onclick: close }), ok),
    ];
  });
}

// ---- forms ------------------------------------------------------------------------------------------------

export type FieldKind =
  | 'text'
  | 'tel'
  | 'password'
  | 'kes'
  | 'int'
  | 'date'
  | 'month'
  | 'select'
  | 'textarea'
  | 'checkbox'
  | 'search';

export interface FieldSpec {
  name: string;
  label: string;
  kind?: FieldKind;
  hint?: string;
  value?: string | number | boolean;
  required?: boolean;
  options?: { value: string; label: string }[];
  autocomplete?: string;
  inputmode?: 'numeric' | 'tel' | 'text' | 'decimal';
  enterkeyhint?: 'next' | 'done' | 'go' | 'send';
  maxlength?: number;
  min?: number;
  max?: number;
  prefix?: string;
  /** Extra check run on blur and submit. Return a message, or null when fine. */
  validate?: (value: string) => string | null;
}

interface Built {
  spec: FieldSpec;
  root: HTMLElement;
  input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  error: HTMLElement;
  setError: (msg: string | null) => void;
  read: () => string;
}

function buildField(spec: FieldSpec): Built {
  const id = nextId('f');
  const errId = `${id}-err`;
  const hintId = `${id}-hint`;
  const kind = spec.kind ?? 'text';
  const describedBy = [spec.hint ? hintId : '', errId].filter(Boolean).join(' ');
  let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  if (kind === 'select') {
    input = h(
      'select',
      { id, name: spec.name, 'aria-describedby': describedBy, required: spec.required },
      ...(spec.options ?? []).map((o) =>
        h('option', { value: o.value, selected: String(spec.value ?? '') === o.value }, o.label),
      ),
    );
  } else if (kind === 'textarea') {
    input = h('textarea', {
      id,
      name: spec.name,
      'aria-describedby': describedBy,
      maxlength: spec.maxlength,
      required: spec.required,
      rows: 4,
    });
    input.value = String(spec.value ?? '');
  } else if (kind === 'checkbox') {
    input = h('input', {
      id,
      name: spec.name,
      type: 'checkbox',
      'aria-describedby': describedBy,
      checked: spec.value === true,
    });
  } else {
    input = h('input', {
      id,
      name: spec.name,
      type:
        kind === 'date'
          ? 'date'
          : kind === 'month'
            ? 'month'
            : kind === 'password'
              ? 'password'
              : kind === 'tel'
                ? 'tel'
                : kind === 'search'
                  ? 'search'
                  : 'text',
      'aria-describedby': describedBy,
      autocomplete: spec.autocomplete ?? 'off',
      inputmode:
        spec.inputmode ??
        (kind === 'kes' || kind === 'int' ? 'numeric' : kind === 'tel' ? 'tel' : undefined),
      enterkeyhint: spec.enterkeyhint,
      maxlength: spec.maxlength,
      min: spec.min,
      max: spec.max,
      required: spec.required,
      autocapitalize: kind === 'text' ? undefined : 'off',
      spellcheck: kind === 'text' ? undefined : 'false',
      value: spec.value === undefined ? undefined : String(spec.value),
    });
  }
  const error = h('p', { id: errId, class: 'field-error', hidden: true });
  const setError = (msg: string | null) => {
    error.textContent = msg ?? '';
    error.hidden = msg === null;
    if (msg) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  };
  const control: Child =
    kind === 'kes' && spec.prefix !== ''
      ? h('div', { class: 'input-prefix' }, h('span', { 'aria-hidden': 'true' }, 'KES'), input)
      : input;
  const root =
    kind === 'checkbox'
      ? h(
          'div',
          { class: 'field' },
          h('div', { class: 'check' }, input, h('label', { for: id }, spec.label)),
          spec.hint ? h('p', { id: hintId, class: 'hint' }, spec.hint) : null,
          error,
        )
      : h(
          'div',
          { class: 'field' },
          h(
            'label',
            { for: id },
            spec.label,
            spec.required ? '' : h('span', { class: 'muted' }, ' (optional)'),
          ),
          spec.hint ? h('p', { id: hintId, class: 'hint' }, spec.hint) : null,
          control,
          error,
        );
  const read = () =>
    kind === 'checkbox' ? String((input as HTMLInputElement).checked) : input.value.trim();
  return { spec, root, input, error, setError, read };
}

function check(f: Built): string | null {
  const v = f.read();
  const kind = f.spec.kind ?? 'text';
  if (kind === 'checkbox') return f.spec.required && v !== 'true' ? S.errors.tick : null;
  if (v === '') return f.spec.required ? S.errors.required : null;
  if (kind === 'kes') {
    const n = parseKes(v);
    if (n === null) return S.errors.wholeShillings;
    if (f.spec.min !== undefined && n < f.spec.min) return S.errors.atLeast(f.spec.min);
    if (f.spec.max !== undefined && n > f.spec.max) return S.errors.atMost(f.spec.max);
  }
  if (kind === 'int') {
    if (!/^\d{1,9}$/.test(v)) return S.errors.wholeNumber;
    const n = Number(v);
    if (f.spec.min !== undefined && n < f.spec.min) return S.errors.atLeastN(f.spec.min);
    if (f.spec.max !== undefined && n > f.spec.max) return S.errors.atMostN(f.spec.max);
  }
  if (kind === 'date' && !isDate(v)) return S.errors.date;
  if (kind === 'month' && !isPeriod(v)) return S.errors.month;
  return f.spec.validate?.(v) ?? null;
}

export interface FormApi {
  el: HTMLFormElement;
  values: () => Record<string, string>;
  set: (name: string, value: string) => void;
  field: (name: string) => Built;
}

/**
 * A form that validates on blur and on submit, keeps what was typed when something is wrong, moves
 * focus to the first problem, names the problem next to the field, disables the button while saving
 * and uses one idempotency key per distinct body, so a double tap or a retry cannot create twice.
 */
export function buildForm(opts: {
  name: string;
  fields: FieldSpec[];
  submitLabel: string;
  /** Receives parsed raw strings and the idempotency key for this exact body. Throw ApiError to show its message. */
  onSubmit: (values: Record<string, string>, key: string) => Promise<void>;
  cancel?: { label: string; onclick: () => void };
  extra?: Child;
  rows?: string[][];
}): FormApi {
  const built = opts.fields.map(buildField);
  const byName = new Map(built.map((b) => [b.spec.name, b]));
  const keys = new Map<string, string>();
  const summary = h('div', { 'aria-live': 'assertive' });
  const submit = button(opts.submitLabel, { kind: 'primary', type: 'submit' });
  const layout: Child[] = opts.rows
    ? opts.rows.map((names) =>
        names.length > 1
          ? h('div', { class: 'form-row' }, ...names.map((n) => (byName.get(n) as Built).root))
          : (byName.get(names[0] as string) as Built).root,
      )
    : built.map((b) => b.root);
  const form = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': opts.name },
    summary,
    ...layout,
    opts.extra ?? null,
    h(
      'div',
      { class: 'cluster' },
      submit,
      opts.cancel ? button(opts.cancel.label, { onclick: opts.cancel.onclick }) : null,
    ),
  );
  const values = () => Object.fromEntries(built.map((b) => [b.spec.name, b.read()]));

  for (const b of built) {
    b.input.addEventListener('blur', () => {
      if (b.read() !== '' || b.error.hidden === false) b.setError(check(b));
    });
    b.input.addEventListener('input', () => {
      if (!b.error.hidden) b.setError(check(b));
    });
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    summary.replaceChildren();
    let first: Built | null = null;
    for (const b of built) {
      const msg = check(b);
      b.setError(msg);
      if (msg && !first) first = b;
    }
    if (first) {
      const count = built.filter((b) => !b.error.hidden).length;
      summary.replaceChildren(notice('bad', S.errors.fixCount(count)));
      announce(S.errors.fixCount(count));
      first.input.focus();
      return;
    }
    submit.disabled = true;
    const original = submit.textContent;
    submit.textContent = S.common.saving;
    try {
      const v = values();
      await opts.onSubmit(v, keyFor(keys, opts.name, v));
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null;
      const target = apiErr?.field ? byName.get(apiErr.field) : undefined;
      const message = err instanceof Error ? err.message : String(err);
      if (target) {
        target.setError(message);
        target.input.focus();
      } else {
        const n = notice('bad', S.errors.notSaved, message);
        n.setAttribute('tabindex', '-1');
        summary.replaceChildren(n);
        n.focus();
      }
    } finally {
      submit.disabled = false;
      submit.textContent = original;
    }
  });

  return {
    el: form,
    values,
    set: (name, value) => {
      const b = byName.get(name);
      if (b) b.input.value = value;
    },
    field: (name) => byName.get(name) as Built,
  };
}

export const amountText = (n: number): string => formatAmount(n);

/** Copy to the clipboard, falling back to selecting the text when the browser blocks it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
