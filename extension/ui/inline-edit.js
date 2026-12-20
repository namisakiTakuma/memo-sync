// タブやグループのチップの上で、その場で名前を書き換える欄（スプレッドシートのシート名と同じ）。
// Enter か欄の外を押すと決め、Esc でやめる。日本語の変換中の Enter では決めない。
// onEnd() は決めた・やめたの後に呼ぶ。返した要素にフォーカスを戻す（作り直したタブなど。返さなければ target）
// validate(value) は、使えない名前なら理由の文を返す。書いている間に欄の下へ出し、Enter では欄を揺らして閉じない

export function editInline(target, { value = '', placeholder = '', maxLength = 40, label = '', validate, onCommit, onEnd }) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'inline-edit';
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = maxLength;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', label);
  // 書いている文字に合わせて欄の幅を変える
  const fit = () => {
    input.size = Math.max(6, Math.min(24, [...(input.value || placeholder)].length + 2));
  };
  fit();
  target.hidden = true;
  target.after(input);
  input.focus();
  input.select();

  // 使えない名前の理由。欄の下に、ほかの物の上に重ねて出す（グループの行は横にスクロールするので、その中には置かない）
  const tip = document.createElement('div');
  tip.className = 'inline-edit-tip';
  tip.popover = 'manual';
  tip.id = `inline-edit-tip-${Date.now()}`;
  input.setAttribute('aria-describedby', tip.id);
  input.after(tip);
  let problem = null;
  function check() {
    problem = validate?.(input.value) ?? null;
    input.toggleAttribute('aria-invalid', !!problem);
    if (!problem) {
      if (tip.matches(':popover-open')) tip.hidePopover();
      return;
    }
    tip.textContent = problem;
    const rect = input.getBoundingClientRect();
    tip.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 328))}px`;
    tip.style.top = `${rect.bottom + 6}px`;
    if (!tip.matches(':popover-open')) tip.showPopover();
  }
  // 左右に小さく揺らす（パスコードを間違えたときと同じ）。「視差効果を減らす」では揺らさず、縁の色だけで伝える
  function shake() {
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
  }
  input.addEventListener('animationend', () => input.classList.remove('shake'));

  let done = false;
  function finish(commit, { refocus = true } = {}) {
    if (done) return;
    done = true;
    const next = input.value;
    const hadFocus = document.activeElement === input;
    if (tip.matches(':popover-open')) tip.hidePopover();
    tip.remove();
    input.remove();
    target.hidden = false;
    if (commit) onCommit(next);
    const back = onEnd?.() ?? target;
    if (refocus && hadFocus && back?.isConnected) back.focus();
  }

  input.addEventListener('input', () => {
    fit();
    check();
  });
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      check();
      if (problem) shake();
      else finish(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  });
  // 欄の外を押したら決める（別のところを押した人のフォーカスは奪わない）。使えない名前のままなら、やめたことにする
  input.addEventListener('blur', () => finish(!problem, { refocus: false }));
  return { cancel: () => finish(false) };
}
