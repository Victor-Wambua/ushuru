import { h } from '../lib/dom.ts';
import { pageHead } from '../lib/components.ts';
import { current } from '../lib/session.ts';
import { homeFor } from '../shell.ts';
import { S } from '../strings.ts';

const H = S.home;

export function homePage(): HTMLElement {
  const me = current();
  const entry = (href: string, title: string, body: string) =>
    h(
      'li',
      null,
      h('a', { class: 'entry', href }, h('strong', null, title), h('span', null, body)),
    );
  return h(
    'div',
    { class: 'stack' },
    pageHead(H.title, H.lead),
    h(
      'ul',
      { class: 'entries' },
      entry('#/pay', H.payTitle, H.payBody),
      entry('#/verify', H.verifyTitle, H.verifyBody),
      me
        ? entry(
            `#${homeFor(me.user.role)}`,
            `Open your work: ${S.roles[me.user.role]}`,
            `Signed in as ${me.user.name}.`,
          )
        : entry('#/signin', H.staffTitle, H.staffBody),
    ),
    h(
      'section',
      { class: 'stack-s', 'aria-labelledby': 'try-h' },
      h('h2', { id: 'try-h' }, S.demo.tryTitle),
      h('ol', null, ...S.demo.steps.map((s) => h('li', null, s))),
    ),
    h(
      'section',
      { class: 'stack-s', 'aria-labelledby': 'what-h' },
      h('h2', { id: 'what-h' }, H.what),
      h('ul', null, ...H.whatLines.map((l) => h('li', null, l))),
    ),
  );
}
