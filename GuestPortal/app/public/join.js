// The sign-in works without this: then the code is one plain field.
const form = document.querySelector('.join');
const button = form.querySelector('button');
const label = button.textContent;

// One box per letter. The plain field stays, hidden, and carries the code.
const field = form.querySelector('#code');
const sync = field ? boxes(field) : () => {};

function boxes(input) {
  const lettersIn = (text) => text.toUpperCase().replace(/[^A-Z]/g, '');
  const title = form.querySelector('label');
  const size = lettersIn(input.placeholder).length;
  const group = document.createElement('div');
  group.className = 'boxes';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', title.textContent);
  const all = [];
  for (const char of input.placeholder) {
    if (!lettersIn(char)) {
      const dash = Object.assign(document.createElement('span'), { textContent: char });
      dash.setAttribute('aria-hidden', 'true');
      group.append(dash);
      continue;
    }
    const box = input.cloneNode();
    for (const name of ['name', 'maxlength', 'placeholder', 'value']) box.removeAttribute(name);
    box.id = `code-${all.length + 1}`;
    box.setAttribute('aria-label', `${title.textContent} ${all.length + 1}/${size}`);
    box.dataset.was = '';
    all.push(box);
    group.append(box);
  }
  const save = () => { input.value = all.map((b) => b.value).join(''); };
  const set = (box, letter) => { box.value = letter; box.dataset.was = letter; };
  const go = (at) => { const box = all[Math.max(0, Math.min(at, size - 1))]; box.focus(); box.select(); };
  // A whole code always starts at the first box, wherever it was pasted.
  const fill = (text, at) => {
    // People copy the whole message, so look for the code in it first.
    const code = /\b[a-z]{4}\s*[-\u2010-\u2015\u2212]\s*[a-z]{4}\b/i.exec(text)?.[0] ?? text;
    const letters = lettersIn(code).slice(0, size);
    if (!letters) return;
    const from = letters.length === size ? 0 : at;
    [...letters].slice(0, size - from).forEach((letter, i) => set(all[from + i], letter));
    save();
    go(from + letters.length);
  };

  group.addEventListener('focusin', (e) => e.target.select());
  group.addEventListener('paste', (e) => {
    e.preventDefault();
    fill(e.clipboardData.getData('text'), all.indexOf(e.target));
  });
  // Phone keyboards don't report which key was pressed, so read what arrived.
  group.addEventListener('input', (e) => {
    const box = e.target;
    const typed = e.data?.length === 1 ? e.data : box.value;
    if (box.value && !lettersIn(typed)) { box.value = box.dataset.was; return; }
    if (box.value) { fill(typed, all.indexOf(box)); return; }
    set(box, '');
    save();
  });
  group.addEventListener('keydown', (e) => {
    const at = all.indexOf(e.target);
    if (e.key === 'Backspace' && !e.target.value && at > 0) {
      e.preventDefault();
      set(all[at - 1], '');
      save();
      go(at - 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      go(at + (e.key === 'ArrowLeft' ? -1 : 1));
    }
  });

  [...lettersIn(input.value)].slice(0, size).forEach((letter, i) => set(all[i], letter));
  input.type = 'hidden';
  title.htmlFor = all[0].id;
  input.after(group);
  return save;
}

// Stops a second tap while the router takes its few seconds.
form.addEventListener('submit', () => { sync(); button.disabled = true; button.textContent = button.dataset.busy; });
addEventListener('pageshow', () => { sync(); button.disabled = false; button.textContent = label; });
