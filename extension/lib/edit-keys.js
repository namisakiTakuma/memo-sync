// キー操作で本文を書き換える処理：太字などの書式を付け外しする、行の字下げを深く・浅くする、Enter でリストを続ける、
// Backspace で記号を消す、項目を消したら番号を振り直す。
// 書式付きの入力欄と、記号のまま表示する入力欄の両方で使う。画面を持たないので node で試せる。
//
// どれも { changes, selection } を返す。changes は元の本文での { from, to, insert } の並び（重ならず、前から順）。
// selection は書き換えた後の本文での { anchor, head }。何もしないときは null

import { indentWidth, parseInline, parseMarkdown } from './markdown.js';

export const INLINE_MARKS = {
  bold: { mark: '**', type: 'strong' },
  italic: { mark: '*', type: 'em' },
  strike: { mark: '~~', type: 'del' },
  code: { mark: '`', type: 'code' },
};

const QUOTE_PREFIX_RE = /^(?: {0,3}>[ \t　]?)*/;
const INDENT = '  ';

// 行ごとの { from, to, text }。from から to までに触れる行だけ
function linesBetween(text, from, to) {
  const lines = [];
  let start = text.lastIndexOf('\n', from - 1) + 1;
  while (true) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    lines.push({ from: start, to: end, text: text.slice(start, end) });
    if (nl === -1 || nl >= to) break;
    start = nl + 1;
  }
  return lines;
}

// 行の中で、from から to までを包む、いちばん内側の type の部品
function enclosing(line, from, to, type) {
  let found = null;
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.from > from || node.to < to) continue;
      if (node.type === type) found = node;
      if (node.children) walk(node.children);
    }
  };
  walk(parseInline(line.text, line.from));
  return found;
}

// 書き換えの前の位置を、書き換えた後の位置に直す。書き換えた範囲の中の位置は、その始まりに寄せる
function mapPos(pos, changes, { after = false } = {}) {
  let delta = 0;
  for (const change of changes) {
    if (change.to < pos || (change.to === pos && (change.from < pos || after))) delta += change.insert.length - (change.to - change.from);
    else if (change.from < pos) return change.from + delta + (after ? change.insert.length : 0);
  }
  return pos + delta;
}

// 太字・斜体・取り消し線・コードを付け外しする。
// 選んだ所が、その書式の中にあれば外す。無ければ、前後の空白を除いて記号で包む。何も選んでいなければ、記号を 2 つ入れて間にカーソルを置く。
// 何行かにまたがって選んだときは、行ごとに包む（書式は行をまたげないため）
export function toggleInline(text, anchor, head, kind) {
  const { mark, type } = INLINE_MARKS[kind];
  const from = Math.min(anchor, head);
  const to = Math.max(anchor, head);
  const lines = linesBetween(text, from, to);
  const parts = lines
    .map((line) => ({ line, from: Math.max(from, line.from), to: Math.min(to, line.to) }))
    .filter((part, _, all) => all.length === 1 || part.to > part.from);

  const found = parts.map((part) => enclosing(part.line, part.from, part.to, type));
  if (found.every(Boolean)) {
    const changes = found.flatMap((node) => [
      { from: node.from, to: node.start, insert: '' },
      { from: node.stop, to: node.to, insert: '' },
    ]);
    return { changes, selection: { anchor: mapPos(from, changes), head: mapPos(to, changes) } };
  }

  if (from === to) {
    // 空の記号の間にカーソルがあれば、その記号を外す（もう一度押して取り消したとき）
    const run = (pos, step) => {
      let n = 0;
      while (text[pos + step * n + (step < 0 ? -1 : 0)] === mark[0]) n++;
      return n;
    };
    if (run(from, -1) === mark.length && run(to, 1) === mark.length) {
      const changes = [{ from: from - mark.length, to: to + mark.length, insert: '' }];
      return { changes, selection: { anchor: from - mark.length, head: from - mark.length } };
    }
    const changes = [{ from, to, insert: mark + mark }];
    return { changes, selection: { anchor: from + mark.length, head: from + mark.length } };
  }
  const changes = [];
  for (const part of parts) {
    const inner = text.slice(part.from, part.to);
    const start = part.from + (inner.length - inner.trimStart().length);
    const end = part.to - (inner.length - inner.trimEnd().length);
    if (end <= start) continue;
    changes.push({ from: start, to: start, insert: mark }, { from: end, to: end, insert: mark });
  }
  if (!changes.length) return null;
  // 包んだ後も、包んだ文字を選んだままにする
  const first = changes[0].from;
  const last = changes.at(-1).to;
  return {
    changes,
    selection: { anchor: mapPos(Math.max(from, first), changes, { after: true }), head: mapPos(Math.min(to, last), changes) },
  };
}

// 選んだ行の字下げを、空白 2 つ分だけ深く（outdent なら浅く）する。引用の > の後ろで字下げする。
// 何行か選んだときは、空の行は飛ばす。浅くするときは、タブか全角の空白なら 1 文字、半角の空白なら 2 つまで外す。
// 番号の項目を動かしたら、動かした行と、その下に残った行の番号を振り直す
export function indentLines(text, anchor, head, { outdent = false } = {}) {
  const from = Math.min(anchor, head);
  let to = Math.max(anchor, head);
  // 次の行の頭までを選んでいるときは、その行は入れない
  if (to > from && text[to - 1] === '\n') to--;
  const lines = linesBetween(text, from, to);
  const changes = [];
  for (const line of lines) {
    if (lines.length > 1 && !line.text.trim()) continue;
    const at = line.from + line.text.match(QUOTE_PREFIX_RE)[0].length;
    if (!outdent) {
      changes.push({ from: at, to: at, insert: INDENT });
      continue;
    }
    const rest = text.slice(at, line.to);
    const width = /^[\t　]/.test(rest) ? 1 : rest.match(/^ {0,2}/)[0].length;
    if (width) changes.push({ from: at, to: at + width, insert: '' });
  }
  if (!changes.length) return null;
  const map = (pos) => mapPos(pos, changes, { after: true });
  const first = lineIndex(text, lines[0].from);
  const targets = [...lines.map((_, i) => first + i), first + lines.length];
  return withNumbers(text, { changes, selection: { anchor: map(anchor), head: map(head) } }, targets);
}

const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE_RE = /^(?:[ \t　]*>[ \t　]?)+/;
// 1 引用の >、2 字下げ、3 箇条書きの記号、4 番号、5 番号の後ろの . か )、6 記号の後ろの空白、7 チェックボックスと 8 その後ろの空白
const LIST_ITEM_RE = /^((?:[ \t　]*>[ \t　]?)*)([ \t　]*)(?:([-*+])|(\d{1,9})([.)]))([ \t　]+)(\[[ xX]\]([ \t　]*))?/;
const NUMBER_RE = /^((?:[ \t　]*>[ \t　]?)*[ \t　]*)(\d{1,9})[.)]/;

// m の項目の次に足す項目の記号。引用の > は含めない。番号は 1 つ増やし、チェックボックスは空にする
const nextMarker = (m) => `${m[2]}${m[3] ?? `${Number(m[4]) + 1}${m[5]}`}${m[6]}${m[7] ? `[ ]${m[8] || ' '}` : ''}`;

// Enter を押したとき。箇条書き・番号・チェックボックス・引用の記号を次の行にも付け、下に続く番号を振り直す。
// 中身の無い項目で押したら、入れ子なら 1 段浅くして外側のリストの次の項目にし、いちばん外側なら記号を外してリストを終える。
// 記号の途中で押したとき、コードの中、リストでも引用でもない行では null（ふつうの改行に任せる）
export function continueList(text, pos) {
  const [line] = linesBetween(text, pos, pos);
  const at = pos - line.from;
  if (HR_RE.test(line.text)) return null;
  const index = lineIndex(text, line.from);
  const { items, code } = listItems(text);
  if (code.has(index)) return null;
  const replaceLine = (from, insert) => {
    const caret = line.from + from + insert.length;
    return { changes: [{ from: line.from + from, to: line.to, insert }], selection: { anchor: caret, head: caret } };
  };
  const continueWith = (insert) => ({ changes: [{ from: pos, to: pos, insert }], selection: { anchor: pos + insert.length, head: pos + insert.length } });
  const m = line.text.match(LIST_ITEM_RE);
  if (m) {
    if (at < m[0].length) return null;
    if (!line.text.slice(m[0].length).trim()) {
      const parent = items.get(index)?.parent;
      const p = parent && text.split('\n')[parent.line].match(LIST_ITEM_RE);
      if (!p) return replaceLine(m[1].length, '');
      return withNumbers(text, replaceLine(m[1].length, nextMarker(p)), [index, index + 1]);
    }
    const result = continueWith(`\n${m[1]}${nextMarker(m)}`);
    return m[4] ? withNumbers(text, result, [index + 1]) : result;
  }
  const quote = line.text.match(QUOTE_RE)?.[0];
  if (!quote || at < quote.length) return null;
  if (!line.text.slice(quote.length).trim()) return replaceLine(0, '');
  return continueWith(`\n${quote}`);
}

// pos の行が、本文の何行目か（0 から）
const lineIndex = (text, pos) => text.slice(0, pos).split('\n').length - 1;

// 本文の行ごとの、リストの項目と、コードの塊の行。画面に出すときと同じ読み方（lib/markdown.js）で読む。
// 項目は { item, list, index, parent }。parent はその項目を入れ子に持つ外側の項目
function listItems(text) {
  const items = new Map();
  const code = new Set();
  const walkList = (list, parent) =>
    list.items.forEach((item, index) => {
      items.set(item.line, { item, list, index, parent });
      for (const sub of item.lists) walkList(sub, item);
    });
  const walk = (blocks) => {
    for (const block of blocks) {
      if (block.type === 'code') for (let n = block.line; n < block.end; n++) code.add(n);
      else if (block.type === 'quote') walk(block.blocks);
      else if (block.type === 'list') walkList(block, null);
    }
  };
  walk(parseMarkdown(text));
  return { items, code };
}

// targets の行の番号の項目を、前の項目の続きの番号にし、その下に続く同じリストの番号も合わせる。
// 入れ子のリストの最初の項目は 1 にする。いちばん外側のリストの最初の項目と、空の行の後の項目は、書いた番号のまま。
// ただし starts に { number, indent } があり、その行がいちばん外側のリストの最初の項目で字下げも同じなら、その番号から始める（消した項目の番号を引き継ぐため）。
// acrossGap があれば、空の行の後の項目でもその番号から始める。
// 下に続く項目は、空の行を挟むか、番号がもう合っている所で止める（別のリストのつもりで書いたことが多いため）
function renumber(text, targets, starts = new Map()) {
  const lines = text.split('\n');
  const { items } = listItems(text);
  const numbers = new Map();
  const numberOf = (n) => numbers.get(n) ?? Number(lines[n].match(NUMBER_RE)?.[2]);
  for (const target of [...new Set(targets)].sort((a, b) => a - b)) {
    const at = items.get(target);
    if (!at?.list.ordered) continue;
    const list = at.list.items;
    const start = starts.get(target);
    let expected;
    if (at.index > 0 && list[at.index].gap === 0) expected = numberOf(list[at.index - 1].line) + 1;
    else if (at.index === 0 && at.parent) expected = 1;
    else if ((at.index === 0 || start?.acrossGap) && start && indentWidth(lines[target].match(LIST_ITEM_RE)?.[2] ?? '') === start.indent) expected = start.number;
    else expected = numberOf(target);
    for (let i = at.index; i < list.length && Number.isFinite(expected); i++) {
      if (i > at.index && list[i].gap > 0) break;
      const current = numberOf(list[i].line);
      if (i > at.index && current === expected) break;
      if (current !== expected) numbers.set(list[i].line, expected);
      expected++;
    }
  }
  const offsets = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + 1;
  }
  return [...numbers]
    .sort((a, b) => a[0] - b[0])
    .map(([n, value]) => {
      const m = lines[n].match(NUMBER_RE);
      const from = offsets[n] + m[1].length;
      return { from, to: from + m[2].length, insert: String(value) };
    });
}

// result を当てた後の本文に、さらに fixes を当てたものを、元の本文からの 1 つの書き換えにまとめる。1 回の「元に戻す」で戻るように
function combine(text, { changes, selection }, fixes) {
  if (!fixes.length) return { changes, selection };
  const final = applyChanges(applyChanges(text, changes), fixes);
  let start = 0;
  while (start < text.length && start < final.length && text[start] === final[start]) start++;
  let tail = 0;
  while (tail < text.length - start && tail < final.length - start && text[text.length - 1 - tail] === final[final.length - 1 - tail]) tail++;
  const map = (pos) => mapPos(pos, fixes, { after: true });
  return {
    changes: [{ from: start, to: text.length - tail, insert: final.slice(start, final.length - tail) }],
    selection: { anchor: map(selection.anchor), head: map(selection.head) },
  };
}

// result を当てた後の本文で targets の行の番号を振り直し、元の本文からの 1 つの書き換えにまとめる
function withNumbers(text, result, targets, starts) {
  return combine(text, result, renumber(applyChanges(text, result.changes), targets, starts));
}

// Backspace を記号の直後で押したとき。箇条書き・番号・チェックボックスの記号を、字下げと引用の > を残して消す。
// 番号の項目なら、下に続く番号を、消した項目の番号から振り直す。記号の直後でないときとコードの中では null（ふつうの Backspace に任せる）
export function removeMarker(text, pos) {
  const [line] = linesBetween(text, pos, pos);
  const m = line.text.match(LIST_ITEM_RE);
  if (!m || pos !== line.from + m[0].length || HR_RE.test(line.text)) return null;
  const index = lineIndex(text, line.from);
  const { items, code } = listItems(text);
  if (code.has(index)) return null;
  const from = line.from + m[1].length + m[2].length;
  const result = { changes: [{ from, to: pos, insert: '' }], selection: { anchor: from, head: from } };
  // 振り直すのは、消した項目の次の項目から。項目の続きの文や入れ子は飛ばす。
  // 空の項目を消すと空の行になるが、その下の項目も消した番号を引き継ぐ
  const here = items.get(index);
  const next = here?.list.ordered && here.list.items[here.index + 1];
  if (!m[4] || !next || next.gap > 0) return result;
  return withNumbers(text, result, [next.line], new Map([[next.line, { number: Number(m[4]), indent: indentWidth(m[2]), acrossGap: true }]]));
}

const countLines = (text) => text.split('\n').length - 1;

// 本文 before の from から to までを insert に書き換えて行が減ったとき、消した所に続く番号を振り直す書き換え。
// 書き換えた後の本文での changes を返す。行が減っていなければ、振り直さずに空を返す（番号を書き換えている途中を邪魔しないため）
export function renumberAfterChange(before, from, to, insert) {
  if (countLines(before.slice(from, to)) <= countLines(insert)) return [];
  const after = before.slice(0, from) + insert + before.slice(to);
  const line = lineIndex(after, from);
  // 行の途中から消したなら、その行の番号は変わらないので、次の行から振り直す
  const targets = from === 0 || before[from - 1] === '\n' ? [line, line + 1] : [line + 1];
  // 消した範囲にあった、いちばん外側のリストの最初の番号の項目。その場所に来た項目は、その番号から始める
  const lines = before.split('\n');
  const { items } = listItems(before);
  const starts = new Map();
  for (let n = lineIndex(before, from); n <= lineIndex(before, to) && !starts.size; n++) {
    const at = items.get(n);
    const m = at?.list.ordered && !at.parent && lines[n].match(LIST_ITEM_RE);
    if (m?.[4]) for (const target of targets) starts.set(target, { number: Number(m[4]), indent: indentWidth(m[2]) });
  }
  return renumber(after, targets, starts);
}

// from から to までを消す。行が減って番号がずれるなら、振り直しも一緒にした 1 つの書き換えにする。ずれなければ null
export function deleteRange(text, from, to) {
  const fixes = renumberAfterChange(text, from, to, '');
  if (!fixes.length) return null;
  return combine(text, { changes: [{ from, to, insert: '' }], selection: { anchor: from, head: from } }, fixes);
}

// 入力欄が before から after に変わった後の、番号の振り直し。range は before で書き換えた範囲が分かるときに渡す。
// after での { changes, selection } を返す。振り直しが要らなければ null
export function renumberEdit(before, after, anchor, head, range = null) {
  const insertOf = ({ from, to }) => after.slice(from, from + after.length - before.length + (to - from));
  let change = range && { ...range, insert: insertOf(range) };
  // 範囲と合わないときは、前後の同じ文字を除いて、変わった所を探す
  if (!change || before.slice(0, change.from) + change.insert + before.slice(change.to) !== after) {
    let from = 0;
    while (from < before.length && from < after.length && before[from] === after[from]) from++;
    let tail = 0;
    while (tail < before.length - from && tail < after.length - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
    change = { from, to: before.length - tail, insert: insertOf({ from, to: before.length - tail }) };
  }
  const fixes = renumberAfterChange(before, change.from, change.to, change.insert);
  if (!fixes.length) return null;
  const map = (pos) => mapPos(pos, fixes, { after: true });
  return { changes: fixes, selection: { anchor: map(anchor), head: map(head) } };
}

// changes を本文に当てる
export function applyChanges(text, changes) {
  let out = '';
  let at = 0;
  for (const change of changes) {
    out += text.slice(at, change.from) + change.insert;
    at = change.to;
  }
  return out + text.slice(at);
}
