/**
 * A very small DOM, enough to run static/app.js against the real
 * templates/index.html without a browser. It parses HTML, answers simple
 * selectors and sends events down (capture) and up (bubble). It has no layout
 * and no CSS: sizes are whatever a test sets. Anything that depends on real
 * browser behaviour belongs in the browser tests.
 *
 * Selectors: tag, #id, .class, [attr], [attr="value"], :checked, combined
 * with the descendant combinator and commas. Anything else throws.
 */
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
const RAW_TEXT = new Set(['script', 'style']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' };

const decode = (text) =>
  text.replace(/&(?:#(\d+)|(amp|lt|gt|quot|nbsp));/g, (_, code, name) =>
    code ? String.fromCodePoint(Number(code)) : ENTITIES[name]
  );
// The same characters a browser escapes when it serialises text. Quotes are
// not among them, which is why escapeHtml alone is unsafe inside attributes.
const encodeText = (text) =>
  text.replace(/&/g, '&amp;').replace(/\u00a0/g, '&nbsp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const encodeAttr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

const FORM_CONTROLS = new Set(['button', 'input', 'select', 'textarea']);

const kebab = (key) => key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
const camel = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

const SPACE = /\s/;

/**
 * Reads one start tag whose name ends at `at`, the way a browser does: a quote
 * opens a value only right after "=". Anywhere else it is an ordinary
 * character, and the next ">" ends the tag. Null when the tag never ends.
 */
function readTag(html, at) {
  const attrs = new Map();
  for (;;) {
    while (SPACE.test(html[at] ?? '') || html[at] === '/') at++;
    if (at >= html.length) return null;
    if (html[at] === '>') return { attrs, selfClosing: html[at - 1] === '/', end: at + 1 };

    let start = at++;
    while (at < html.length && !SPACE.test(html[at]) && !'/>='.includes(html[at])) at++;
    const name = html.slice(start, at).toLowerCase();
    let next = at;
    while (SPACE.test(html[next] ?? '')) next++;
    let value = '';
    if (html[next] === '=') {
      at = next + 1;
      while (SPACE.test(html[at] ?? '')) at++;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        if (close < 0) return null;
        value = html.slice(at + 1, close);
        at = close + 1;
      } else {
        start = at;
        while (at < html.length && !SPACE.test(html[at]) && html[at] !== '>') at++;
        value = html.slice(start, at);
      }
    }
    if (!attrs.has(name)) attrs.set(name, value);
  }
}

/** Splits HTML into text and tags: { text } | { open, attrs, selfClosing } | { close } */
export function* tokenize(html) {
  const tag = /<!--[\s\S]*?-->|<![^>]*>|<\/([a-zA-Z][\w-]*)[^>]*>|<([a-zA-Z][^\s/>]*)/g;
  let at = 0;
  let match;
  while ((match = tag.exec(html))) {
    if (match.index > at) yield { text: html.slice(at, match.index) };
    at = tag.lastIndex;
    if (match[1]) yield { close: match[1].toLowerCase() };
    if (!match[2]) continue;
    const open = match[2].toLowerCase();
    const read = readTag(html, at);
    if (!read) return;
    const { attrs, selfClosing } = read;
    tag.lastIndex = at = read.end;
    yield { open, attrs, selfClosing };
    if (RAW_TEXT.has(open)) {
      const end = html.toLowerCase().indexOf(`</${open}`, at);
      if (end > at) yield { raw: html.slice(at, end) };
      tag.lastIndex = at = end < 0 ? html.length : end;
    }
  }
  if (at < html.length) yield { text: html.slice(at) };
}

class ClassList {
  constructor(el) {
    this.el = el;
  }
  get names() {
    return (this.el.attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
  }
  write(names) {
    this.el.attrs.set('class', names.join(' '));
  }
  contains(name) {
    return this.names.includes(name);
  }
  add(...names) {
    this.write([...new Set([...this.names, ...names])]);
  }
  remove(...names) {
    this.write(this.names.filter((n) => !names.includes(n)));
  }
  toggle(name, force = !this.contains(name)) {
    if (force) this.add(name);
    else this.remove(name);
    return !!force;
  }
}

class EventTarget {
  listeners = [];
  addEventListener(type, handler, options = {}) {
    const entry = { type, handler, capture: options === true || options.capture === true };
    this.listeners.push(entry);
    options.signal?.addEventListener('abort', () => {
      this.listeners = this.listeners.filter((l) => l !== entry);
    });
  }
  run(event, capture = false) {
    for (const entry of [...this.listeners]) {
      if (entry.type === event.type && entry.capture === capture) entry.handler(event);
    }
  }
}

class Element extends EventTarget {
  children = [];
  style = {};
  clientWidth = 0;
  scrollWidth = 0;
  scrollLeft = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  top = 0;
  left = 0;
  scrolledIntoView = 0;

  constructor(doc, tagName, attrs = new Map()) {
    super();
    // Hidden from printing: a failed assertion would otherwise print the whole
    // page for one element, which takes minutes
    Object.defineProperty(this, 'document', { value: doc });
    Object.defineProperty(this, 'parent', { value: null, writable: true });
    this.tagName = tagName;
    this.attrs = attrs;
    this.classList = new ClassList(this);
    this.dataset = new Proxy(
      {},
      {
        get: (_, key) => attrs.get('data-' + kebab(key)),
        set: (_, key, value) => !!attrs.set('data-' + kebab(key), String(value)),
        ownKeys: () => [...attrs.keys()].filter((k) => k.startsWith('data-')).map((k) => camel(k.slice(5))),
        getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true })
      }
    );
  }

  get id() {
    return this.attrs.get('id') ?? '';
  }

  // Property and attribute are one thing for these two...
  get hidden() {
    return this.attrs.has('hidden');
  }
  set hidden(on) {
    this.toggleAttribute('hidden', !!on);
  }
  get disabled() {
    return this.attrs.has('disabled');
  }
  set disabled(on) {
    this.toggleAttribute('disabled', !!on);
  }
  // ...while for these two the attribute is only the value to start from
  get checked() {
    return this.isChecked ?? this.attrs.has('checked');
  }
  set checked(on) {
    this.isChecked = !!on;
  }
  get value() {
    if (this.tagName === 'select') return this.selectedOption?.value ?? '';
    if (this.tagName === 'option') return this.attrs.get('value') ?? this.text;
    const fallback = this.attrs.get('type') === 'checkbox' ? 'on' : '';
    return this.typed ?? this.attrs.get('value') ?? fallback;
  }
  set value(value) {
    if (this.tagName === 'select') this.chosen = this.options.find((o) => o.value === String(value)) ?? null;
    else if (this.tagName === 'option') this.attrs.set('value', String(value));
    else this.typed = String(value);
  }
  get options() {
    return this.querySelectorAll('option');
  }
  /** The one set last, as long as it is there, else what the markup says */
  get selectedOption() {
    const { options, chosen } = this;
    if (chosen === null || options.includes(chosen)) return chosen;
    return options.findLast((o) => o.attrs.has('selected')) ?? options.find((o) => !o.disabled) ?? null;
  }

  get parentElement() {
    return this.parent instanceof Element ? this.parent : null;
  }
  get isConnected() {
    return this.document.root.contains(this);
  }
  get elements() {
    return this.children.filter((c) => c instanceof Element);
  }
  get firstElementChild() {
    return this.elements[0] ?? null;
  }
  get nextElementSibling() {
    const all = this.parent?.elements ?? [];
    return all[all.indexOf(this) + 1] ?? null;
  }
  getAttribute(name) {
    return this.attrs.get(name) ?? null;
  }
  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }
  removeAttribute(name) {
    this.attrs.delete(name);
  }
  toggleAttribute(name, on) {
    if (on) this.setAttribute(name, '');
    else this.removeAttribute(name);
  }

  get textContent() {
    return this.children.map((c) => (c instanceof Element ? c.textContent : c)).join('');
  }
  set textContent(value) {
    this.empty();
    this.children = [String(value)];
  }
  /** What is taken out is no longer part of the page, even if a test holds on to it */
  empty() {
    for (const el of this.elements) el.parent = null;
    this.children = [];
  }
  /** Text the way a person reads it: single spaces, no edges */
  get text() {
    return this.textContent.replace(/\s+/g, ' ').trim();
  }

  get outerHTML() {
    const attrs = [...this.attrs].map(([k, v]) => ` ${k}="${encodeAttr(v)}"`).join('');
    return `<${this.tagName}${attrs}>` + (VOID.has(this.tagName) ? '' : `${this.innerHTML}</${this.tagName}>`);
  }
  get innerHTML() {
    return this.children.map((c) => (c instanceof Element ? c.outerHTML : encodeText(c))).join('');
  }
  /** `assigned` keeps exactly what the app wrote, before any parsing */
  set innerHTML(html) {
    this.assigned = String(html);
    this.empty();
    const stack = [this];
    const add = (node) => stack.at(-1).children.push(node);
    for (const token of tokenize(this.assigned)) {
      if (token.text !== undefined) add(decode(token.text));
      else if (token.raw !== undefined) add(token.raw);
      else if (token.open) {
        const attrs = new Map([...token.attrs].map(([k, v]) => [k, decode(v)]));
        const el = new Element(this.document, token.open, attrs);
        el.parent = stack.at(-1);
        add(el);
        if (!VOID.has(token.open) && !token.selfClosing) stack.push(el);
      } else {
        const depth = stack.findLastIndex((el, i) => i > 0 && el.tagName === token.close);
        if (depth > 0) stack.length = depth;
      }
    }
  }

  contains(node) {
    for (let el = node; el; el = el.parent) if (el === this) return true;
    return false;
  }
  matches(selector) {
    return parseSelector(selector).some((chain) => matchesChain(this, chain));
  }
  closest(selector) {
    for (let el = this; el instanceof Element; el = el.parent) if (el.matches(selector)) return el;
    return null;
  }
  querySelectorAll(selector) {
    const chains = parseSelector(selector);
    const found = [];
    const visit = (el) => {
      for (const child of el.elements) {
        if (chains.some((chain) => matchesChain(child, chain))) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  remove() {
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  focus() {
    this.document.activeElement = this;
  }
  getBoundingClientRect() {
    return { top: this.top, left: this.left, bottom: this.top + this.offsetHeight };
  }
  scrollIntoView() {
    this.scrolledIntoView++;
  }

  /**
   * Goes down to the target for capturing listeners, then bubbles up, like a
   * browser event; returns it so a test can look at it
   */
  fire(type, props = {}) {
    let stopped = false;
    const event = {
      type,
      target: this,
      currentTarget: null,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
      ...props
    };
    // Fixed up front: a handler may take the target off the page
    const path = [];
    for (let node = this; node; node = node.parent) path.push(node);
    for (const [nodes, capture] of [[path.toReversed(), true], [path, false]]) {
      for (const node of nodes) {
        if (stopped) return event;
        event.currentTarget = node;
        node.run(event, capture);
      }
    }
    return event;
  }
  /**
   * A tap: nothing happens on a disabled control, nor on what is inside one.
   * (A click() from a script does get through to what is inside, a finger not.)
   */
  click() {
    for (let el = this; el instanceof Element; el = el.parent) {
      if (FORM_CONTROLS.has(el.tagName) && el.disabled) return null;
    }
    return this.fire('click');
  }
}

function parseSelector(selector) {
  return selector.split(',').map((part) =>
    part
      .trim()
      .split(/\s+(?![^[]*\])/)
      .map((compound) => {
        const tests = [];
        const rest = compound.replace(
          /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]|(:checked)|^([a-zA-Z][\w-]*)/g,
          (_, id, cls, attr, value, checked, tag) => {
            if (id) tests.push((el) => el.id === id);
            if (cls) tests.push((el) => el.classList.contains(cls));
            if (attr) tests.push((el) => (value === undefined ? el.attrs.has(attr) : el.attrs.get(attr) === value));
            if (checked) tests.push((el) => el.checked);
            if (tag) tests.push((el) => el.tagName === tag.toLowerCase());
            return '';
          }
        );
        if (rest) throw new Error(`mini-dom cannot read the selector "${selector}"`);
        return tests;
      })
  );
}

function matchesChain(el, chain) {
  const fits = (node, tests) => node instanceof Element && tests.every((test) => test(node));
  if (!fits(el, chain.at(-1))) return false;
  let node = el.parent;
  for (let i = chain.length - 2; i >= 0; i--) {
    while (node && !fits(node, chain[i])) node = node.parent;
    if (!node) return false;
    node = node.parent;
  }
  return true;
}

export class Document extends EventTarget {
  hidden = false;
  constructor(html) {
    super();
    this.root = new Element(this, '#root');
    this.root.innerHTML = html;
    this.root.parent = this;
    this.documentElement = this.root.querySelector('html');
    this.body = this.root.querySelector('body');
    this.activeElement = this.body;
  }
  createElement(tagName) {
    return new Element(this, tagName);
  }
  getElementById(id) {
    return this.root.querySelector(`#${id}`);
  }
  querySelector(selector) {
    return this.root.querySelector(selector);
  }
  querySelectorAll(selector) {
    return this.root.querySelectorAll(selector);
  }
}
