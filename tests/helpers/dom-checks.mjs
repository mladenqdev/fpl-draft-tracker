/**
 * [name, html, (host) => result, expected]: facts about the DOM that must hold
 * in mini-dom.mjs as well as in Chrome. The functions are sent to the browser
 * as text, so they can use nothing but `host`.
 */
export const DOM_CHECKS = [
  [
    'a disabled control does not react to a click',
    '<button disabled>x</button><button><i>y</i></button><div disabled>z</div>',
    (host) => {
      const heard = [];
      host.addEventListener('click', (e) => heard.push(e.target.tagName.toLowerCase()));
      for (const selector of ['button', 'i', 'div']) host.querySelector(selector).click();
      return heard;
    },
    ['i', 'div']
  ],
  [
    'disabled and hidden are the same thing as property and as attribute',
    '<button disabled></button><p></p>',
    (host) => {
      const button = host.querySelector('button');
      const p = host.querySelector('p');
      button.disabled = false;
      p.hidden = true;
      const first = [button.getAttribute('disabled'), host.querySelectorAll('[disabled]').length, p.getAttribute('hidden')];
      button.setAttribute('disabled', '');
      p.removeAttribute('hidden');
      return [...first, button.disabled, p.hidden];
    },
    [null, 0, '', true, false]
  ],
  [
    'checked starts from the attribute and then goes its own way',
    '<input type="checkbox" checked><input type="checkbox">',
    (host) => {
      const [a, b] = host.querySelectorAll('input');
      const start = [a.checked, b.checked];
      a.checked = false;
      b.checked = true;
      return [...start, a.getAttribute('checked'), b.getAttribute('checked'), host.querySelectorAll(':checked').length, host.querySelector(':checked') === b, a.value];
    },
    [true, false, '', null, 1, true, 'on']
  ],
  [
    'a select has the value of its selected option, else of the first that can be chosen',
    `<select><option value="a">A</option><option value="b">B</option></select>
     <select><option value="a">A</option><option value="b" selected>B</option></select>
     <select><option value="" disabled>Pick</option><option> Plain  text </option></select>
     <select><option value="" disabled selected>Pick</option><option value="c">C</option></select><select></select>`,
    (host) => [...host.querySelectorAll('select')].map((s) => s.value),
    ['a', 'b', 'Plain text', '', '']
  ],
  [
    'a select takes only the value of one of its options',
    '<select><option value="1">A</option><option value="2">B</option></select>',
    (host) => {
      const select = host.querySelector('select');
      const seen = [];
      for (const value of [2, 'nonsense', '1']) {
        select.value = value;
        seen.push(select.value);
      }
      return seen;
    },
    ['2', '', '1']
  ],
  [
    'what is typed is not written to the value attribute',
    '<input value="a">',
    (host) => {
      const input = host.querySelector('input');
      input.value = 'b';
      return [input.value, input.getAttribute('value')];
    },
    ['b', 'a']
  ],
  [
    'a quote opens a value only right after the equals sign',
    '<a title=x"y>z">one</a><b class="k""data-x>two</b><i title="a > b">three</i><u class = \'q\'>four</u>',
    (host) => [
      host.querySelector('a').getAttribute('title'),
      host.querySelector('a').textContent,
      host.querySelector('b').textContent,
      host.querySelector('i').getAttribute('title'),
      host.querySelector('u').getAttribute('class')
    ],
    ['x"y', 'z">one', 'two', 'a > b', 'q']
  ],
  [
    'a value that breaks out of its attribute makes attributes of its own',
    '<p title="x" onclick=alert(1) "">t</p><img/src=x/onerror=1>',
    (host) => [
      host.querySelector('p').getAttribute('title'),
      host.querySelector('p').getAttribute('onclick'),
      host.querySelector('p').textContent,
      host.querySelector('img').getAttribute('src')
    ],
    ['x', 'alert(1)', 't', 'x/onerror=1']
  ],
  [
    'a tag whose quote never closes is lost with all that follows',
    'before<p title="x>text</p>',
    (host) => [host.textContent, host.querySelectorAll('p').length],
    ['before', 0]
  ],
  [
    'what was drawn over is no longer part of the page, and still knows its own children',
    '<p><b>x</b></p>',
    (host) => {
      const b = host.querySelector('b');
      const before = b.isConnected;
      host.innerHTML = '';
      return [before, b.isConnected, b.closest('p') !== null, b.closest('div') === null];
    },
    [true, false, true, true]
  ],
  [
    'a click reaches the page even when the first handler takes the target away',
    '<section><button>x</button></section>',
    (host) => {
      const section = host.querySelector('section');
      let heard = 0;
      section.querySelector('button').addEventListener('click', () => (section.innerHTML = ''));
      host.addEventListener('click', () => heard++);
      section.querySelector('button').click();
      return heard;
    },
    1
  ]
];
