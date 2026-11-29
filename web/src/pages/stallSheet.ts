import type { VerifyView } from '../../../server/domain/receipts.ts';
import type { PayRequestView } from '../../../server/domain/payRequests.ts';
import type { RecordResult } from '../../../server/domain/charge.ts';
import { SCENARIOS } from '../../../server/gateway/simulator.ts';
import type { PeriodKind } from '../../../shared/fees.ts';
import { SANDBOX_CHARGE_KES, type ProviderId } from '../../../shared/gateway.ts';
import { api, ApiError, keyFor, newKey } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import { button, buildForm, confirmDialog, notice, openDialog } from '../lib/components.ts';
import { h, nextId, replace, type Child } from '../lib/dom.ts';
import { formatDate, formatKes } from '../lib/format.ts';
import type { Outbox } from '../lib/outbox.ts';
import { failureNotice, progressPanel } from '../lib/payProgress.ts';
import { receiptSheet, statusNotice } from '../lib/receiptView.ts';
import { S } from '../strings.ts';

const T = S.stall;
const P = S.pay;

interface Option {
  kind: PeriodKind;
  label: string;
  amountKes: number;
  coversFrom: string | null;
  coversTo: string | null;
  marketDays: number;
  available: boolean;
  reason: string | null;
}
interface StallDetail {
  stall: {
    id: number;
    no: string;
    sectionName: string;
    traderName: string | null;
    phoneMasked: string | null;
    hasPhone: boolean;
  };
  today: string;
  creditKes: number;
  options: Option[];
  requests: PayRequestView[];
  recent: (VerifyView | null)[];
}

export interface SheetContext {
  stallId: number;
  /** The collector's pending (not yet submitted) cash for this stall, if any. */
  queued: boolean;
  outbox: Outbox;
  holding: () => boolean;
  allowScenarios: boolean;
  providers: ProviderId[];
  /** Called after anything that changed what the list shows, so every balance on the page behind updates. */
  changed: () => void;
}

/**
 * The bottom sheet for one stall. The fee is shown and cannot be edited: it comes from the schedule on the server.
 * Taking cash needs a confirmation that names the amount; a prompt shows "confirming" until M-Pesa verifies it.
 */
export async function openStallSheet(c: SheetContext): Promise<void> {
  const d = await api.get<StallDetail>(`/api/stalls/${c.stallId}`);
  openDialog(T.title(d.stall.no), (close) => {
    const body = h('div', { class: 'stack sheet-body' });
    const draw = (): void => replace(body, ...content());

    function content(): Child[] {
      const people = h(
        'p',
        { class: 'muted' },
        [d.stall.traderName ?? 'No trader on record', d.stall.sectionName, d.stall.phoneMasked]
          .filter(Boolean)
          .join(' · '),
      );
      const paidToday =
        d.recent.find(
          (r): r is VerifyView =>
            !!r && r.status === 'valid' && r.coversFrom <= d.today && r.coversTo >= d.today,
        ) ?? null;
      const waiting = d.requests[0] ?? null;
      const parts: Child[] = [
        people,
        d.creditKes > 0 ? notice('info', null, T.credit(formatKes(d.creditKes))) : null,
      ];

      if (waiting) {
        parts.push(
          progressPanel({
            first: waiting,
            fetchState: (id) =>
              api.get<PayRequestView>(`/api/pay/requests/${encodeURIComponent(id)}`),
            onChange: () => c.changed(),
            actions: (v) =>
              v.status === 'pending' || v.status === 'creating'
                ? [
                    button(T.cancelPrompt, {
                      onclick: async () => {
                        await api.post(`/api/pay/requests/${encodeURIComponent(v.id)}/abandon`, {});
                        toast('Prompt cancelled.');
                        c.changed();
                        close();
                      },
                    }),
                    h('p', { class: 'hint' }, T.cancelPromptHint),
                  ]
                : [button(S.common.close, { onclick: close })],
          }),
        );
        return parts;
      }

      if (paidToday) parts.push(statusNotice(paidToday), receiptSheet(paidToday));
      else if (c.queued) parts.push(notice('info', S.outbox.queued, S.outbox.noReceipt));
      else {
        const open = d.options.filter((o) => o.available);
        parts.push(
          open.length === 0
            ? notice('warn', T.unavailable, d.options[0]?.reason ?? '')
            : actions(open),
        );
      }
      const recent = d.recent.filter((r): r is VerifyView => !!r);
      if (recent.length > 0 && !paidToday)
        parts.push(
          h(
            'details',
            { class: 'fold' },
            h('summary', null, T.recent),
            h(
              'ul',
              null,
              ...recent.map((r) =>
                h(
                  'li',
                  null,
                  `${r.receiptNo} · ${r.kindLabel} · ${formatKes(r.amountKes)} · ${formatDate(r.coversFrom)}`,
                ),
              ),
            ),
          ),
        );
      parts.push(flagForm());
      parts.push(h('div', { class: 'dialog-actions' }, button(S.common.close, { onclick: close })));
      return parts;
    }

    function actions(open: Option[]): HTMLElement {
      const ids = { phone: nextId('ph'), ack: nextId('ack'), scn: nextId('scn') };
      let kind: PeriodKind = open[0]?.kind ?? 'day';
      const chosen = () => open.find((o) => o.kind === kind) ?? (open[0] as Option);
      let provider: ProviderId = 'simulator';
      let other = !d.stall.hasPhone;
      const keys = new Map<string, string>();
      const summary = h('div', { 'aria-live': 'assertive' });

      const fee = h('p', { class: 'fee-line' });
      const syncFee = () =>
        replace(
          fee,
          h('span', null, `${T.fee}: `),
          h('strong', { class: 'nowrap', 'data-testid': 'fee' }, formatKes(chosen().amountKes)),
          chosen().marketDays > 1 ? ` · ${chosen().marketDays} market days` : '',
        );
      syncFee();
      const kindBox =
        open.length > 1
          ? h(
              'fieldset',
              null,
              h('legend', null, T.pickKind),
              ...open.map((o) =>
                h(
                  'div',
                  { class: 'check' },
                  h('input', {
                    type: 'radio',
                    name: 'kind',
                    id: `${ids.ack}-k-${o.kind}`,
                    checked: o.kind === kind,
                    onchange: () => {
                      kind = o.kind;
                      syncFee();
                    },
                  }),
                  h(
                    'label',
                    { for: `${ids.ack}-k-${o.kind}` },
                    `${o.label}: ${formatKes(o.amountKes)}`,
                  ),
                ),
              ),
            )
          : null;

      const phone = h('input', {
        id: ids.phone,
        name: 'phone',
        type: 'tel',
        inputmode: 'tel',
        autocomplete: 'off',
        enterkeyhint: 'go',
      });
      const phoneErr = h('p', { class: 'field-error', hidden: true });
      const phoneField = h(
        'div',
        { class: 'field', hidden: !other },
        h('label', { for: ids.phone }, T.phone2),
        phone,
        phoneErr,
      );
      const useOther = d.stall.hasPhone
        ? h(
            'div',
            { class: 'cluster' },
            h('span', null, T.promptTo(d.stall.phoneMasked ?? '')),
            button(T.otherNumber, {
              small: true,
              onclick: () => {
                other = true;
                phoneField.hidden = false;
                phone.focus();
              },
            }),
          )
        : h('p', { class: 'muted' }, T.noPhone);
      const providerSel = h(
        'select',
        {
          id: `${ids.ack}-prov`,
          'aria-label': P.how,
          onchange: (e: Event) => {
            provider = (e.target as HTMLSelectElement).value as ProviderId;
            sandboxBox.hidden = provider !== 'sandbox';
            scn.hidden = !c.allowScenarios || provider === 'sandbox';
          },
        },
        ...c.providers.map((p) =>
          h(
            'option',
            { value: p },
            p === 'simulator' ? P.simulator : p === 'gateway' ? P.gateway : P.sandbox,
          ),
        ),
      );
      const ack = h('input', { id: ids.ack, type: 'checkbox' });
      const ackErr = h('p', { class: 'field-error', hidden: true });
      const sandboxBox = h(
        'div',
        { class: 'stack-s', hidden: true },
        notice('warn', null, `${P.sandboxHint} (${formatKes(SANDBOX_CHARGE_KES)})`),
        h('div', { class: 'check' }, ack, h('label', { for: ids.ack }, P.sandboxAck)),
        ackErr,
      );
      const scenario = h(
        'select',
        { id: ids.scn },
        ...SCENARIOS.map((s) => h('option', { value: s }, P.scenarios[s] ?? s)),
      );
      const scn = h(
        'div',
        { class: 'field', hidden: !c.allowScenarios },
        h('label', { for: ids.scn }, P.outcome),
        scenario,
      );
      const more = h(
        'details',
        { class: 'fold' },
        h('summary', null, P.how),
        providerSel,
        sandboxBox,
        scn,
      );
      const prompt = button(T.prompt, { kind: 'primary', block: true });
      const cash = button(T.cash, { block: true });
      const credit =
        d.creditKes >= chosen().amountKes ? button(T.useCredit, { block: true }) : null;

      prompt.addEventListener('click', async () => {
        replace(summary);
        phoneErr.hidden = true;
        if (other && phone.value.trim() === '') {
          phoneErr.textContent = S.errors.phone;
          phoneErr.hidden = false;
          phone.focus();
          return;
        }
        if (provider === 'sandbox' && !ack.checked) {
          ackErr.textContent = S.errors.tick;
          ackErr.hidden = false;
          return;
        }
        if (!navigator.onLine) {
          replace(summary, notice('warn', null, S.outbox.offlineNow, ' A prompt needs signal.'));
          return;
        }
        prompt.disabled = true;
        try {
          const req = {
            stallId: d.stall.id,
            kind,
            ...(other ? { phone: phone.value } : {}),
            provider,
            ...(c.allowScenarios && provider !== 'sandbox' ? { scenario: scenario.value } : {}),
            sandboxAcknowledged: provider === 'sandbox' && ack.checked,
          };
          const view = await api.post<PayRequestView>(
            '/api/charges/prompt',
            req,
            keyFor(keys, 'prompt', req),
          );
          d.requests = [view];
          c.changed();
          draw();
        } catch (err) {
          if (err instanceof ApiError && err.field === 'phone') {
            phoneErr.textContent = err.message;
            phoneErr.hidden = false;
            phone.focus();
          } else {
            const n = failureNotice(err);
            n.setAttribute('tabindex', '-1');
            replace(summary, n);
            n.focus();
          }
          prompt.disabled = false;
        }
      });

      cash.addEventListener('click', () => {
        replace(summary);
        const amount = formatKes(chosen().amountKes);
        confirmDialog(
          T.cashConfirmTitle,
          [h('p', null, T.cashConfirmBody(amount, d.stall.no))],
          T.cash,
          async () => {
            if (c.holding() || !navigator.onLine) {
              c.outbox.add({
                key: newKey(),
                stallId: d.stall.id,
                stallNo: d.stall.no,
                kind,
                amountKes: chosen().amountKes,
                collectedAt: Date.now(),
              });
              toast(`${S.outbox.queued}: ${d.stall.no}, ${amount}.`);
              c.changed();
              close();
              return;
            }
            const r = await api.post<RecordResult>(
              '/api/charges/cash',
              { stallId: d.stall.id, kind },
              keyFor(keys, 'cash', { kind }),
            );
            c.changed();
            if (r.outcome === 'held') {
              replace(summary, notice('warn', null, T.cashHeld));
              return;
            }
            toast(T.cashDone(d.stall.no, formatKes(r.amountKes)));
            Object.assign(d, await api.get<StallDetail>(`/api/stalls/${c.stallId}`));
            draw();
          },
        );
      });
      credit?.addEventListener('click', async () => {
        try {
          const r = await api.post<RecordResult>(
            '/api/charges/credit',
            { stallId: d.stall.id, kind },
            keyFor(keys, 'credit', { kind }),
          );
          c.changed();
          toast(
            r.outcome === 'recorded' ? T.cashDone(d.stall.no, formatKes(r.amountKes)) : T.cashHeld,
          );
          Object.assign(d, await api.get<StallDetail>(`/api/stalls/${c.stallId}`));
          draw();
        } catch (err) {
          replace(summary, failureNotice(err));
        }
      });

      return h(
        'div',
        { class: 'stack' },
        summary,
        fee,
        kindBox,
        h('div', { class: 'stack-s action-stack' }, useOther, phoneField, prompt, cash, credit),
        more,
      );
    }

    function flagForm(): HTMLElement {
      const form = buildForm({
        name: 'Flag a stall',
        submitLabel: T.flagSend,
        fields: [
          {
            name: 'reason',
            label: T.flag,
            kind: 'textarea',
            required: true,
            maxlength: 200,
            hint: T.flagHint,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/stalls/${d.stall.id}/flag`, { reason: v.reason }, key);
          toast(T.flagDone);
          announce(T.flagDone);
          c.changed();
          form.el.hidden = true;
        },
      });
      return h('details', { class: 'fold' }, h('summary', null, T.flag), form.el);
    }

    draw();
    return [body];
  });
}
