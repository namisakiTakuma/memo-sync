import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, mergeLines } from '../extension/lib/line-diff.js';

const BEFORE = '## 会議メモ\n- 画面の見直し\n- 来週までに案を出す\n- 予算は 30 万円まで\n- 次回は 12/23';
const AFTER = '## 会議メモ\n- 画面の見直し\n- 金曜までに案を出す\n- 次回は 12/23\n- 会場：3F';

test('同じ行と違う所を、順に並べる', () => {
  assert.deepEqual(diffLines(BEFORE, AFTER), [
    { type: 'same', lines: ['## 会議メモ', '- 画面の見直し'] },
    { type: 'change', del: ['- 来週までに案を出す', '- 予算は 30 万円まで'], add: ['- 金曜までに案を出す'] },
    { type: 'same', lines: ['- 次回は 12/23'] },
    { type: 'change', del: [], add: ['- 会場：3F'] },
  ]);
});

test('同じ文章なら、違う所は無い', () => {
  assert.deepEqual(diffLines('a\nb', 'a\nb'), [{ type: 'same', lines: ['a', 'b'] }]);
  assert.deepEqual(diffLines('', ''), [{ type: 'same', lines: [''] }]);
});

test('片方が空でも比べられる', () => {
  assert.deepEqual(diffLines('', 'a'), [{ type: 'change', del: [''], add: ['a'] }]);
  assert.deepEqual(diffLines('a\nb', 'a'), [
    { type: 'same', lines: ['a'] },
    { type: 'change', del: ['b'], add: [] },
  ]);
});

test('選んだ違う所だけ、前の行に戻す', () => {
  const parts = diffLines(BEFORE, AFTER);
  // 何も選ばなければ、今の内容のまま
  assert.equal(mergeLines(parts), AFTER);
  // すべて選べば、前の内容に戻る
  assert.equal(mergeLines(parts, new Set([1, 3])), BEFORE);
  // 1 か所だけ戻す。足された行はそのまま残る
  assert.equal(mergeLines(parts, new Set([1])), '## 会議メモ\n- 画面の見直し\n- 来週までに案を出す\n- 予算は 30 万円まで\n- 次回は 12/23\n- 会場：3F');
});

test('行がとても多いときは、真ん中をまとめて 1 つの違う所にする', () => {
  const before = ['頭', ...Array.from({ length: 2100 }, (_, i) => `前 ${i}`), '尾'].join('\n');
  const after = ['頭', ...Array.from({ length: 2100 }, (_, i) => `後 ${i}`), '尾'].join('\n');
  const parts = diffLines(before, after);
  assert.equal(parts.length, 3);
  assert.equal(parts[1].del.length, 2100);
  assert.equal(parts[1].add.length, 2100);
  assert.equal(mergeLines(parts, new Set([1])), before);
});
