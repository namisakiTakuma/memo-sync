// ⌘K（Windows などは Ctrl+K）で開く、操作とメモを名前で呼ぶ欄（ポップアップとサイドパネルで共通）。
// ▾ の中・右クリックの中・ボタンに散らばっている操作を、1 つの欄から名前で選べるようにする。
//
// 打った文字で絞り込む（ひらがなとカタカナ、全角と半角、大文字と小文字は区別しない。空白で区切ると全部を含むものだけ）。
// ↑↓ で選んで Enter、Esc か外側を押すと閉じて、開く前の場所にフォーカスを戻す。
// Popover（最前面の層）に出すので、ポップアップの中のスクロールに切られない。
//
// getCommands() は開くたびに呼ぶ（今のメモやグループに合わせて項目を変えるため）。
// 項目は { section, label, keywords?, shortcut?, run }。run は欄を閉じてから呼ぶ

const fold = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

export function createPalette({ getCommands }) {
  const box = document.createElement('div');
  box.className = 'palette';
  box.popover = 'auto';
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', '操作やメモを名前で呼ぶ');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'palette-input';
  input.placeholder = '操作やメモの名前（例：こぴー、仕事、買い物）';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'palette-list');
  input.setAttribute('aria-autocomplete', 'list');

  const list = document.createElement('ul');
  list.id = 'palette-list';
  list.className = 'palette-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', '候補');

  const empty = document.createElement('p');
  empty.className = 'palette-empty';
  empty.textContent = '見つかりません';
  empty.hidden = true;

  box.append(input, list, empty);
  document.body.append(box);

  let commands = [];
  let shown = [];
  let at = 0;
  let returnTo = null;

  function draw() {
    const words = fold(input.value).split(/\s+/).filter(Boolean);
    shown = commands.filter((command) => {
      const haystack = fold(`${command.section} ${command.label} ${command.keywords ?? ''}`);
      return words.every((word) => haystack.includes(word));
    });
    at = Math.min(at, Math.max(0, shown.length - 1));
    empty.hidden = shown.length > 0;
    const nodes = [];
    let section = '';
    shown.forEach((command, i) => {
      if (command.section !== section) {
        section = command.section;
        const head = document.createElement('li');
        head.className = 'palette-section';
        head.setAttribute('role', 'presentation');
        head.textContent = section;
        nodes.push(head);
      }
      const item = document.createElement('li');
      item.className = 'palette-item';
      item.id = `palette-option-${i}`;
      item.dataset.index = String(i);
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === at));
      const label = document.createElement('span');
      label.className = 'palette-label';
      label.textContent = command.label;
      item.append(label);
      if (command.shortcut) {
        const key = document.createElement('kbd');
        key.textContent = command.shortcut;
        item.append(key);
      }
      nodes.push(item);
    });
    list.replaceChildren(...nodes);
    if (shown.length) input.setAttribute('aria-activedescendant', `palette-option-${at}`);
    else input.removeAttribute('aria-activedescendant');
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }

  function choose(index) {
    if (index === at || index < 0 || index >= shown.length) return;
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    at = index;
    const item = list.querySelector(`#palette-option-${at}`);
    item?.setAttribute('aria-selected', 'true');
    item?.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', `palette-option-${at}`);
  }

  function open() {
    if (box.matches(':popover-open')) return;
    returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    commands = getCommands();
    input.value = '';
    at = 0;
    draw();
    box.showPopover();
    input.focus();
  }

  // 閉じる。focus が true なら、開く前の場所にフォーカスを戻す
  function close({ focus = true } = {}) {
    if (!box.matches(':popover-open')) return;
    box.hidePopover();
    if (focus) returnTo?.focus({ preventScroll: true });
  }

  function run(index) {
    const command = shown[index];
    if (!command) return;
    close();
    command.run();
  }

  input.addEventListener('input', () => {
    at = 0;
    draw();
  });

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (shown.length) choose((at + (event.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(at);
    } else if (event.key === 'Escape') {
      // ほかの Esc（探す欄を閉じるなど）まで届かないようにする
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });

  // 項目を押しても、入力欄からフォーカスを外さない
  list.addEventListener('pointerdown', (event) => event.preventDefault());
  list.addEventListener('pointermove', (event) => {
    const item = event.target.closest('.palette-item');
    if (item) choose(Number(item.dataset.index));
  });
  list.addEventListener('click', (event) => {
    const item = event.target.closest('.palette-item');
    if (item) run(Number(item.dataset.index));
  });

  // 外側を押して閉じたとき。フォーカスが行き場を失っていたら、開く前の場所に戻す
  box.addEventListener('toggle', (event) => {
    if (event.newState !== 'closed') return;
    if (!document.activeElement || document.activeElement === document.body) returnTo?.focus({ preventScroll: true });
  });

  return {
    open,
    close,
    toggle: () => (box.matches(':popover-open') ? close() : open()),
    isOpen: () => box.matches(':popover-open'),
  };
}
