import { DEMO_ACCOUNTS } from '../../../shared/demo.ts';
import type { Demo } from '../demoHandle.ts';
import { ApiError } from '../lib/api.ts';
import { buildForm, notice } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { signIn } from '../lib/session.ts';
import { S } from '../strings.ts';

export function signInPage(
  demo: Demo,
  onDone: () => void,
  message: 'locked' | 'signed_out' | null,
  ready: () => Promise<unknown>,
): HTMLElement {
  const form = buildForm({
    name: 'Sign in',
    submitLabel: S.signin.submit,
    fields: [
      {
        name: 'username',
        label: S.signin.username,
        required: true,
        autocomplete: 'username',
        maxlength: 40,
        enterkeyhint: 'next',
      },
      {
        name: 'pin',
        label: S.signin.pin,
        kind: 'password',
        required: true,
        autocomplete: 'current-password',
        inputmode: 'numeric',
        maxlength: 12,
        hint: S.signin.pinHint,
        enterkeyhint: 'go',
      },
    ],
    onSubmit: async (v) => {
      try {
        // The database engine loads the first time it is needed; sign-in waits for it.
        await ready();
        await signIn(v.username as string, v.pin as string);
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) throw new ApiError(429, e.code, e.message);
        throw e;
      }
      onDone();
    },
  });
  // Start loading the engine as soon as someone begins to sign in, so the button does not wait for a download.
  form.el.addEventListener('focusin', () => void ready(), { once: true });

  const accounts = h(
    'ul',
    { class: 'accounts' },
    ...DEMO_ACCOUNTS.map((a) =>
      h(
        'li',
        null,
        h('div', null, h('strong', null, a.label), h('p', { class: 'muted' }, a.note)),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--small',
            'aria-label': `${S.signin.useAccount}: ${a.label}`,
            onclick: () => {
              form.set('username', a.username);
              form.set('pin', demo.pin);
              form.field('pin').input.focus();
            },
          },
          S.signin.useAccount,
        ),
      ),
    ),
  );

  return h(
    'div',
    { class: 'signin' },
    h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.signin.heading),
      h('p', { class: 'muted' }, S.signin.lead),
      message
        ? notice('info', null, message === 'locked' ? S.signin.locked : S.signin.signedOut)
        : null,
    ),
    form.el,
    h(
      'section',
      { class: 'stack-s', 'aria-labelledby': 'demo-acc' },
      h('h2', { id: 'demo-acc' }, S.signin.accounts),
      h('p', { class: 'muted' }, `${S.signin.pinIs}: `, h('strong', { class: 'mono' }, demo.pin)),
      accounts,
    ),
    h('p', { class: 'hint' }, S.signin.notLegal),
  );
}
