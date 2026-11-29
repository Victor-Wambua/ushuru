/**
 * A tiny DOM builder. Everything goes in as text nodes or attributes, never as HTML, so nothing a
 * tenant or a statement contains can become markup.
 */
export type Child = Node | string | number | null | undefined | false | Child[];

type Props = {
  class?: string;
  id?: string;
  /** Any attribute: aria-*, data-*, href, type, name, value ... */
  [attr: string]: unknown;
};

const EVENT = /^on[a-z]+$/;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (EVENT.test(k) && typeof v === 'function')
        el.addEventListener(k.slice(2), v as EventListener);
      else if (k === 'class') el.className = String(v);
      else if (k === 'value' && 'value' in el)
        (el as unknown as { value: string }).value = String(v);
      else if (
        k === 'checked' ||
        k === 'disabled' ||
        k === 'required' ||
        k === 'open' ||
        k === 'hidden' ||
        k === 'selected' ||
        k === 'readOnly'
      )
        (el as unknown as Record<string, unknown>)[k] = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(parent: Node, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(parent, c);
    else
      parent.appendChild(
        typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c,
      );
  }
}

export function clear(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

export function replace(node: Node, ...children: Child[]): void {
  clear(node);
  append(node, children);
}

let uid = 0;
export const nextId = (prefix: string): string => `${prefix}-${++uid}`;
