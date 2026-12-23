// Element helpers shared by the Collections views.
import { icon } from '../ui/icons.js';

/** Tiny hyperscript: h('button', {onclick, class: 'x'}, 'text', child). */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child != null && child !== false) el.append(child);
  return el;
}

export const opt = (value, label, selected) =>
  h('option', { value, selected: Boolean(selected) && value === selected }, label);
export const options = (names, selected) => names.map((n) => opt(n, n, selected ?? ''));
export const gbtn = (label, onclick, props) =>
  h('button', { type: 'button', class: 'btn btn--ghost', onclick, ...props }, label);

/** A decorative icon as a node. */
export function ic(name) {
  const template = document.createElement('template');
  template.innerHTML = icon(name);
  return template.content.firstChild;
}

export const field = (label, control, hint = null) =>
  h('label', { class: 'cv-field' }, h('span', {}, label), control, hint && h('small', { class: 'muted' }, hint));
