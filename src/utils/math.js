// Formulas: a readable part of LaTeX to MathML, which browsers draw themselves.
// Anything unknown comes out as its own name in an error mark, never as a failure,
// so a formula can be typed step by step. List of commands: docs/spec/nfm.md section 22.

import { escapeHtml } from './helpers.js';

const table = (text) =>
  new Map(
    text
      .trim()
      .split(/\s+/)
      .map((entry) => {
        const at = entry.indexOf('=');
        return [entry.slice(0, at), entry.slice(at + 1)];
      }),
  );
const LETTERS = table(`
alpha=α beta=β gamma=γ delta=δ epsilon=ϵ varepsilon=ε zeta=ζ eta=η theta=θ vartheta=ϑ iota=ι kappa=κ lambda=λ mu=μ nu=ν
xi=ξ pi=π varpi=ϖ rho=ρ varrho=ϱ sigma=σ varsigma=ς tau=τ upsilon=υ phi=ϕ varphi=φ chi=χ psi=ψ omega=ω
Gamma=Γ Delta=Δ Theta=Θ Lambda=Λ Xi=Ξ Pi=Π Sigma=Σ Upsilon=Υ Phi=Φ Psi=Ψ Omega=Ω
infty=∞ partial=∂ nabla=∇ ell=ℓ hbar=ℏ emptyset=∅ varnothing=∅ aleph=ℵ Re=ℜ Im=ℑ angle=∠ degree=° ldots=… cdots=⋯ vdots=⋮ ddots=⋱ dots=…`);
const OPERATORS = table(`
times=× div=÷ cdot=⋅ pm=± mp=∓ ast=∗ star=⋆ circ=∘ bullet=∙ oplus=⊕ otimes=⊗ leq=≤ le=≤ geq=≥ ge=≥ neq=≠ ne=≠ approx=≈ equiv=≡
sim=∼ simeq=≃ cong=≅ propto=∝ ll=≪ gg=≫ in=∈ notin=∉ ni=∋ subset=⊂ subseteq=⊆ supset=⊃ supseteq=⊇ cup=∪ cap=∩ setminus=∖
land=∧ wedge=∧ lor=∨ vee=∨ neg=¬ lnot=¬ forall=∀ exists=∃ to=→ rightarrow=→ leftarrow=← leftrightarrow=↔ Rightarrow=⇒
implies=⟹ Leftarrow=⇐ Leftrightarrow=⇔ iff=⟺ mapsto=↦ uparrow=↑ downarrow=↓ mid=∣ parallel=∥ perp=⊥ colon=: therefore=∴ because=∵
langle=⟨ rangle=⟩ lceil=⌈ rceil=⌉ lfloor=⌊ rfloor=⌋ lbrace={ rbrace=} lvert=| rvert=| lVert=‖ rVert=‖ vert=| Vert=‖ backslash=\\ prime=′`);
const BIG = table(`sum=∑ prod=∏ coprod=∐ bigcup=⋃ bigcap=⋂ bigoplus=⨁ bigotimes=⨂ bigvee=⋁ bigwedge=⋀`);
const INTEGRAL = table(`int=∫ iint=∬ iiint=∭ oint=∮`);
const NAMES = new Set(
  'sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln lg exp det dim ker gcd deg arg hom Pr'.split(' '),
);
const LIMITS = new Set('lim limsup liminf max min sup inf argmax argmin'.split(' '));
const ACCENTS = table(
  `hat=^ widehat=^ bar=¯ overline=¯ vec=→ overrightarrow=→ dot=˙ ddot=¨ tilde=~ widetilde=~ overbrace=⏞`,
);
const UNDER = table(`underline=_ underbrace=⏟`);
const FONTS = { mathbf: 'bold', mathbb: 'double-struck', mathcal: 'script', mathfrak: 'fraktur', boldsymbol: 'bold' };
const SPACES = { ',': 0.17, ':': 0.22, ';': 0.28, '!': -0.17, ' ': 0.25, quad: 1, qquad: 2 };
const FENCES = {
  matrix: ['', ''],
  pmatrix: ['(', ')'],
  bmatrix: ['[', ']'],
  Bmatrix: ['{', '}'],
  vmatrix: ['|', '|'],
  Vmatrix: ['‖', '‖'],
  cases: ['{', ''],
  aligned: ['', ''],
  align: ['', ''],
  array: ['', ''],
};
// Code points where the styled Latin letters start; a few letters stand elsewhere.
const STYLED = {
  bold: [0x1d400, 0x1d41a, 0x1d7ce],
  script: [0x1d49c, 0x1d4b6],
  fraktur: [0x1d504, 0x1d51e],
  'double-struck': [0x1d538, 0x1d552, 0x1d7d8],
};
const ELSEWHERE = {
  'double-struck': { C: 'ℂ', H: 'ℍ', N: 'ℕ', P: 'ℙ', Q: 'ℚ', R: 'ℝ', Z: 'ℤ' },
  script: { B: 'ℬ', E: 'ℰ', F: 'ℱ', H: 'ℋ', I: 'ℐ', L: 'ℒ', M: 'ℳ', R: 'ℛ', e: 'ℯ', g: 'ℊ', o: 'ℴ' },
  fraktur: { C: 'ℭ', H: 'ℌ', I: 'ℑ', R: 'ℜ', Z: 'ℨ' },
};

const styled = (text, font) =>
  [...text]
    .map((char) => {
      const starts = STYLED[font];
      if (ELSEWHERE[font]?.[char]) return ELSEWHERE[font][char];
      const [base, start] = /[A-Z]/.test(char)
        ? [65, starts[0]]
        : /[a-z]/.test(char)
          ? [97, starts[1]]
          : [48, starts[2]];
      return start && /[A-Za-z\d]/.test(char) ? String.fromCodePoint(start + char.charCodeAt(0) - base) : char;
    })
    .join('');

const tag = (name, inside, more = '') => `<${name}${more}>${inside}</${name}>`;
const op = (text, more = '') => tag('mo', escapeHtml(text), more);
const row = (inside) => tag('mrow', inside);

/** LaTeX -> the inside of a <math> element. */
function convert(source) {
  const tokens = source.match(/\\(?:[a-zA-Z]+|[\s\S])|\d+(?:\.\d+)?|\s+|[\s\S]/g) ?? [];
  let at = 0;
  let depth = 0;
  const skip = () => {
    while (/^\s/.test(tokens[at] ?? '')) at += 1;
  };
  const peek = () => {
    skip();
    return tokens[at];
  };
  /** The raw text of a `{group}`. */
  const text = () => {
    if (peek() !== '{') return tokens[at++] ?? '';
    let level = 0;
    let out = '';
    for (; at < tokens.length; at += 1) {
      if (tokens[at] === '{' && level++ === 0) continue;
      if (tokens[at] === '}' && --level === 0) {
        at += 1;
        break;
      }
      out += tokens[at];
    }
    return out;
  };
  /** What a command takes: a group or one thing. */
  const argument = () => {
    if (peek() === '{') {
      at += 1;
      const inside = list((token) => token === '}');
      at += 1;
      return row(inside);
    }
    if (at >= tokens.length) return row('');
    // Without braces a command takes one digit: \frac12 is a half.
    if (/^\d{2}/.test(tokens[at])) tokens.splice(at, 1, tokens[at][0], tokens[at].slice(1));
    return atom();
  };
  const delimiter = () => {
    const token = peek() ?? '';
    at += 1;
    const name = token.slice(1);
    return token === '.' ? '' : token[0] === '\\' ? (OPERATORS.get(name) ?? (name === '|' ? '‖' : name)) : token;
  };

  function grid(name) {
    if (name === 'array') text();
    const rows = [[]];
    const ends = (token) => token === '&' || token === '\\\\' || token === '\\end';
    while (at < tokens.length) {
      rows.at(-1).push(list(ends));
      const token = tokens[at++];
      if (token === '\\\\') {
        if (peek() === '\\end') continue;
        rows.push([]);
      } else if (token === '\\end') {
        text();
        break;
      }
    }
    if (rows.length > 1 && rows.at(-1).join('') === '') rows.pop();
    const [open, close] = FENCES[name] ?? ['', ''];
    const align = /^align/.test(name) ? (c) => (c % 2 ? 'left' : 'right') : name === 'cases' ? () => 'left' : () => '';
    const cells = rows
      .map((cols) =>
        tag('mtr', cols.map((cell, c) => tag('mtd', cell, align(c) && ` class="math-${align(c)}"`)).join('')),
      )
      .join('');
    return row(
      (open && op(open, ' stretchy="true"')) + tag('mtable', cells) + (close && op(close, ' stretchy="true"')),
    );
  }

  function command(name) {
    if (LETTERS.has(name)) return tag('mi', LETTERS.get(name));
    if (OPERATORS.has(name)) return op(OPERATORS.get(name));
    if (BIG.has(name)) return op(BIG.get(name), ' largeop="true"');
    if (INTEGRAL.has(name)) return op(INTEGRAL.get(name), ' largeop="true"');
    if (NAMES.has(name) || LIMITS.has(name)) return tag('mi', name.replace(/^(lim|arg)(?=sup|inf|max|min)/, '$1 '));
    if (name in SPACES) return `<mspace width="${SPACES[name]}em"></mspace>`;
    if (name in FONTS) return tag('mi', escapeHtml(styled(text(), FONTS[name])));
    if (ACCENTS.has(name)) return tag('mover', argument() + op(ACCENTS.get(name)), ' accent="true"');
    if (UNDER.has(name)) return tag('munder', argument() + op(UNDER.get(name)));
    switch (name) {
      case 'frac':
      case 'dfrac':
      case 'tfrac':
        return tag('mfrac', argument() + argument());
      case 'binom':
        return row(op('(') + tag('mfrac', argument() + argument(), ' linethickness="0"') + op(')'));
      case 'sqrt': {
        if (peek() !== '[') return tag('msqrt', argument());
        at += 1;
        const degree = row(list((token) => token === ']'));
        at += 1;
        return tag('mroot', argument() + degree);
      }
      case 'text':
      case 'textrm':
      case 'mathrm':
      case 'operatorname':
        return tag('mtext', escapeHtml(text()));
      case 'left': {
        const open = delimiter();
        const inside = list((token) => token === '\\right');
        at += 1;
        const close = delimiter();
        const fence = (side) => side && op(side, ' stretchy="true"');
        return row(fence(open) + inside + fence(close));
      }
      case 'begin':
        return grid(text().replace('*', ''));
      case 'limits':
      case 'nolimits':
      case 'displaystyle':
        return '';
      default:
        return /^[a-zA-Z]/.test(name) ? tag('merror', tag('mtext', `\\${name}`)) : op(name === '|' ? '‖' : name);
    }
  }

  /** One thing, without what is above or below it. */
  function atom() {
    const token = peek();
    at += 1;
    if (token === '{') {
      const inside = list((next) => next === '}');
      at += 1;
      return row(inside);
    }
    if (token[0] === '\\') return command(token.slice(1));
    if (/^\d/.test(token)) return tag('mn', token);
    if (/\p{L}/u.test(token)) return tag('mi', escapeHtml(token));
    return op(token === '-' ? '−' : token === '*' ? '∗' : token);
  }

  function list(ends) {
    if (++depth > 60) {
      at = tokens.length;
      return '';
    }
    let out = '';
    for (;;) {
      const token = peek();
      if (token === undefined || ends(token)) break;
      const stray = token === '}' || token === '&' || token === '\\\\' || token === '\\right' || token === '\\end';
      if (stray) {
        at += 1;
        continue;
      }
      const above = BIG.has(token.slice(1)) || LIMITS.has(token.slice(1));
      let base = token === '^' || token === '_' ? row('') : atom();
      let low = null;
      let high = null;
      for (let next = peek(); next === '^' || next === '_' || next === "'"; next = peek()) {
        at += 1;
        if (next === "'") high = `${high ?? ''}${op('′')}`;
        else if (next === '^') high = `${high ?? ''}${argument()}`;
        else low = argument();
      }
      const kind = above ? ['munder', 'mover', 'munderover'] : ['msub', 'msup', 'msubsup'];
      if (low !== null && high !== null) base = tag(kind[2], base + low + row(high));
      else if (low !== null) base = tag(kind[0], base + low);
      else if (high !== null) base = tag(kind[1], base + row(high));
      out += base;
    }
    depth -= 1;
    return out;
  }
  return list(() => false);
}

/** A formula as a MathML block. */
export const mathHtml = (source) => `<math display="block" class="math"><mrow>${convert(source)}</mrow></math>`;
