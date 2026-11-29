import type { PayRequestView } from '../../../server/domain/payRequests.ts';
import { SCENARIOS } from '../../../server/gateway/simulator.ts';
import type { PeriodKind } from '../../../shared/fees.ts';
import { SANDBOX_CHARGE_KES, type ProviderId } from '../../../shared/gateway.ts';
import { api, ApiError, keyFor } from '../lib/api.ts';
import { buildForm, button, notice } from '../lib/components.ts';
import { h, nextId, replace } from '../lib/dom.ts';
import { formatDate, formatKes } from '../lib/format.ts';
import { failureNotice, progressPanel } from '../lib/payProgress.ts';
import { refresh } from '../lib/router.ts';
import { S } from '../strings.ts';

const P = S.pay;
const PENDING = 'ushuru:pay-pending';

interface Quote {
  market: { code: string; name: string };
  stall: { no: string; section: string; typeLabel: string };
  traderInitial: string | null;
  today: string;
  options: {
    kind: PeriodKind;
    label: string;
    amountKes: number;
    coversFrom: string | null;
    coversTo: string | null;
    marketDays: number;
    available: boolean;
    reason: string | null;
  }[];
}
interface Markets {
  markets: { code: string; name: string; exampleStall: string | null }[];
  providers: ProviderId[];
  allowScenarios: boolean;
  today: string;
}

const remember = (v: { id: string; token: string }): void => {
  try {
    sessionStorage.setItem(PENDING, JSON.stringify(v));
  } catch {
    /* a reload then starts again */
  }
};
const forget = (): void => {
  try {
    sessionStorage.removeItem(PENDING);
  } catch {
    /* nothing to forget */
  }
};

function followPayment(stage: HTMLElement, first: PayRequestView & { token: string | null }): void {
  const token = first.token ?? '';
  remember({ id: first.id, token });
  replace(
    stage,
    progressPanel({
      first,
      fetchState: (id) =>
        api.get<PayRequestView>(
          `/api/public/pay/${encodeURIComponent(id)}?token=${encodeURIComponent(token)}`,
        ),
      onPaid: () => forget(),
      onChange: (v) => {
        if (['failed', 'cancelled', 'timed_out', 'needs_review'].includes(v.status)) forget();
      },
      actions: (v) =>
        ['succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review', 'abandoned'].includes(
          v.status,
        )
          ? [
              button(v.status === 'succeeded' ? P.another : P.tryAgain, {
                kind: 'primary',
                onclick: () => refresh(),
              }),
            ]
          : [],
    }),
  );
  (stage.querySelector('.progress') as HTMLElement | null)?.focus();
}

export async function payPage(query: URLSearchParams): Promise<HTMLElement> {
  const info = await api.get<Markets>('/api/public/markets');
  const stage = h('div', { class: 'stack', 'aria-live': 'polite' });
  const root = h(
    'div',
    { class: 'stack narrow' },
    h(
      'div',
      { class: 'page-head' },
      h('div', null, h('h1', { id: 'page-title', tabindex: '-1' }, P.title), h('p', null, P.lead)),
    ),
    !navigator.onLine ? notice('warn', null, P.offline) : null,
    stage,
  );

  // A reload in the middle of a payment picks it up again.
  try {
    const raw = sessionStorage.getItem(PENDING);
    if (raw) {
      const p = JSON.parse(raw) as { id: string; token: string };
      const view = await api.get<PayRequestView>(
        `/api/public/pay/${encodeURIComponent(p.id)}?token=${encodeURIComponent(p.token)}`,
      );
      if (
        view.status === 'pending' ||
        view.status === 'creating' ||
        (view.status === 'succeeded' && view.receipt)
      ) {
        followPayment(stage, { ...view, token: p.token });
        return root;
      }
      forget();
    }
  } catch {
    forget();
  }

  const exampleFor = (code: string): string | null =>
    info.markets.find((m) => m.code === code)?.exampleStall ?? null;

  const lookup = buildForm({
    name: 'Find the stall',
    submitLabel: P.look,
    fields: [
      {
        name: 'market',
        label: P.market,
        kind: 'select',
        required: true,
        value: query.get('market') ?? info.markets[0]?.code ?? '',
        options: info.markets.map((m) => ({ value: m.code, label: m.name })),
      },
      {
        name: 'stall',
        label: P.stall,
        required: true,
        hint: P.stallHint(exampleFor(query.get('market') ?? info.markets[0]?.code ?? '')),
        value: query.get('stall') ?? '',
        maxlength: 4,
        autocomplete: 'off',
        enterkeyhint: 'go',
      },
    ],
    onSubmit: async (v) => {
      let quote: Quote;
      try {
        quote = await api.get<Quote>(
          `/api/public/quote?market=${encodeURIComponent(v.market as string)}&stall=${encodeURIComponent(v.stall as string)}`,
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 404)
          throw new ApiError(422, 'not_found', P.notFound, 'stall');
        throw e;
      }
      showQuote(quote);
    },
  });
  lookup.field('stall').input.setAttribute('autocapitalize', 'characters');
  // The example under the stall box names a stall that exists in the market chosen.
  const stallHint = lookup.field('stall').root.querySelector('.hint');
  lookup.field('market').input.addEventListener('change', () => {
    if (stallHint)
      stallHint.textContent = P.stallHint(
        exampleFor((lookup.field('market').input as HTMLSelectElement).value),
      );
  });
  replace(stage, lookup.el);

  function showQuote(q: Quote): void {
    const ids = { phone: nextId('ph'), ack: nextId('ack'), scn: nextId('scn') };
    const keys = new Map<string, string>();
    const firstOpen = q.options.find((o) => o.available)?.kind ?? 'day';
    let kind: PeriodKind = firstOpen;
    let provider: ProviderId = 'simulator';
    const phone = h('input', {
      id: ids.phone,
      name: 'phone',
      type: 'tel',
      inputmode: 'tel',
      autocomplete: 'tel',
      enterkeyhint: 'go',
      'aria-describedby': `${ids.phone}-hint ${ids.phone}-err`,
    });
    const phoneErr = h('p', { id: `${ids.phone}-err`, class: 'field-error', hidden: true });
    const ack = h('input', { id: ids.ack, type: 'checkbox' });
    const ackErr = h('p', { class: 'field-error', hidden: true });
    const ackBox = h(
      'div',
      { class: 'stack-s', hidden: true },
      notice(
        'warn',
        'Before you use the sandbox',
        'This sends a real prompt to a real phone. Use only your own number.',
      ),
      h('div', { class: 'check' }, ack, h('label', { for: ids.ack }, P.sandboxAck)),
      ackErr,
    );
    const scenario = h(
      'select',
      { id: ids.scn },
      ...SCENARIOS.map((s) => h('option', { value: s }, P.scenarios[s] ?? s)),
    );
    const scenarioBox = h(
      'div',
      { class: 'field', hidden: !info.allowScenarios },
      h('label', { for: ids.scn }, P.outcome),
      scenario,
    );
    const summary = h('div', { 'aria-live': 'assertive' });
    const sandboxNote = h(
      'p',
      { class: 'hint', hidden: true },
      `This charges a flat ${formatKes(SANDBOX_CHARGE_KES)} test, whatever the fee. It is kept out of the fee total.`,
    );
    const syncProvider = () => {
      ackBox.hidden = provider !== 'sandbox';
      sandboxNote.hidden = provider !== 'sandbox';
      scenarioBox.hidden = !info.allowScenarios || provider === 'sandbox';
    };
    const submit = button(P.send, { kind: 'primary', type: 'submit', block: true });

    const kindGroup = h(
      'fieldset',
      null,
      h('legend', null, P.choose),
      ...q.options.map((o) =>
        h(
          'div',
          { class: 'check' },
          h('input', {
            type: 'radio',
            name: 'kind',
            id: `${ids.ack}-k-${o.kind}`,
            value: o.kind,
            checked: o.kind === firstOpen,
            disabled: !o.available,
            onchange: () => (kind = o.kind),
          }),
          h(
            'label',
            { for: `${ids.ack}-k-${o.kind}` },
            h('strong', { class: 'nowrap' }, `${o.label}: ${formatKes(o.amountKes)}`),
            h('br'),
            h(
              'span',
              { class: 'muted' },
              o.available && o.coversFrom && o.coversTo
                ? P.covers(formatDate(o.coversFrom), formatDate(o.coversTo), o.marketDays)
                : `${P.notAvailable}: ${o.reason ?? ''}`,
            ),
          ),
        ),
      ),
    );
    const providerBox = h(
      'fieldset',
      null,
      h('legend', null, P.how),
      ...(info.providers as ProviderId[]).map((p) =>
        h(
          'div',
          { class: 'check' },
          h('input', {
            type: 'radio',
            name: 'provider',
            id: `${ids.ack}-p-${p}`,
            value: p,
            checked: p === 'simulator',
            onchange: () => {
              provider = p;
              syncProvider();
            },
          }),
          h(
            'label',
            { for: `${ids.ack}-p-${p}` },
            h(
              'strong',
              null,
              p === 'simulator' ? P.simulator : p === 'gateway' ? P.gateway : P.sandbox,
            ),
            h('br'),
            h(
              'span',
              { class: 'muted' },
              p === 'simulator' ? P.simulatorHint : p === 'gateway' ? P.gatewayHint : P.sandboxHint,
            ),
          ),
        ),
      ),
    );

    const form = h(
      'form',
      { class: 'form', novalidate: true, 'aria-label': 'Pay the fee' },
      summary,
      h(
        'div',
        { class: 'notice notice--info' },
        h('strong', null, `${q.market.name}, stall ${q.stall.no}`),
        h('p', null, P.stallFor(q.stall.no, q.stall.section, q.traderInitial)),
        h('p', { class: 'hint' }, P.initialNote),
      ),
      kindGroup,
      h(
        'div',
        { class: 'field' },
        h('label', { for: ids.phone }, P.phone),
        h('p', { class: 'hint', id: `${ids.phone}-hint` }, P.phoneHint),
        phone,
        phoneErr,
      ),
      providerBox,
      sandboxNote,
      ackBox,
      scenarioBox,
      h('div', { class: 'cluster' }, submit, button(S.common.back, { onclick: () => refresh() })),
    );
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submit.disabled) return;
      replace(summary);
      phoneErr.hidden = true;
      phone.removeAttribute('aria-invalid');
      ackErr.hidden = true;
      if (phone.value.trim() === '') {
        phoneErr.textContent = S.errors.phone;
        phoneErr.hidden = false;
        phone.setAttribute('aria-invalid', 'true');
        replace(summary, notice('bad', S.errors.fixCount(1)));
        phone.focus();
        return;
      }
      if (provider === 'sandbox' && !ack.checked) {
        ackErr.textContent = S.errors.tick;
        ackErr.hidden = false;
        ack.focus();
        return;
      }
      submit.disabled = true;
      submit.textContent = P.sending;
      try {
        const body = {
          market: q.market.code,
          stall: q.stall.no,
          kind,
          phone: phone.value,
          provider,
          ...(info.allowScenarios && provider !== 'sandbox' ? { scenario: scenario.value } : {}),
          sandboxAcknowledged: provider === 'sandbox' && ack.checked,
        };
        // One key per distinct request: a double tap or a retry after a lost answer cannot create a second payment.
        const view = await api.post<PayRequestView & { token: string | null }>(
          '/api/public/pay',
          body,
          keyFor(keys, 'pay', { ...body, phone: '' }),
        );
        followPayment(stage, view);
      } catch (err) {
        if (err instanceof ApiError && err.field === 'phone') {
          phoneErr.textContent = err.message;
          phoneErr.hidden = false;
          phone.setAttribute('aria-invalid', 'true');
          phone.focus();
        } else {
          const n = failureNotice(err);
          n.setAttribute('tabindex', '-1');
          replace(summary, n);
          n.focus();
        }
        submit.disabled = false;
        submit.textContent = P.send;
      }
    });
    replace(stage, form);
    (stage.querySelector('input:not([disabled])') as HTMLElement | null)?.focus();
  }

  if (query.get('market') && query.get('stall')) {
    try {
      showQuote(
        await api.get<Quote>(
          `/api/public/quote?market=${encodeURIComponent(query.get('market') as string)}&stall=${encodeURIComponent(query.get('stall') as string)}`,
        ),
      );
    } catch {
      /* the lookup form is showing, with the values filled in */
    }
  }
  return root;
}
