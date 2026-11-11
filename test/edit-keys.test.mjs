// キー操作で本文を書き換える処理：⌘B などの書式、Tab の字下げ、Enter でリストを続ける、Backspace で記号を消す、項目を消したら番号を振り直す

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChanges, continueList, deleteRange, indentLines, removeMarker, renumberEdit, toggleInline } from '../extension/lib/edit-keys.js';

// 書き換えた後の本文と、選んでいる文字
function run(text, anchor, head, edit) {
  const result = edit(text, anchor, head);
  if (!result) return null;
  const next = applyChanges(text, result.changes);
  const { anchor: a, head: h } = result.selection;
  return [next, next.slice(Math.min(a, h), Math.max(a, h))];
}
const inline = (kind) => (text, a, h) => toggleInline(text, a, h, kind);

test('選んだ文字を包み、もう一度押すと外す。前後の空白は包まない', () => {
  assert.deepEqual(run('今日は 牛乳 を買う', 4, 6, inline('bold')), ['今日は **牛乳** を買う', '牛乳']);
  assert.deepEqual(run('今日は 牛乳 を買う', 3, 7, inline('bold')), ['今日は **牛乳** を買う', '牛乳']);
  assert.deepEqual(run('今日は **牛乳** を買う', 6, 8, inline('bold')), ['今日は 牛乳 を買う', '牛乳']);
  // 記号ごと選んでいても外す
  assert.deepEqual(run('今日は **牛乳** を買う', 4, 10, inline('bold')), ['今日は 牛乳 を買う', '牛乳']);
  // 書式の中にカーソルがあるだけでも外す
  assert.deepEqual(run('今日は **牛乳** を買う', 7, 7, inline('bold')), ['今日は 牛乳 を買う', '']);
  assert.deepEqual(run('a b', 0, 1, inline('italic')), ['*a* b', 'a']);
  assert.deepEqual(run('a b', 2, 3, inline('strike')), ['a ~~b~~', 'b']);
  assert.deepEqual(run('a b', 2, 3, inline('code')), ['a `b`', 'b']);
  // 後ろから選んでも同じ
  assert.deepEqual(run('今日は 牛乳 を買う', 6, 4, inline('bold')), ['今日は **牛乳** を買う', '牛乳']);
});

test('太字と斜体を重ねても、片方だけを外せる', () => {
  assert.deepEqual(run('**牛乳**', 2, 4, inline('italic')), ['***牛乳***', '牛乳']);
  assert.deepEqual(run('***牛乳***', 4, 4, inline('italic')), ['**牛乳**', '']);
  assert.deepEqual(run('***牛乳***', 4, 4, inline('bold')), ['*牛乳*', '']);
});

test('何も選んでいなければ記号を 2 つ入れ、もう一度押すと消す', () => {
  const [next] = run('a b', 1, 1, inline('bold'));
  assert.equal(next, 'a**** b');
  assert.deepEqual(run(next, 3, 3, inline('bold')), ['a b', '']);
});

test('何行かにまたがって選んだら、行ごとに包む', () => {
  assert.deepEqual(run('一行目\n二行目\n', 0, 8, inline('strike')), ['~~一行目~~\n~~二行目~~\n', '一行目~~\n~~二行目']);
  assert.deepEqual(run('~~一行目~~\n~~二行目~~', 2, 15, inline('strike')), ['一行目\n二行目', '一行目\n二行目']);
  assert.equal(toggleInline('a\n  \nb', 2, 4, 'bold'), null);
});

test('Tab で字下げを深くし、Shift+Tab で浅くする。カーソルは文字と一緒に動く', () => {
  assert.deepEqual(run('- a\n- b', 7, 7, (t, a, h) => indentLines(t, a, h)), ['- a\n  - b', '']);
  assert.deepEqual(indentLines('- a\n- b', 7, 7).selection, { anchor: 9, head: 9 });
  assert.deepEqual(run('- a\n  - b', 9, 9, (t, a, h) => indentLines(t, a, h, { outdent: true })), ['- a\n- b', '']);
  // 何行か選んだら、まとめて字下げする。空の行は飛ばす。次の行の頭までの選択は、その行を入れない
  assert.deepEqual(run('- a\n\n- b\n- c', 0, 9, (t, a, h) => indentLines(t, a, h)), ['  - a\n\n  - b\n- c', '- a\n\n  - b\n']);
  // 引用の中では > の後ろで字下げする
  assert.deepEqual(run('> - a', 5, 5, (t, a, h) => indentLines(t, a, h)), ['>   - a', '']);
  // 浅くするときは、タブと全角の空白は 1 文字、半角の空白は 2 つまで外す
  assert.deepEqual(run('\t- a\n　b\n   c', 0, 12, (t, a, h) => indentLines(t, a, h, { outdent: true }))[0], '- a\nb\n c');
  // 外す字下げが無ければ何もしない
  assert.equal(indentLines('- a', 0, 0, { outdent: true }), null);
});

// Enter を押した後の本文と、カーソルの前の文字。| がカーソル
function enter(textWithCursor) {
  const pos = textWithCursor.indexOf('|');
  const text = textWithCursor.replace('|', '');
  const result = continueList(text, pos);
  if (!result) return null;
  const next = applyChanges(text, result.changes);
  assert.equal(result.selection.anchor, result.selection.head);
  return next.slice(0, result.selection.anchor) + '|' + next.slice(result.selection.anchor);
}

// Tab（outdent なら Shift+Tab）を押した後の本文と、カーソル。| がカーソル
function tab(textWithCursor, outdent = false) {
  const pos = textWithCursor.indexOf('|');
  const text = textWithCursor.replace('|', '');
  const result = indentLines(text, pos, pos, { outdent });
  if (!result) return null;
  const next = applyChanges(text, result.changes);
  return next.slice(0, result.selection.anchor) + '|' + next.slice(result.selection.anchor);
}

test('Enter で箇条書き・チェックボックス・引用の記号が次の行にも付く', () => {
  assert.equal(enter('- 牛乳|'), '- 牛乳\n- |');
  assert.equal(enter('  * 牛乳|'), '  * 牛乳\n  * |');
  assert.equal(enter('- [x] 済んだ|'), '- [x] 済んだ\n- [ ] |');
  // ] の後ろに空白が無くても、チェックボックスとして続ける
  assert.equal(enter('- [ ]牛乳|'), '- [ ]牛乳\n- [ ] |');
  assert.equal(enter('> 引用|'), '> 引用\n> |');
  assert.equal(enter('> - 引用の中|'), '> - 引用の中\n> - |');
  // 文の途中で押すと、後ろの文字は次の項目に移る
  assert.equal(enter('- 牛乳|と卵'), '- 牛乳\n- |と卵');
});

test('Enter で番号が 1 つ増える。. と ) はそのまま', () => {
  assert.equal(enter('1. 牛乳|'), '1. 牛乳\n2. |');
  assert.equal(enter('9) 牛乳|'), '9) 牛乳\n10) |');
  assert.equal(enter('1. [ ] 牛乳|'), '1. [ ] 牛乳\n2. [ ] |');
  assert.equal(enter('- a\n  3. 入れ子|'), '- a\n  3. 入れ子\n  4. |');
});

test('途中に項目を足すと、下に続く同じリストの番号を振り直す', () => {
  assert.equal(enter('1. a|\n2. b\n3. c'), '1. a\n2. |\n3. b\n4. c');
  // 入れ子と、字下げした続きの文は飛ばして、同じリストだけを振り直す
  assert.equal(enter('1. a|\n   続き\n  1. x\n2. b'), '1. a\n2. |\n   続き\n  1. x\n3. b');
  // 入れ子の中で足したら、入れ子の中だけを振り直す
  assert.equal(enter('1. a\n  1. x|\n  2. y\n2. b'), '1. a\n  1. x\n  2. |\n  3. y\n2. b');
  // 番号がもう合っている所で止める
  assert.equal(enter('1. a|\n3. b\n4. c'), '1. a\n2. |\n3. b\n4. c');
  // 引用の中でも振り直す。> の後ろの空白が無い行も同じリスト
  assert.equal(enter('> 1. a|\n> 2. b\n>3. c'), '> 1. a\n> 2. |\n> 3. b\n>4. c');
  // 画面で同じリストに見えるものは、. と ) が混ざっていても振り直す
  assert.equal(enter('1. a|\n2) b'), '1. a\n2. |\n3) b');
  // 10 を超えて桁が増えても、カーソルは新しい項目の後ろ
  assert.equal(enter('8. a\n9. b|\n10. c'), '8. a\n9. b\n10. |\n11. c');
});

test('別のリストの番号は変えない', () => {
  // 空の行を挟んだら、別のリストとみなす
  assert.equal(enter('1. a|\n2. b\n\n1. x\n2. y'), '1. a\n2. |\n3. b\n\n1. x\n2. y');
  // 字下げの無い文と、箇条書きでリストが終わる
  assert.equal(enter('1. a|\n説明\n2. b'), '1. a\n2. |\n説明\n2. b');
  assert.equal(enter('1. a|\n- b\n2. c'), '1. a\n2. |\n- b\n2. c');
});

test('いちばん外側の中身の無い項目で Enter を押すと、記号を外してリストを終える', () => {
  assert.equal(enter('1. a\n2. |'), '1. a\n|');
  assert.equal(enter('- [ ] |'), '|');
  assert.equal(enter('- [ ]|'), '|');
  assert.equal(enter('> - |'), '> |');
  assert.equal(enter('> |'), '|');
});

test('入れ子の中身の無い項目で Enter を押すと、1 段浅くして外側のリストの次の項目にする', () => {
  assert.equal(enter('1. a\n  1. x\n  2. |'), '1. a\n  1. x\n2. |');
  assert.equal(enter('- a\n  - x\n  - |'), '- a\n  - x\n- |');
  assert.equal(enter('1. a\n  - x\n  - |'), '1. a\n  - x\n2. |');
  assert.equal(enter('- [ ] a\n  - x\n  - |'), '- [ ] a\n  - x\n- [ ] |');
  // 外側の下の番号も振り直し、入れ子に残った項目は 1 から数え直す
  assert.equal(enter('1. a\n  1. x\n  2. |\n  3. y\n2. b'), '1. a\n  1. x\n2. |\n  1. y\n3. b');
  assert.equal(enter('> 1. a\n>   - |'), '> 1. a\n> 2. |');
});

test('コードの中、リストでも引用でもない行、記号の途中では何もしない', () => {
  assert.equal(enter('```\n1. コード|\n```'), null);
  assert.equal(enter('```\n> 引用|\n```'), null);
  assert.equal(enter('ふつうの文|'), null);
  assert.equal(enter('---|'), null);
  assert.equal(enter('- - -|'), null);
  assert.equal(enter('1|. a'), null);
  assert.equal(enter('1.a|'), null);
});

test('番号の項目を Tab と Shift+Tab で動かすと、番号を振り直す', () => {
  // 入れ子にした項目は 1 から。外側の下の番号は詰める
  assert.equal(tab('1. a\n2. b|\n3. c'), '1. a\n  1. b|\n2. c');
  // 入れ子がもうあれば、その続きの番号にする
  assert.equal(tab('1. a\n  1. x\n2. b|\n3. c'), '1. a\n  1. x\n  2. b|\n2. c');
  // 外に出した項目は、外側の続きの番号にし、下も合わせる。入れ子に残った項目は 1 から
  assert.equal(tab('1. a\n  1. b|\n2. c', true), '1. a\n2. b|\n3. c');
  assert.equal(tab('1. a\n  1. x\n  2. b|\n  3. y\n2. c', true), '1. a\n  1. x\n2. b|\n  1. y\n3. c');
  // 番号の桁が変わっても、カーソルは文字と一緒に動く
  assert.equal(tab('9. a\n10. b|'), '9. a\n  1. b|');
  // 箇条書きは番号を変えない
  assert.equal(tab('- a\n- b|'), '- a\n  - b|');
});

// Backspace を押した後の本文と、カーソル。| がカーソル。記号の直後でなければ null
function backspace(textWithCursor) {
  const pos = textWithCursor.indexOf('|');
  const text = textWithCursor.replace('|', '');
  const result = removeMarker(text, pos);
  if (!result) return null;
  const next = applyChanges(text, result.changes);
  return next.slice(0, result.selection.anchor) + '|' + next.slice(result.selection.anchor);
}

// [ と ] の間を消した後の本文と、カーソル。番号がずれなければ null
function remove(textWithRange) {
  const from = textWithRange.indexOf('[');
  const to = textWithRange.indexOf(']') - 1;
  const text = textWithRange.replace('[', '').replace(']', '');
  const result = deleteRange(text, from, to);
  if (!result) return null;
  const next = applyChanges(text, result.changes);
  return next.slice(0, result.selection.anchor) + '|' + next.slice(result.selection.anchor);
}

test('記号の直後の Backspace で、記号とチェックボックスを消す。字下げと引用の > は残す', () => {
  assert.equal(backspace('- |牛乳'), '|牛乳');
  assert.equal(backspace('- [ ] |牛乳'), '|牛乳');
  assert.equal(backspace('  - |'), '  |');
  assert.equal(backspace('> 1. |引用'), '> |引用');
  // 記号の直後でなければ、ふつうの Backspace に任せる
  assert.equal(backspace('- 牛|乳'), null);
  assert.equal(backspace('-| 牛乳'), null);
  assert.equal(backspace('ふつう|'), null);
  assert.equal(backspace('- - -|'), null);
  assert.equal(backspace('```\n- |a\n```'), null);
});

test('番号の記号を Backspace で消すと、下の番号を消した項目の番号から振り直す', () => {
  assert.equal(backspace('1. a\n2. |b\n3. c\n4. d'), '1. a\n|b\n2. c\n3. d');
  assert.equal(backspace('1. |a\n2. b'), '|a\n1. b');
  // 入れ子の中なら、入れ子の中だけを振り直す
  assert.equal(backspace('1. a\n  1. |x\n  2. y\n2. b'), '1. a\n  |x\n  1. y\n2. b');
  // 空の行の後の、別のリストは変えない
  assert.equal(backspace('1. a\n2. |b\n\n3. c'), '1. a\n|b\n\n3. c');
});

test('項目の行を消すと、下に続く番号を振り直す', () => {
  // 行ごと選んで消す
  assert.equal(remove('1. a\n[2. b\n]3. c\n4. d'), '1. a\n|2. c\n3. d');
  // 行の頭で Backspace を押して、前の行とつなげる
  assert.equal(remove('1. a[\n]2. b\n3. c'), '1. a|2. b\n2. c');
  // 最初の項目を消したら、次の項目がその番号を引き継ぐ
  assert.equal(remove('[1. a\n]2. b\n3. c'), '|1. b\n2. c');
  assert.equal(remove('前の文[\n1. a]\n2. b'), '前の文|\n1. b');
  // 何行かまとめて消す
  assert.equal(remove('1. a\n[2. b\n3. c\n]4. d\n5. e'), '1. a\n|2. d\n3. e');
  // 入れ子の項目を消したら、入れ子の中だけを振り直す
  assert.equal(remove('1. a\n[  1. x\n]  2. y\n2. b'), '1. a\n|  1. y\n2. b');
  // 間の文を消して 2 つのリストがつながったら、続きの番号にする
  assert.equal(remove('1. a\n[説明\n]1. b'), '1. a\n|2. b');
});

test('番号がずれないときと、行が減らないときは振り直さない', () => {
  assert.equal(remove('1. a\n2. b\n[3. c]'), null);
  assert.equal(remove('1. [a]\n2. b'), null);
  assert.equal(remove('- a\n[- b\n]- c'), null);
  // 空の行を挟んだ別のリストは変えない
  assert.equal(remove('1. a\n[2. b\n]\n3. c'), null);
  // 番号を書き換えている途中は邪魔しない
  assert.equal(renumberEdit('1. a\n2. b', '1. a\n. b', 5, 5), null);
});

test('入力欄が変わった後の振り直し：切り取りや、選んだ行の上に書いたとき', () => {
  const before = '1. a\n2. b\n3. c';
  // 2 行目を切り取った
  const cut = renumberEdit(before, '1. a\n3. c', 5, 5, { from: 5, to: 10 });
  assert.equal(applyChanges('1. a\n3. c', cut.changes), '1. a\n2. c');
  assert.deepEqual(cut.selection, { anchor: 5, head: 5 });
  // 範囲が分からなくても、変わった所を探して振り直す
  const typed = renumberEdit(before, '1. ax\n3. c', 6, 6);
  assert.equal(applyChanges('1. ax\n3. c', typed.changes), '1. ax\n2. c');
});
