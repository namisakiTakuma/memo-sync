// 2 つの文章を行ごとに比べる（設定画面の「今と見比べる」で、バックアップの内容と今の内容を比べる）。
//
//   diffLines(before, after) … 同じ行のまとまり { type: 'same', lines } と、
//                              違う所のまとまり { type: 'change', del: before だけの行, add: after だけの行 } を順に並べる
//   mergeLines(parts, keep)  … keep に入っている番号の「違う所」は before の行を、ほかは after の行を使って、1 つの文章に戻す
//
// 比べ方は、いちばん長く共通する行の並び（LCS）。前後の同じ行は先に除いておく。
// それでも行が多すぎるとき（表が LIMIT を超えるとき）は、真ん中をまとめて 1 つの違う所として扱う。

const LIMIT = 4_000_000;

function lcsOps(x, y) {
  const n = x.length;
  const m = y.length;
  const w = m + 1;
  // t[i * w + j] は x[i..] と y[j..] の共通する行の数
  const t = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      ops.push(['same', x[i]]);
      i++;
      j++;
    } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) {
      ops.push(['del', x[i++]]);
    } else {
      ops.push(['add', y[j++]]);
    }
  }
  while (i < n) ops.push(['del', x[i++]]);
  while (j < m) ops.push(['add', y[j++]]);
  return ops;
}

export function diffLines(before, after) {
  const x = before.split('\n');
  const y = after.split('\n');
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }
  const midX = x.slice(start, endX);
  const midY = y.slice(start, endY);
  const ops = x.slice(0, start).map((line) => ['same', line]);
  if (midX.length && midY.length && midX.length * midY.length <= LIMIT) {
    ops.push(...lcsOps(midX, midY));
  } else {
    ops.push(...midX.map((line) => ['del', line]), ...midY.map((line) => ['add', line]));
  }
  ops.push(...x.slice(endX).map((line) => ['same', line]));

  const parts = [];
  for (const [kind, line] of ops) {
    let last = parts.at(-1);
    const type = kind === 'same' ? 'same' : 'change';
    if (last?.type !== type) {
      last = type === 'same' ? { type, lines: [] } : { type, del: [], add: [] };
      parts.push(last);
    }
    if (type === 'same') last.lines.push(line);
    else last[kind].push(line);
  }
  return parts;
}

export function mergeLines(parts, keep = new Set()) {
  const lines = [];
  parts.forEach((part, i) => {
    if (part.type === 'same') lines.push(...part.lines);
    else lines.push(...(keep.has(i) ? part.del : part.add));
  });
  return lines.join('\n');
}
