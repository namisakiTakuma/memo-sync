// 画面の動き（ばね）。Apple の Designing Fluid Interfaces（WWDC 2018）の考え方を、ここで使う分だけ書いたもの。
//
// - ばねは damping（減衰比。1 で行き過ぎずに止まる）と response（目標に着くまでのおよその秒数）で決める
// - 動いている途中で目標が変わったら、今見えている位置と速さのまま新しい目標へ向かう（止めてからやり直さない）
// - 横と縦は別々のばねで動かす（向きによって速さが違っても、ずれないように）
// - 「視差効果を減らす」を選んでいる人には、動かさずにその場で切り替える
//
// 外のライブラリは読み込まない決まりなので、ここで計算する（requestAnimationFrame で画面の書き換えに合わせる）。

export const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const running = new Set();
let frame = 0;
let last = 0;

function tick(now) {
  // タブを裏に回していた後などは、一度に進めすぎない（コマの時刻が呼んだ時より前のこともあるので、0 未満にもしない）
  const dt = Math.max(0, Math.min(0.064, (now - last) / 1000 || 1 / 60));
  last = now;
  for (const spring of running) spring.step(dt);
  frame = running.size ? requestAnimationFrame(tick) : 0;
}

function run(spring) {
  running.add(spring);
  if (frame) return;
  last = performance.now();
  frame = requestAnimationFrame(tick);
}

// 1 つの数を動かすばね。onUpdate(value) が毎回呼ばれる
export function createSpring({ value = 0, damping = 1, response = 0.35, onUpdate }) {
  const stiffness = ((2 * Math.PI) / response) ** 2;
  const friction = (4 * Math.PI * damping) / response;
  const spring = {
    value,
    velocity: 0,
    target: value,
    get moving() {
      return running.has(spring);
    },
    // 目標を変える。速さは今の速さを引き継ぐ（velocity を渡せば、その速さから始める）
    to(target, { velocity } = {}) {
      spring.target = target;
      if (velocity !== undefined) spring.velocity = velocity;
      if (reduceMotion()) {
        spring.jump(target);
        return;
      }
      run(spring);
    },
    jump(next) {
      running.delete(spring);
      spring.value = next;
      spring.target = next;
      spring.velocity = 0;
      onUpdate(next);
    },
    step(dt) {
      // 細かく刻んで進める（1 コマを 4 ミリ秒ずつに分ける）
      const count = Math.ceil(dt / 0.004);
      const h = dt / count;
      for (let i = 0; i < count; i++) {
        const force = -stiffness * (spring.value - spring.target) - friction * spring.velocity;
        spring.velocity += force * h;
        spring.value += spring.velocity * h;
      }
      if (Math.abs(spring.value - spring.target) < 0.05 && Math.abs(spring.velocity) < 0.5) {
        spring.value = spring.target;
        spring.velocity = 0;
        running.delete(spring);
      }
      onUpdate(spring.value);
    },
  };
  return spring;
}

// 並びを作り直す前と後で、同じ key の要素が「今見えている場所」から新しい場所へばねで動くようにする（FLIP）。
// 並べ替えのたびに要素を作り直していても、key ごとにばねを持ち続けるので、動いている途中で並びが変わっても速さが続く。
//   const motion = createLayoutMotion(box, (node) => node.dataset.id);
//   const before = motion.measure();
//   box.replaceChildren(...);
//   motion.play(before);
export function createLayoutMotion(container, keyOf, { damping = 1, response = 0.35 } = {}) {
  const moving = new Map(); // key → { node, x, y }

  // 入れ物の中での位置（入れ物がスクロールしていても変わらない値）
  function place(node) {
    const box = container.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return { x: rect.left - box.left + container.scrollLeft, y: rect.top - box.top + container.scrollTop };
  }

  // transform ではなく translate を使う。ボタンの transform には押したときの縮みと CSS の transition が付いていて、
  // 同じ所に書くと CSS がばねの位置を追いかけてしまうため（translate は transform と重ねて効く）
  function paint(entry) {
    const { x, y } = entry;
    entry.node.style.translate = Math.abs(x.value) < 0.01 && Math.abs(y.value) < 0.01 ? '' : `${x.value}px ${y.value}px`;
  }

  // 今見えている位置（動いている途中ならその位置）を覚える
  function measure() {
    const seen = new Map();
    for (const node of container.children) {
      const key = keyOf(node);
      if (key != null) seen.set(key, place(node));
    }
    return seen;
  }

  function play(before) {
    const kept = new Set();
    for (const node of container.children) {
      const key = keyOf(node);
      const from = key == null ? null : before.get(key);
      if (!from) continue;
      kept.add(key);
      let entry = moving.get(key);
      if (entry) {
        entry.node = node;
        node.style.translate = '';
      }
      const to = place(node);
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (!entry && Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      if (!entry) {
        entry = { node };
        entry.x = createSpring({ damping, response, onUpdate: () => paint(entry) });
        entry.y = createSpring({ damping, response, onUpdate: () => paint(entry) });
        moving.set(key, entry);
      }
      // 見えている位置を新しい場所からのずれに置き直し、速さはそのまま 0 へ向かわせる
      entry.x.value = dx;
      entry.y.value = dy;
      paint(entry);
      entry.x.to(0);
      entry.y.to(0);
    }
    for (const [key, entry] of moving) {
      if (kept.has(key) && (entry.x.moving || entry.y.moving)) continue;
      entry.x.jump(0);
      entry.y.jump(0);
      moving.delete(key);
    }
  }

  return { measure, play };
}

// 選んでいるものの下を滑って動く板（iOS のセグメントのつまみ）。
// target の位置と大きさに、横・縦・幅・高さを別々のばねで合わせる。初めて置くときは動かさない
export function createIndicator(node, { damping = 1, response = 0.35 } = {}) {
  let placed = false;
  const paint = () => {
    node.style.transform = `translate(${x.value}px, ${y.value}px)`;
    node.style.width = `${w.value}px`;
    node.style.height = `${h.value}px`;
  };
  const x = createSpring({ damping, response, onUpdate: paint });
  const y = createSpring({ damping, response, onUpdate: paint });
  const w = createSpring({ damping, response, onUpdate: paint });
  const h = createSpring({ damping, response, onUpdate: paint });

  function move(target) {
    node.hidden = !target;
    if (!target) {
      placed = false;
      return;
    }
    const goal = [target.offsetLeft, target.offsetTop, target.offsetWidth, target.offsetHeight];
    [x, y, w, h].forEach((spring, i) => (placed ? spring.to(goal[i]) : spring.jump(goal[i])));
    placed = true;
  }

  return { move };
}
