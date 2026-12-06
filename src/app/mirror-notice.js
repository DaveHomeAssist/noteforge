// The GitHub Pages mirror and systembydave.com/noteforge/ are separate origins,
// so each keeps its own notes in browser storage. On the mirror, say so once and
// point to the main copy and to Export JSON, so nobody thinks notes were lost
// when they switch hosts. Dismissal is remembered on this origin only.
import { icon } from '../ui/icons.js';

const KEY = 'noteforge:mirror-notice-dismissed';
const CANONICAL = 'https://systembydave.com/noteforge/';

export function showMirrorNotice() {
  try {
    if (localStorage.getItem(KEY)) return;
  } catch {
    /* storage blocked: still show the notice */
  }
  const bar = document.createElement('div');
  bar.className = 'storage-error storage-error--upgrade';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'About this copy of NoteForge');
  const msg = document.createElement('span');
  const link = document.createElement('a');
  link.href = CANONICAL;
  link.textContent = 'systembydave.com/noteforge';
  link.style.color = 'inherit';
  msg.append(
    'This is the NoteForge mirror. Notes saved here stay on this site only. The main copy is ',
    link,
    '. To move notes, use Export JSON here and Import JSON there.',
  );
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'storage-error__close';
  close.setAttribute('aria-label', 'Dismiss');
  close.innerHTML = icon('x');
  close.addEventListener('click', () => {
    bar.remove();
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* not remembered; shows again next visit */
    }
  });
  bar.append(msg, close);
  document.body.appendChild(bar);
}
