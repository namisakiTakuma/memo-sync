// メモ編集画面（ポップアップとサイドパネルで共通）。
//
// 保存はバックグラウンドに頼み、画面は chrome.storage.local の変化を見て表示を合わせる。
// 入力中の文字を、少し前の自分の保存や他の端末の古い内容で上書きしないように、
// 画面側でも「どの版まで知っているか」（updatedAt）を持っておく。
//
// グループで絞り込んでいるときは、そのグループのタブだけを出す（番号は全体での番号のまま）。
// 「隠す」にしたメモは、「表示する」を押すまで中身を出さない。別のメモに移るか画面を閉じると、また隠す。
// パスワード・API キー・個人情報らしい文字は、入力欄の下とタブに印を出す（sensitive-bar.js）。
// 「書式を付けて表示」の間は、記号のまま表示する入力欄の代わりに、書式を付けたまま書ける入力欄を出す（live-editor.js）。
// 本文はどちらの間も el.memo.value に持つ（保存・コピー・検索はそれを読む）。
//
// お知らせはツールバーの下の行（notice.js）、同期の問題やはじめての案内は上の帯に出す。
// 出したもの（確認・帯・メニュー）は、どれも Esc で閉じられる。
//
// タブは番号だけ。グループはタブの上の行に並べ、タブを上のグループにドラッグすると入る（「すべて」に落とすと外れる）。
// 新しいグループは行の右端の「＋ グループ」から作り、表示中のメモを入れる（その場で名前を書く。inline-edit.js）。
// グループの並べ替え・名前を変える・やめるは、グループの右クリックで出すメニュー（menu.js）から。
// グループもタブと同じく、ドラッグか Alt + ←／→ で並べ替えられる（並びは lib/group-order.js）。

import {
  MAX_GROUP_LENGTH,
  MAX_MEMOS,
  MAX_TEXT_LENGTH,
  MIN_MEMOS,
  cleanLabel,
  groupNames,
  labelFields,
  labelOf,
  memoImageIds,
  setLabel,
  visibleIds,
} from '../lib/model.js';
import { MEMO_PREFIX, docFromParts, memoKey } from '../lib/local-doc.js';
import { extractLinks, linkLabel } from '../lib/links.js';
import { formatTimestamp, formatWhen } from '../lib/time-format.js';
import { GROUP_ORDER_KEY, placeGroup, readGroupOrder, renameGroupOrder, sortGroups, stepGroup } from '../lib/group-order.js';
import { errorText } from '../lib/errors.js';
import { APP_NAME, MODE_LABELS, applyAppName, describeProblem, describeStatus, firstLine, send } from './common.js';
import { createImageStrip } from './images.js';
import { createSearch } from './search.js';
import { createLiveEditor } from './live-editor.js';
import { applyChanges, continueList, deleteRange, indentLines, removeMarker, renumberEdit, toggleInline } from '../lib/edit-keys.js';
import { createSlashMenu, textareaCoords } from './slash-menu.js';
import { createMemoCopy } from './memo-copy.js';
import { createSensitiveBar } from './sensitive-bar.js';
import { createNotices } from './notice.js';
import { createMenu, isMenuKey } from './menu.js';
import { editInline } from './inline-edit.js';
import { createIndicator, createLayoutMotion } from './motion.js';
import { createPalette } from './palette.js';

const view = document.body.dataset.view;
const $ = (id) => document.getElementById(id);
const el = {
  editor: document.querySelector('.editor'),
  groups: $('groups'),
  tabs: $('tabs'),
  openSearch: $('open-search'),
  toggleVeil: $('toggle-veil'),
  togglePreview: $('toggle-preview'),
  live: $('live'),
  tabMenu: $('tab-menu'),
  veil: $('veil'),
  veilShow: $('veil-show'),
  veilOff: $('veil-off'),
  add: $('add'),
  remove: $('remove'),
  alert: $('alert'),
  alertText: $('alert-text'),
  alertOpen: $('alert-open'),
  alertClose: $('alert-close'),
  confirmTabs: $('confirm-tabs'),
  confirmTabsYes: $('confirm-tabs-yes'),
  confirmTabsNo: $('confirm-tabs-no'),
  memo: $('memo'),
  insertTime: $('insert-time'),
  insertUrl: $('insert-url'),
  count: $('count'),
  status: $('status'),
  links: $('links'),
  linkList: $('link-list'),
  openLinks: $('open-links'),
  confirmLinks: $('confirm-links'),
  confirmLinksText: $('confirm-links-text'),
  confirmLinksYes: $('confirm-links-yes'),
  confirmLinksNo: $('confirm-links-no'),
  switchView: $('switch-view'),
  openOptions: $('open-options'),
  viewer: $('viewer'),
};

// リンクの一覧に並べる数（残りは「すべて開く」の数で分かる）
const LINKS_SHOWN = 6;
// これより多いリンクを「すべて開く」ときは確かめる
const LINKS_CONFIRM = 10;
const UNDO_FOR = 10_000;

const state = {
  ready: false,
  meta: null,
  values: {}, // memo:<id> → { text, updatedAt }
  images: {}, // 画像の記録（本体は images.js が読む）
  mode: 'chrome',
  doc: { order: [], orderUpdatedAt: 0, memos: {}, images: {} },
  currentId: null,
  group: null, // 絞り込んでいるグループ（null はすべて）
  visible: [],
  shown: [], // タブに出しているメモ（グループで絞り込んだもの）
  groups: [], // グループの名前（画面に並べる順）
  groupOrder: [], // 並べ替えたグループの順（Chrome の同期機能に置く）
  revealedId: null, // 隠しているメモのうち、今だけ「表示する」を押したもの
  live: false, // 書式を付けて表示している間。前に閉じたときの表示で始める
  inlineEditing: false, // タブやグループの名前をその場で書き換えている間（その間はタブを作り直さない）
  pendingRender: false,
  lastEditAt: 0,
  sent: [], // 直近に保存を頼んだ本文。戻ってきた自分の保存で入力欄を書き換えないため
  composing: false,
  pendingExternal: false,
  applyingExternal: false, // 他の端末の内容を入力欄に映している間（その入力は保存し直さない）
  removingId: null, // この画面で削除したメモ（ほかの PC で消されたと知らせないため）
  prefs: {},
  links: [],
  windowId: null,
  canReadTabs: false,
  statusShown: false,
  status: null,
  dirty: false,
  problemDismissed: null, // 「閉じる」を押した同期の問題（同じ問題の間は出し直さない）
  syncUsage: null, // Chrome 同期の使用量 { bytes, quota }
  quotaDismissed: null, // 「閉じる」を押した容量の知らせの段階（'warn' | 'danger'）
  shortcuts: { open: '' },
};

// ---- 部品 ----

const notices = createNotices({ focusEditor: () => focusEditor() });
const showNotice = (text, tone, options) => notices.show(text, tone, options);

// 選んでいるタブの下を滑る板と、並びが変わったタブとグループをばねで動かす仕組み（motion.js）
const tabThumb = document.createElement('span');
tabThumb.className = 'tab-thumb';
tabThumb.setAttribute('aria-hidden', 'true');
el.tabs.classList.add('has-thumb');
const thumb = createIndicator(tabThumb);
const tabMotion = createLayoutMotion(el.tabs, (node) => node.dataset.id ?? null);
const groupMotion = createLayoutMotion(el.groups, (node) => (node.classList.contains('group-chip') ? (node.dataset.group ?? '') : null));

function openSettings(anchor = '') {
  chrome.tabs.create({ url: chrome.runtime.getURL(`ui/options.html${anchor ? `#${anchor}` : ''}`) });
}

const live = createLiveEditor({
  parent: el.live,
  maxLength: MAX_TEXT_LENGTH,
  // 「/」のメニューを開いている間は、↑↓・Enter・Tab・Esc をメニューに渡す
  keys: [
    { key: 'ArrowDown', run: () => slashMenu.key('down') },
    { key: 'ArrowUp', run: () => slashMenu.key('up') },
    { key: 'Enter', run: () => slashMenu.key('enter') },
    { key: 'Tab', run: () => slashMenu.key('enter') },
    { key: 'Escape', run: () => slashMenu.key('escape') },
    { key: 'Mod-/', run: () => slashMenu.openHere() },
  ],
  onChange: (text, inserted) => {
    el.memo.value = text;
    onInput();
    slashMenu.edited(inserted);
  },
  onSelect: () => {
    updateCount();
    slashMenu.sync();
  },
  onTooLong: () => showNotice(`1 つのメモは ${MAX_TEXT_LENGTH.toLocaleString()} 文字までです。それより後ろは入りません`, 'error'),
  imageUrl: (no) => strip.imageUrl(no),
  openImage: (no) => strip.openImage(no),
  openLink: (href) => chrome.tabs.create({ url: href }),
  onCompositionEnd: () => {
    if (!state.pendingExternal) return;
    state.pendingExternal = false;
    applyExternal();
  },
});
// 「/」で出すメニュー。今出している入力欄を相手にする
const liveSurface = {
  text: () => live.getText(),
  cursor: () => live.selection().end,
  coords: (pos) => live.coordsAt(pos),
  apply: (result) => live.edit(result),
  composing: () => live.composing(),
  hasFocus: () => live.hasFocus(),
  element: () => live.contentDOM,
};
const memoSurface = {
  text: () => el.memo.value,
  cursor: () => el.memo.selectionEnd,
  coords: (pos) => textareaCoords(el.memo, pos),
  apply: (result) => editTextarea(result),
  composing: () => state.composing,
  hasFocus: () => document.activeElement === el.memo,
  element: () => el.memo,
};
const slashMenu = createSlashMenu({
  box: $('slash-menu'),
  surface: () => (state.live ? liveSurface : memoSurface),
  onAction: (action) => (action === 'date' ? insertNow() : requestUrl()),
});
// sensitive-bar.js などが、どちらの入力欄でも同じように場所を選べるようにする
const memoInput = {
  get value() {
    return el.memo.value;
  },
  setSelectionRange(start, end) {
    if (state.live) live.select(start, end, { focus: false });
    else el.memo.setSelectionRange(start, end);
  },
  focus: () => focusEditor(),
};
const strip = createImageStrip({
  view,
  showNotice,
  onRemoved: (trashId, message) => offerUndo(trashId, message),
  onReplaced: (imageId, trashId) => offerRevert(imageId, trashId),
  canAdd: () => !isVeiled(),
  blockedMessage: '隠しているメモです。「表示する」を押してから貼ってください',
  openSettings: () => openSettings('sync-title'),
  focusEditor: () => focusEditor(),
  insertText: (text) => insertText(text),
  onPaint: () => repaintLive(),
});
const search = createSearch({
  getDoc: () => state.doc,
  onOpen: openResult,
  onToggle: (open) => {
    el.editor.classList.toggle('searching', open);
    if (!open) focusEditor();
  },
  onReplace: applyReplace,
});

const memoCopy = createMemoCopy({
  view,
  getMemo: () => ({ doc: state.doc, memoId: state.currentId }),
  getText: () => el.memo.value,
  isVeiled: () => isVeiled(),
  showNotice,
  say: (text) => notices.say(text),
  openMenu: (...args) => menu.open(...args),
});
// ⌘K で開く、操作とメモを名前で呼ぶ欄（palette.js）。項目は開くたびに、今のメモとグループに合わせて作る
const palette = createPalette({ getCommands: () => paletteCommands() });

function paletteCommands() {
  const id = state.currentId;
  const memo = state.doc.memos[id];
  const mod = isMac ? '⌘' : 'Ctrl+';
  const veiled = isVeiled();
  const commands = [];
  const add = (section, label, run, extra = {}) => commands.push({ section, label, run, ...extra });

  // 隠しているメモは、1 行目を出さない（名前でも探せない）
  state.visible.forEach((memoId, i) => {
    if (memoId === id) return;
    const other = state.doc.memos[memoId];
    const name = other.hidden ? '隠しているメモ' : firstLine(other.text).slice(0, 40) || '空のメモ';
    add('メモに移る', `メモ ${i + 1}「${name}」`, () => {
      select(memoId);
      focusEditor();
    }, { keywords: other.group ?? '' });
  });

  if (!veiled) {
    add('コピー', 'コピー（AI に渡す形）', () => memoCopy.copy(), { keywords: 'copy' });
    add('コピー', '書式付きでコピー', () => memoCopy.copy({ format: 'rich' }), { keywords: 'copy html' });
    add('コピー', '記号を外してコピー', () => memoCopy.copy({ format: 'plain' }), { keywords: 'copy text' });
    add('書く', '日時を入れる', insertNow, { keywords: 'date time 時刻 今日' });
    add('書く', 'URL を入れる', requestUrl, { keywords: 'url link リンク ページ' });
    add('書く', '表や見出しを入れる', () => {
      focusEditor();
      slashMenu.openHere();
    }, { shortcut: `${mod}/`, keywords: 'table heading check チェック' });
    add('書く', state.live ? '記号のまま表示する' : '書式を付けて表示する', () => setLive(!state.live, { focus: true }), {
      shortcut: `${mod}E`,
      keywords: 'markdown preview',
    });
  }
  add('このメモ', el.toggleVeil.getAttribute('aria-label') ?? 'このメモを隠す', () => el.toggleVeil.click(), { keywords: 'hide' });

  for (const name of state.groups) {
    if (memo?.group !== name) add('グループ', `グループ「${name}」に入れる`, () => moveToGroup(id, name), { keywords: 'group' });
  }
  if (memo?.group) add('グループ', `グループ「${memo.group}」から外す`, () => moveToGroup(id, ''), { keywords: 'group' });
  add('グループ', '新しいグループを作る', () => el.groups.querySelector('.group-add')?.click(), { keywords: 'group new' });
  if (state.group) add('グループ', 'すべてのメモを出す', () => setGroup(null), { keywords: 'group all' });
  for (const name of state.groups) {
    if (state.group !== name) add('グループ', `「${name}」のメモだけを出す`, () => setGroup(name), { keywords: 'group filter 絞り込む' });
  }

  if (!el.add.disabled) add('そのほか', 'メモを追加', () => el.add.click(), { keywords: 'new add 新しい' });
  add('そのほか', 'すべてのメモから探す', () => search.open({ replace: false }), { shortcut: `${mod}F`, keywords: 'search find 検索' });
  add('そのほか', 'すべてのメモで置換する', () => search.open({ replace: true }), { shortcut: isMac ? '⌘⇧H' : 'Ctrl+H', keywords: 'replace 置き換える' });
  add('そのほか', el.switchView.getAttribute('aria-label') ?? '表示を切り替える', () => el.switchView.click(), { keywords: 'panel popup' });
  add('そのほか', '設定を開く', () => el.openOptions.click(), { keywords: 'settings options' });
  return commands;
}

const sensitive = createSensitiveBar({
  textarea: memoInput,
  getMemo: () => ({ memoId: state.currentId, hidden: !!state.doc.memos[state.currentId]?.hidden }),
  // 書式を付けて表示している間は、選んだときに見える場所まで送っている
  scrollToOffset: (offset) => {
    if (!state.live) scrollToOffset(offset);
  },
  onHide: hideMemo,
});
const menu = createMenu(el.tabMenu);

// ---- 読み込み ----

async function readStorage() {
  const keys = ['meta', 'images', 'settings', 'ui', 'status', 'prefs', 'alert', 'dirty', 'onboarding', 'deliveryError'];
  let base = await chrome.storage.local.get(keys);
  if (!base.meta) {
    await send('ready');
    base = await chrome.storage.local.get(keys);
  }
  const order = Array.isArray(base.meta?.order) ? base.meta.order : [];
  state.meta = base.meta;
  state.values = order.length ? await chrome.storage.local.get(order.map(memoKey)) : {};
  state.images = base.images ?? {};
  state.mode = base.settings?.mode ?? 'chrome';
  state.prefs = base.prefs ?? {};
  state.doc = docFromParts(state.meta, state.values, state.images);
  return base;
}

async function init() {
  applyAppName();
  const base = await readStorage();
  if (!visibleIds(state.doc).length) {
    await send('add');
    await readStorage();
  }
  state.group = groupNames(state.doc).includes(base.ui?.group) ? base.ui.group : null;
  const shown = shownIds();
  state.currentId = shown.includes(base.ui?.currentId) ? base.ui.currentId : shown[0];
  state.dirty = !!base.dirty;
  // ポップアップでは「サイドパネルで開く」、サイドパネルでは「ポップアップに戻す」
  const switchLabel = view === 'popup' ? 'サイドパネルで開く' : 'ポップアップに戻す';
  el.switchView.title = switchLabel;
  el.switchView.setAttribute('aria-label', switchLabel);
  // サイドパネルの「ポップアップに戻す」で一時的に付けたポップアップを、設定どおりに外しておく
  if (view === 'popup' && state.prefs.openIn === 'panel') chrome.action.setPopup({ popup: '' }).catch(() => {});
  renderTabs();
  showCurrent();
  if (base.ui?.live) setLive(true);
  renderStatus(base.status);
  renderAlert(base.alert);
  renderDeliveryError(base.deliveryError);
  // 読み込みが終わるまでは書けないようにしている（メモが決まる前の入力が保存されないため）
  el.memo.readOnly = false;
  live.setEditable(true);
  state.ready = true;
  updatePlaceholder();
  focusEditor();
  loadGroupOrder();
  await showShortcuts();
  renderOnboarding(base.onboarding);
  checkSyncUsage();

  chrome.windows.getCurrent().then((win) => {
    state.windowId = win.id;
    // メモは一度に 1 か所だけに出す。ポップアップを開いたら、同じウィンドウのサイドパネルには閉じてもらう
    if (view === 'popup') chrome.runtime.sendMessage({ type: 'closePanel', windowId: win.id }).catch(() => {});
  });
  if (view === 'panel') {
    chrome.permissions.contains({ permissions: ['tabs'] }).then((granted) => {
      state.canReadTabs = granted;
    });
  }
  send('sync').catch(() => {});
  lastLiveSync = Date.now();
  setInterval(liveSync, LIVE_SYNC_INTERVAL);
}

// Google ドライブ同期では、他の端末で書き換わっても知らせが来ない。
// 画面を開いている間は 1 分ごとと、画面に戻ってきたときに取りに行く（Chrome 同期は知らせが来る）
const LIVE_SYNC_INTERVAL = 60_000;
const LIVE_SYNC_GAP = 15_000;
let lastLiveSync = 0;

function liveSync() {
  if (state.mode !== 'drive' || document.visibilityState !== 'visible') return;
  if (Date.now() - lastLiveSync < LIVE_SYNC_GAP) return;
  lastLiveSync = Date.now();
  send('sync').catch(() => {});
}

document.addEventListener('visibilitychange', liveSync);
window.addEventListener('focus', liveSync);

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes[GROUP_ORDER_KEY]) loadGroupOrder();
  if (area !== 'local' || !state.ready) return;
  strip.onStorageChange(changes);
  // 届いた変更で今のメモが消えたときに、何番のどのメモだったかを知らせるため
  const before = { memo: state.doc.memos[state.currentId], number: state.visible.indexOf(state.currentId) + 1 };
  let structural = false;
  let currentTouched = false;
  for (const [key, change] of Object.entries(changes)) {
    if (key === 'meta') {
      state.meta = change.newValue;
      structural = true;
    } else if (key === 'images') {
      state.images = change.newValue ?? {};
      structural = true;
    } else if (key === 'settings') {
      state.mode = change.newValue?.mode ?? 'chrome';
      strip.render(state.doc, state.currentId, state.mode);
      checkSyncUsage();
    } else if (key.startsWith(MEMO_PREFIX)) {
      const known = state.values[key];
      const next = change.newValue;
      if (!next) delete state.values[key];
      else if (!known || next.updatedAt >= known.updatedAt) state.values[key] = next;
      // 本文は少し前の自分の保存でも、名前などはその後に変わっていることがある
      else if ((next.labelAt ?? -1) > (known.labelAt ?? -1)) {
        state.values[key] = { text: known.text, updatedAt: known.updatedAt, ...labelOf(next) };
      } else continue; // 少し前の自分の保存が戻ってきただけ
      structural = true;
      if (key === memoKey(state.currentId)) currentTouched = true;
    } else if (key === 'status') {
      renderStatus(change.newValue);
    } else if (key === 'dirty') {
      state.dirty = !!change.newValue;
      paintStatus(state.status);
    } else if (key === 'alert') {
      renderAlert(change.newValue);
    } else if (key === 'onboarding') {
      renderOnboarding(change.newValue);
    } else if (key === 'deliveryError') {
      renderDeliveryError(change.newValue);
    } else if (key === 'prefs') {
      state.prefs = change.newValue ?? {};
      renderTabs();
    }
  }
  if (!structural) return;
  state.doc = docFromParts(state.meta, state.values, state.images);
  if (state.group && !groupNames(state.doc).includes(state.group)) state.group = null;
  if (!shownIds().includes(state.currentId)) {
    // 並びから消えたのは削除（グループが変わっただけなら、並びには残っている）
    const removed = !visibleIds(state.doc).includes(state.currentId);
    const removedElsewhere = removed && state.removingId !== state.currentId && before.memo && !before.memo.deleted;
    moveToNeighbor();
    if (removedElsewhere) tellRemovedElsewhere(before);
    return;
  }
  if (currentTouched) applyExternal();
  renderTabs();
  strip.render(state.doc, state.currentId, state.mode);
  search.refresh();
});

// ほかの PC で削除されたメモを開いていたとき
function tellRemovedElsewhere({ memo, number }) {
  const name = memoLabel(memo);
  showNotice(`メモ ${number}${name}は、ほかの PC で削除されました。ゴミ箱から戻せます`, 'info', {
    action: { label: 'ゴミ箱を開く', run: () => openSettings('trash-title') },
    duration: 20_000,
  });
}

// 確認やお知らせでメモを指すときの 1 行目（「請求書」）。隠しているメモは中身を出さない
function memoLabel(memo) {
  if (!memo || memo.hidden) return '';
  const line = firstLine(memo.text);
  return line ? `「${line.length > 20 ? `${line.slice(0, 20)}…` : line}」` : '';
}

// ---- 表示 ----

function shownIds() {
  const visible = visibleIds(state.doc);
  return state.group ? visible.filter((id) => state.doc.memos[id].group === state.group) : visible;
}

function renderTabs() {
  const visible = visibleIds(state.doc);
  state.visible = visible;
  state.shown = shownIds();
  const natural = groupNames(state.doc);
  state.groups = sortGroups(natural, state.groupOrder);
  el.add.disabled = visible.length >= MAX_MEMOS;
  el.add.title = el.add.disabled ? `メモは ${MAX_MEMOS} 個までです` : 'メモを追加';
  el.remove.disabled = visible.length <= MIN_MEMOS;
  el.remove.title = el.remove.disabled ? '最後のメモは削除できません' : '表示中のメモを削除';
  renderVeil();
  // 名前をその場で書き換えている間は作り直さない（書いている欄が消えないように）。終わったら作り直す
  if (state.inlineEditing) {
    state.pendingRender = true;
    return;
  }
  // チップを作り直すと、載せていたチップから離れた知らせが来ないので、浮かせていたら戻しておく
  spotlight(null);
  renderGroups();
  // 作り直してもキー操作の場所が外れないように、選んでいたタブを覚えておく
  const focusedId = el.tabs.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  const current = state.shown.includes(state.currentId) ? state.currentId : state.shown[0];
  const before = tabMotion.measure();
  el.tabs.replaceChildren(
    tabThumb,
    ...state.shown.map((id) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tab';
      button.draggable = true;
      button.dataset.id = id;
      // タブの並びは Tab キー 1 回で入り、←→ で移る（選んでいるタブだけを止まり先にする）
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(id === state.currentId));
      button.setAttribute('aria-controls', state.live ? 'live' : 'memo');
      button.tabIndex = id === current ? 0 : -1;
      decorateTab(button, id);
      button.addEventListener('click', () => {
        select(id);
        focusEditor();
      });
      return button;
    }),
  );
  // 並びが変わったタブは前の場所から動いて見せ、選んでいるタブの下へ板を滑らせる
  tabMotion.play(before);
  thumb.move(el.tabs.querySelector('.tab[aria-selected="true"]'));
  if (focusedId) tabButton(focusedId)?.focus();
  // タブが何行にもなってスクロールしているときも、選んでいるタブを見える位置に出す
  el.tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
}

const tabButton = (id) => el.tabs.querySelector(`.tab[data-id="${id}"]`);
const groupChipButton = (name) => [...el.groups.querySelectorAll('.group-chip')].find((chip) => chip.dataset.group === name);

// グループは色で分けない（タブにも印は付けない）。「すべて」を出しているときにグループのチップに載せると
// （キーボードではチップにフォーカスがある間）、そのグループのタブだけを濃く残し、ほかを薄くする。
// group が null なら元に戻す
function spotlight(group) {
  const on = !!group && !state.group;
  el.tabs.classList.toggle('spotlight', on);
  for (const tab of el.tabs.querySelectorAll('.tab')) tab.classList.toggle('lit', on && tab.dataset.group === group);
}

async function loadGroupOrder() {
  try {
    state.groupOrder = await readGroupOrder(chrome.storage.sync);
  } catch {
    state.groupOrder = [];
  }
  renderTabs();
}

async function saveGroupOrder(order, { render = true } = {}) {
  state.groupOrder = order;
  if (render) renderTabs();
  try {
    await chrome.storage.sync.set({ [GROUP_ORDER_KEY]: order });
  } catch (error) {
    showNotice(errorText(error, 'グループの並びを保存できませんでした。'), 'error');
  }
}

// next は画面に並べるグループの新しい順。変わったときだけ保存する
function reorderGroups(next) {
  if (next.every((name, i) => name === state.groups[i])) return;
  saveGroupOrder(next);
}

// タブの上に「すべて」と各グループを並べ、右端に「＋ グループ」を置く（グループが無いときはボタンだけ）
function renderGroups() {
  const names = state.groups;
  el.groups.hidden = false;
  // 作り直してもキー操作の場所が外れないように、選んでいたグループを覚えておく（「すべて」は空の名前）
  const active = el.groups.contains(document.activeElement) ? document.activeElement : null;
  const focused = active?.classList.contains('group-chip') ? (active.dataset.group ?? '') : null;
  const count = (name) => state.visible.filter((id) => state.doc.memos[id].group === name).length;
  const chips = names.length ? [groupChip(null, 'すべて', state.visible.length), ...names.map((name) => groupChip(name, name, count(name)))] : [];
  const before = groupMotion.measure();
  el.groups.replaceChildren(...chips, addGroupButton());
  groupMotion.play(before);
  if (focused === '') el.groups.querySelector('.group-chip:not([data-group])')?.focus();
  else if (focused) groupChipButton(focused)?.focus();
  else if (active?.classList.contains('group-add')) el.groups.querySelector('.group-add')?.focus();
}

function addGroupButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'group-add';
  button.textContent = '＋ グループ';
  button.title = '新しいグループを作る';
  button.addEventListener('click', () => newGroupInline(button));
  return button;
}

// 「＋ グループ」の場所で名前を書いて、新しいグループを作る（createGroup）
function newGroupInline(button) {
  const id = state.currentId;
  const grouped = !!state.doc.memos[id]?.group;
  menu.close({ focus: false });
  state.inlineEditing = true;
  editInline(button, {
    placeholder: '例：仕事',
    maxLength: MAX_GROUP_LENGTH,
    label: grouped ? '新しいグループの名前。決めると、新しいメモがそのグループにできます' : `新しいグループの名前。決めるとメモ ${state.visible.indexOf(id) + 1} が入ります`,
    onCommit: (value) => {
      const name = cleanLabel(value, MAX_GROUP_LENGTH);
      if (name) createGroup(id, name);
    },
    onEnd: () => {
      endInlineEdit();
      return el.groups.querySelector('.group-add');
    },
  });
}

// グループに入っていない表示中のメモは、新しいグループに入れる。
// 別のグループに入っているメモは動かさず、新しいメモを作って入れる（メモが 1 つだけのグループが消えないように）
async function createGroup(id, name) {
  const memo = state.doc.memos[id];
  if (!memo) return;
  if (!memo.group) {
    moveToGroup(id, name);
    return;
  }
  if (state.groups.includes(name)) {
    setGroup(name);
    showNotice(`グループ「${name}」はもうあります`);
    return;
  }
  try {
    const created = await send('add', { group: name });
    await readStorage();
    state.group = name;
    select(created);
    focusEditor();
    showNotice(`グループ「${name}」を作りました`);
  } catch (error) {
    showNotice(errorText(error), 'error');
  }
}

function groupChip(group, label, count) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'group-chip';
  button.setAttribute('aria-pressed', String(state.group === group));
  const name = document.createElement('span');
  name.className = 'group-name';
  name.textContent = label;
  const number = document.createElement('span');
  number.className = 'group-count';
  number.textContent = String(count);
  button.append(name, number);
  button.addEventListener('click', () => setGroup(group));
  // タブをここに落とすと、このグループに入る。「すべて」に落とすとグループから外れる
  button.addEventListener('dragover', (event) => {
    if (!isTabDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    button.classList.add('drop-target');
  });
  button.addEventListener('dragleave', () => button.classList.remove('drop-target'));
  button.addEventListener('drop', (event) => {
    if (!isTabDrag(event)) return;
    event.preventDefault();
    button.classList.remove('drop-target');
    const id = draggingId;
    draggingId = null;
    moveToGroup(id, group ?? '');
  });
  if (!group) {
    button.title = 'すべてのメモを出す\nタブをここにドラッグすると、グループから外れます';
    return button;
  }
  button.dataset.group = group;
  button.draggable = true;
  button.addEventListener('pointerenter', () => spotlight(group));
  button.addEventListener('pointerleave', () => spotlight(null));
  button.addEventListener('focus', () => spotlight(group));
  button.addEventListener('blur', () => spotlight(null));
  button.title = `「${group}」のメモだけを出す\nダブルクリック：名前を変える\n右クリック：メモを入れる・外す、並べ替える、名前を変える、グループをやめる\nドラッグか Alt+←→：並べ替え\nタブをここにドラッグすると、このグループに入ります`;
  button.setAttribute('aria-label', `グループ「${group}」のメモ ${count} 件だけを出す`);
  button.setAttribute('aria-description', 'Shift+F10 でメニューを開く。Alt と左右の矢印で並べ替える');
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    openGroupMenu(group);
  });
  button.addEventListener('keydown', (event) => {
    // Alt + ←→ で並べ替え
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      reorderGroups(stepGroup(state.groups, group, event.key === 'ArrowLeft' ? -1 : 1));
      return;
    }
    if (!isMenuKey(event)) return;
    event.preventDefault();
    openGroupMenu(group);
  });
  return button;
}

function setGroup(group) {
  if (state.group === group) return;
  state.group = group;
  const shown = shownIds();
  if (shown.includes(state.currentId)) {
    saveUi();
    renderTabs();
  } else {
    select(shown[0], { force: true });
  }
}

const TAB_HINT = 'ドラッグか Alt+←→：並べ替え ／ 上のグループにドラッグ：グループに入れる';

// 番号と、設定で選んだときは 1 行目。隠しているメモは 1 行目を出さない
function decorateTab(button, id) {
  const memo = state.doc.memos[id];
  const line = memo.hidden ? '' : firstLine(memo.text);
  const images = memoImageIds(state.doc, id).length;
  const label = state.prefs.tabLabel === 'title' ? line : '';
  const number = state.visible.indexOf(id) + 1;
  // パスワードや個人情報らしい文字があるメモ（隠しているメモには付けない）
  const flagged = !memo.hidden && sensitive.findingsOf(memo.text).length > 0;
  const what = memo.hidden ? '隠しているメモ' : line ? line.slice(0, 60) : images ? `画像 ${images} 枚` : '空のメモ';
  button.title = [what, memo.group ? `グループ：${memo.group}` : '', flagged ? '要注意の文字があります' : '', TAB_HINT].filter(Boolean).join('\n');
  // 読み上げでは、番号のほかに 1 行目・グループ・隠しているか・要注意かも伝える
  const spoken = [
    `メモ ${number}`,
    line ? line.slice(0, 30) : '',
    memo.group ? `グループ「${memo.group}」` : '',
    memo.hidden ? '隠しています' : '',
    flagged ? '要注意の文字があります' : '',
  ];
  button.setAttribute('aria-label', spoken.filter(Boolean).join('・'));
  button.classList.toggle('has-text', memo.text.trim() !== '' || images > 0);
  button.classList.toggle('is-hidden', !!memo.hidden);
  button.classList.toggle('has-sensitive', flagged);
  // グループのチップに載せたときに、このタブを浮かせるかどうかの目印
  if (memo.group) button.dataset.group = memo.group;
  else delete button.dataset.group;
  const numberText = document.createElement('span');
  numberText.textContent = String(number);
  const parts = [numberText];
  if (memo.hidden) parts.push(lockIcon());
  if (label) {
    const name = document.createElement('span');
    name.className = 'tab-name';
    name.textContent = label.slice(0, 40);
    parts.push(name);
  }
  button.replaceChildren(...parts);
}

function lockIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'tab-lock');
  svg.setAttribute('aria-hidden', 'true');
  const body = document.createElementNS(ns, 'rect');
  for (const [name, value] of Object.entries({ x: 3, y: 7, width: 10, height: 7.5, rx: 1.5, fill: 'currentColor' })) body.setAttribute(name, value);
  const shackle = document.createElementNS(ns, 'path');
  for (const [name, value] of Object.entries({ d: 'M5.2 7V5.2a2.8 2.8 0 0 1 5.6 0V7', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 })) {
    shackle.setAttribute(name, value);
  }
  svg.append(body, shackle);
  return svg;
}

function saveUi() {
  chrome.storage.local.set({ ui: { currentId: state.currentId, group: state.group, live: state.live } });
}

function select(id, { force = false } = {}) {
  if (id === state.currentId && !force) return;
  // 絞り込んでいるグループの外のメモ（ゴミ箱から戻したものなど）を開くときは、絞り込みを外す
  if (!shownIds().includes(id)) state.group = null;
  state.currentId = id;
  state.revealedId = null;
  saveUi();
  // 前のメモについての確認や欄は閉じる（別のメモで押してしまわないように）
  closeBar(el.confirmTabs);
  closeBar(el.confirmLinks);
  memoCopy.hide();
  menu.close({ focus: false });
  showCurrent();
  renderTabs();
}

function focusEditor() {
  if (isVeiled()) el.veilShow.focus();
  else if (state.live) live.focus();
  else el.memo.focus();
}

// 確認などの帯を閉じる。閉じたら true（returnTo にフォーカスを戻す）
function closeBar(box, returnTo = null) {
  if (box.hidden) return false;
  const hadFocus = box.contains(document.activeElement);
  box.hidden = true;
  if (returnTo && (hadFocus || document.activeElement === document.body)) returnTo.focus();
  return true;
}

// ---- タブの並べ替え（ドラッグ、または Alt + ←／→）とキー操作 ----

const TAB_TYPE = 'application/x-memo-sync-tab';
let draggingId = null;

// ドラッグしているのがこの画面のタブか。落とした後にタブを作り直すと、元のタブに dragend が届かず
// draggingId が残ることがあるので、ドラッグの中身の種類でも確かめる
const isTabDrag = (event) => !!draggingId && !!event.dataTransfer?.types.includes(TAB_TYPE);

function clearDropMarks({ keepDragging = false } = {}) {
  for (const tab of el.tabs.querySelectorAll('.tab')) {
    tab.classList.remove('drop-before', 'drop-after');
    if (!keepDragging) tab.classList.remove('dragging');
  }
}

// ids はタブに出しているメモの新しい並び。絞り込んでいるときは、出していないメモの位置は変えない
function applyOrder(shownOrder) {
  if (shownOrder.every((id, i) => id === state.shown[i])) return;
  const shown = new Set(state.shown);
  let index = 0;
  const ids = state.visible.map((id) => (shown.has(id) ? shownOrder[index++] : id));
  // 保存の返事を待たずに並べ替えて見せる（保存が届けば同じ並びになる）
  const visible = new Set(state.visible);
  let next = 0;
  state.doc = { ...state.doc, order: state.doc.order.map((id) => (visible.has(id) ? ids[next++] : id)) };
  renderTabs();
  send('reorder', { ids }).catch(async (error) => {
    showNotice(errorText(error), 'error');
    await readStorage();
    renderTabs();
  });
}

// ドラッグしている間は、入る場所へタブそのものを動かし、まわりのタブがばねでよけて隙間を作る（落とす前に結果が見える）。
// 並びを決めるのは落としたときだけ。タブの溝の外へ出たり、Esc でやめたりしたら、元の並びへ戻る
let dragOrder = null; // ドラッグを始めたときの並び
let swappedWith = null; // 直前に入れ替えたタブ（幅の違うタブの上で、行ったり来たりしないように）

function placeDragged(order) {
  const before = tabMotion.measure();
  for (const id of order) {
    const tab = tabButton(id);
    if (tab) el.tabs.append(tab);
  }
  tabMotion.play(before);
  thumb.move(el.tabs.querySelector('.tab[aria-selected="true"]'));
}

const liveOrder = () => [...el.tabs.querySelectorAll('.tab')].map((tab) => tab.dataset.id);

el.tabs.addEventListener('dragstart', (event) => {
  const tab = event.target.closest?.('.tab');
  if (!tab) return;
  draggingId = tab.dataset.id;
  dragOrder = liveOrder();
  swappedWith = null;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(TAB_TYPE, draggingId);
  // ドラッグの絵を撮った後に、元の場所を枠だけにする（同じ時に変えると、絵まで枠だけになる）
  requestAnimationFrame(() => {
    if (draggingId === tab.dataset.id) tab.classList.add('dragging');
  });
});

el.tabs.addEventListener('dragover', (event) => {
  if (!isTabDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  const tab = event.target.closest?.('.tab');
  if (!tab || tab.dataset.id === draggingId) {
    swappedWith = null;
    return;
  }
  if (tab.dataset.id === swappedWith) return;
  // 指しているタブの場所へ入る。そのタブは、ドラッグしているタブが空けた側へずれる
  const order = liveOrder().filter((id) => id !== draggingId);
  const at = order.indexOf(tab.dataset.id);
  const from = liveOrder().indexOf(draggingId);
  order.splice(from <= at ? at + 1 : at, 0, draggingId);
  swappedWith = tab.dataset.id;
  placeDragged(order);
});

el.tabs.addEventListener('dragleave', (event) => {
  if (!isTabDrag(event) || el.tabs.contains(event.relatedTarget)) return;
  swappedWith = null;
  if (dragOrder) placeDragged(dragOrder);
});

el.tabs.addEventListener('drop', (event) => {
  if (!isTabDrag(event)) return;
  event.preventDefault();
  const ids = liveOrder();
  draggingId = null;
  dragOrder = null;
  clearDropMarks();
  applyOrder(ids);
});

el.tabs.addEventListener('dragend', () => {
  // 溝の外で離したとき・Esc でやめたときは、元の並びへ戻す（グループへ入れたときも並びは変えない）
  if (dragOrder && liveOrder().some((id, i) => id !== dragOrder[i])) placeDragged(dragOrder);
  draggingId = null;
  dragOrder = null;
  swappedWith = null;
  clearDropMarks();
});

// ---- グループの並べ替え（ドラッグ）。「すべて」は左端のまま動かさない ----

const GROUP_TYPE = 'application/x-memo-sync-group';
let draggingGroup = null;

// タブと同じく、落とした後に作り直したチップには dragend が届かないので、中身の種類でも確かめる
const isGroupDrag = (event) => draggingGroup !== null && !!event.dataTransfer?.types.includes(GROUP_TYPE);

function clearGroupDropMarks({ keepDragging = false } = {}) {
  for (const chip of el.groups.querySelectorAll('.group-chip')) {
    chip.classList.remove('drop-before', 'drop-after');
    if (!keepDragging) chip.classList.remove('dragging');
  }
}

// ドラッグ中のグループを、どのグループの前（または後ろ）に入れるか
function groupDropTarget(event) {
  const chip = event.target.closest?.('.group-chip[data-group]');
  if (!chip || !isGroupDrag(event) || chip.dataset.group === draggingGroup) return null;
  const rect = chip.getBoundingClientRect();
  return { chip, after: event.clientX > rect.left + rect.width / 2 };
}

el.groups.addEventListener('dragstart', (event) => {
  const chip = event.target.closest?.('.group-chip[data-group]');
  if (!chip) return;
  draggingGroup = chip.dataset.group;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData(GROUP_TYPE, draggingGroup);
  chip.classList.add('dragging');
});

el.groups.addEventListener('dragover', (event) => {
  const target = groupDropTarget(event);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  clearGroupDropMarks({ keepDragging: true });
  target.chip.classList.add(target.after ? 'drop-after' : 'drop-before');
});

el.groups.addEventListener('dragleave', (event) => {
  if (!el.groups.contains(event.relatedTarget)) clearGroupDropMarks({ keepDragging: true });
});

el.groups.addEventListener('drop', (event) => {
  const target = groupDropTarget(event);
  if (!target) return;
  event.preventDefault();
  const name = draggingGroup;
  draggingGroup = null;
  reorderGroups(placeGroup(state.groups, name, target.chip.dataset.group, target.after));
});

el.groups.addEventListener('dragend', () => {
  draggingGroup = null;
  clearGroupDropMarks();
});

// グループをダブルクリックすると名前を変える。1 回目のクリックでチップが作り直されても届くように、行で受ける
el.groups.addEventListener('dblclick', (event) => {
  const chip = event.target.closest?.('.group-chip[data-group]');
  if (chip) renameGroupInline(chip.dataset.group);
});

el.tabs.addEventListener('keydown', (event) => {
  const tab = event.target.closest?.('.tab');
  if (!tab) return;
  const ids = [...state.shown];
  const from = ids.indexOf(tab.dataset.id);
  // ←→ で隣のメモへ、Home・End で端のメモへ
  if (!event.altKey && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const steps = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: ids.length - 1 };
    const to = (steps[event.key] + ids.length) % ids.length;
    select(ids[to]);
    el.tabs.querySelector(`[data-id="${ids[to]}"]`)?.focus();
    return;
  }
  // Alt + ←→ で並べ替え
  if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const id = tab.dataset.id;
  const to = from + (event.key === 'ArrowLeft' ? -1 : 1);
  if (to < 0 || to >= ids.length) return;
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  applyOrder(ids);
});

function moveToNeighbor() {
  const visible = visibleIds(state.doc);
  if (!visible.length) {
    send('add').catch((error) => showNotice(errorText(error), 'error'));
    return;
  }
  let shown = shownIds();
  if (!shown.length) {
    state.group = null;
    shown = visible;
  }
  const index = Math.max(0, state.shown.indexOf(state.currentId));
  select(shown[Math.min(index, shown.length - 1)], { force: true });
}

function showCurrent() {
  const memo = state.doc.memos[state.currentId];
  slashMenu.close();
  el.memo.value = memo && !memo.deleted ? memo.text : '';
  live.setText(el.memo.value);
  state.pendingExternal = false;
  updateLinks();
  updateCount();
  strip.render(state.doc, state.currentId, state.mode);
  renderVeil();
  updatePlaceholder();
}

// 空のメモには、使い方を 1 つ添える。書き始めれば消えるので邪魔にならない。別のメモを開くたびに次のヒントにする。
// 設定画面や README を読まないと気づけない操作を、使う場所で知らせるため
let tipAt = -1;
let tipFor = null;
function hints() {
  const mod = isMac ? '⌘' : 'Ctrl+';
  return [
    `行の頭で / を打つと、表・見出し・チェックボックスを入れられます（日本語入力中は ${mod}/）`,
    `${mod}E で、見出しや表を整えた見た目のまま書けます`,
    `ほかのページで文字を選んで右クリック →「選んだ文字を${APP_NAME}に送る」で、ここに入ります`,
    `${mod}F で、すべてのメモから探せます`,
    `${mod}K で、コピーの形・グループ・ほかのメモなどを名前で呼べます`,
    '「コピー」で、Claude Code などの AI にそのまま貼れる形でコピーします',
  ];
}

function updatePlaceholder() {
  if (!state.ready) return;
  const moved = tipFor !== state.currentId;
  tipFor = state.currentId;
  if (moved && !el.memo.value) tipAt += 1;
  const list = hints();
  el.memo.placeholder = `ここに書くと自動で保存します\n\nヒント：${list[Math.max(0, tipAt) % list.length]}`;
  live.setPlaceholder(el.memo.placeholder);
}

// 他の端末（または別の画面）で変わった内容を入力欄に映す。
// 書いている最中は、変わったところだけを差し替える（入力欄の「元に戻す」の記録を消さないため）
function applyExternal() {
  const memo = state.doc.memos[state.currentId];
  if (!memo || memo.deleted || memo.text === el.memo.value || state.sent.includes(memo.text)) return;
  if (state.composing || live.composing()) {
    state.pendingExternal = true;
    return;
  }
  replaceEditorText(memo.text);
}

// 入力欄の文字を next にする。書いている最中は変わったところだけを差し替え、カーソルとスクロールを保つ
function replaceEditorText(next) {
  const old = el.memo.value;
  const { selectionStart, selectionEnd, scrollTop } = el.memo;
  if (document.activeElement === el.memo) {
    let start = 0;
    while (start < old.length && start < next.length && old[start] === next[start]) start++;
    let tail = 0;
    while (tail < old.length - start && tail < next.length - start && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    state.applyingExternal = true;
    el.memo.setSelectionRange(start, old.length - tail);
    const ok = document.execCommand('insertText', false, next.slice(start, next.length - tail));
    state.applyingExternal = false;
    if (!ok || el.memo.value !== next) el.memo.value = next;
    // 変わったところより後ろのカーソルは、増えた（減った）分だけずらす
    const delta = next.length - old.length;
    const shift = (pos) => (pos <= start ? pos : pos >= old.length - tail ? pos + delta : start);
    el.memo.setSelectionRange(shift(selectionStart), shift(selectionEnd));
  } else {
    el.memo.value = next;
    el.memo.setSelectionRange(Math.min(selectionStart, next.length), Math.min(selectionEnd, next.length));
  }
  el.memo.scrollTop = scrollTop;
  if (state.live) live.applyText(next);
  updateLinks();
  updateCount();
  sensitive.schedule();
}

// ---- 検索の結果を開く ----

function openResult({ id, start, end }) {
  if (!visibleIds(state.doc).includes(id)) return;
  select(id, { force: true });
  if (state.live) {
    live.select(start, end);
    return;
  }
  el.memo.focus();
  el.memo.setSelectionRange(start, end);
  scrollToOffset(start);
}

// 本文の offset 文字目が入力欄の上のほうに見えるようにスクロールする。
// 同じ幅・同じ文字の見えない箱に手前までの本文を入れて、高さを測る
function scrollToOffset(offset) {
  const style = getComputedStyle(el.memo);
  const mirror = document.createElement('div');
  for (const name of ['boxSizing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize']) {
    mirror.style[name] = style[name];
  }
  Object.assign(mirror.style, {
    position: 'absolute',
    top: '0',
    left: '-10000px',
    visibility: 'hidden',
    width: `${el.memo.clientWidth}px`,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
  });
  mirror.textContent = el.memo.value.slice(0, offset);
  document.body.append(mirror);
  const top = mirror.scrollHeight;
  mirror.remove();
  el.memo.scrollTop = Math.max(0, top - el.memo.clientHeight / 3);
}

// Chrome 同期の残り（日本語ならおよそ何文字か。1 文字 3 バイトとして数える）
function syncRoom() {
  if (state.mode !== 'chrome' || !state.syncUsage) return null;
  const { bytes, quota } = state.syncUsage;
  return { ratio: bytes / quota, chars: Math.max(0, Math.floor((quota * 0.98 - bytes) / 3)) };
}

// 改行を除いた文字数。文字を選んでいるときは、選んだ分も出す。
// Chrome 同期の容量が残り少ないときは、残りの文字数も出す
function updateCount() {
  const chars = (text) => [...text.replace(/\n/g, '')].length;
  const { value } = el.memo;
  const { start, end } = state.live ? live.selection() : { start: el.memo.selectionStart, end: el.memo.selectionEnd };
  const focused = state.live ? live.hasFocus() : document.activeElement === el.memo;
  const total = chars(value);
  const selected = focused && end > start ? chars(value.slice(start, end)) : 0;
  const room = syncRoom();
  const left = room && room.ratio >= 0.7 ? `・残り約 ${room.chars.toLocaleString()} 字` : '';
  el.count.textContent = (selected ? `${selected.toLocaleString()} / ${total.toLocaleString()} 文字` : `${total.toLocaleString()} 文字`) + left;
  const base = selected ? '選んだ文字数 / 全体の文字数。改行は数えません' : '文字数。改行は数えません';
  el.count.title = room ? `${base}。Chrome 同期の残りは、すべてのメモ合わせて約 ${room.chars.toLocaleString()} 字です` : base;
}

function updateLinks() {
  const links = extractLinks(el.memo.value);
  state.links = links;
  el.links.hidden = links.length === 0;
  el.openLinks.textContent = `${links.length} 件をすべて開く`;
  const items = links.slice(0, LINKS_SHOWN).map((href) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = href;
    link.textContent = linkLabel(href);
    link.title = href;
    link.addEventListener('click', (event) => {
      event.preventDefault();
      chrome.tabs.create({ url: href });
    });
    item.append(link);
    return item;
  });
  if (links.length > LINKS_SHOWN) {
    const more = document.createElement('li');
    more.className = 'link-more';
    more.textContent = `ほか ${links.length - LINKS_SHOWN} 件`;
    items.push(more);
  }
  el.linkList.replaceChildren(...items);
}

let statusTimer;
function renderStatus(status) {
  clearTimeout(statusTimer);
  // 同期は数百ミリ秒で終わることが多いので、「同期中」はすぐには出さない。
  // 同期中の間は、前の失敗の帯もそのまま残す（1 分ごとにやり直すたびに出たり消えたりしないように）
  if (status?.state === 'syncing') {
    if (state.statusShown) statusTimer = setTimeout(() => paintStatus(status), 700);
    else paintStatus(status);
    return;
  }
  const wasOk = state.status?.state !== 'ok';
  paintStatus(status);
  renderProblem(status);
  if (status?.state === 'ok' && (wasOk || state.mode === 'chrome')) checkSyncUsage();
}

function paintStatus(status) {
  state.status = status;
  const { tone, text, title } = describeStatus(status);
  el.status.className = `status status-button ${tone}`;
  el.status.textContent = text;
  const pending = state.dirty ? 'この PC にだけある編集があり、次の同期で送ります。' : '';
  const sentence = title && !/[。）]$/.test(title) ? `${title}。` : title;
  el.status.title = `${sentence}${pending}押すと設定を開きます`;
  el.status.setAttribute('aria-label', `${text}。${pending}設定を開く`);
  state.statusShown = true;
}

// 同期に失敗している間は、上に帯を出して、理由と次にすることを見せる
function renderProblem(status) {
  const problem = describeProblem(status);
  const key = problem ? `${status.state}:${status.kind}:${status.message}` : null;
  if (!problem || state.problemDismissed === key) {
    notices.removeBanner('sync');
    return;
  }
  const action = {
    connect: { label: 'ドライブに接続し直す', primary: true, run: () => openSettings('sync-title') },
    settings: { label: '設定を開く', primary: true, run: () => openSettings('sync-title') },
    retry: { label: 'もう一度同期', primary: true, run: () => send('sync').catch(() => {}) },
  }[problem.action];
  notices.banner('sync', {
    tone: 'danger',
    text: problem.text,
    actions: [action],
    closable: true,
    onClose: () => {
      state.problemDismissed = key;
    },
  });
}

// Chrome 同期の使用量が 70%・90% を超えたら知らせる（いっぱいになると、すべてのメモの同期が止まるため）
async function checkSyncUsage() {
  if (state.mode !== 'chrome') {
    state.syncUsage = null;
    notices.removeBanner('quota');
    updateCount();
    return;
  }
  try {
    const bytes = await chrome.storage.sync.getBytesInUse(null);
    state.syncUsage = { bytes, quota: chrome.storage.sync.QUOTA_BYTES ?? 102_400 };
  } catch {
    return;
  }
  updateCount();
  const { ratio } = syncRoom();
  const level = ratio >= 0.9 ? 'danger' : ratio >= 0.7 ? 'warn' : null;
  if (!level || state.quotaDismissed === level || (state.quotaDismissed === 'danger' && level === 'warn')) {
    if (!level) notices.removeBanner('quota');
    return;
  }
  const used = `${(state.syncUsage.bytes / 1024).toFixed(1)}KB / ${Math.round(state.syncUsage.quota / 1024)}KB`;
  notices.banner('quota', {
    tone: level,
    text: `Chrome 同期の容量を ${Math.round(ratio * 100)}% 使っています。使用量は ${used} です。いっぱいになると、すべてのメモの同期が止まります。メモを短くするか、Google ドライブ同期に切り替えてください。`,
    actions: [{ label: '設定を開く', run: () => openSettings('sync-title') }],
    closable: true,
    onClose: () => {
      state.quotaDismissed = level;
    },
  });
}

// 右クリックで送ったときの失敗（バックグラウンドが覚えておいたもの）
function renderDeliveryError(error) {
  if (!error?.message) {
    notices.removeBanner('delivery');
    return;
  }
  notices.banner('delivery', {
    tone: 'danger',
    text: `${formatWhen(error.at)} に「右クリックで送る」が失敗しました。${error.message}`,
    closable: true,
    onClose: () => chrome.storage.local.remove('deliveryError'),
  });
}

// はじめて入れたときだけ出す案内（「閉じる」で消す）
function renderOnboarding(show) {
  if (!show) {
    notices.removeBanner('welcome');
    return;
  }
  const { open } = state.shortcuts;
  const lines = [
    `${APP_NAME}へようこそ。今の同期の方式は「${MODE_LABELS[state.mode]}」です。ほかの PC と同じ方式を選んでください。方式が違うと、メモが届きません。`,
    state.mode === 'chrome' ? 'Chrome の同期と、同期する項目の「拡張機能」をオンにしてください。' : '',
    `${open ? `${open} で開けます。` : ''}ページで選んだ文字は、右クリックでメモに送れます。サイドパネルで横に出しておくこともできます。`,
  ].filter(Boolean);
  const actions = [{ label: '同期の方式を選ぶ', primary: true, run: () => openSettings('sync-title') }];
  if (state.mode === 'chrome') actions.push({ label: 'Chrome の同期設定を開く', run: () => chrome.tabs.create({ url: 'chrome://settings/syncSetup' }) });
  notices.banner('welcome', { tone: 'info', text: lines, actions, closable: true, onClose: () => chrome.storage.local.remove('onboarding') });
}

// 削除のすぐ後だけ「元に戻す」を出す（あとからは設定画面のゴミ箱から戻せる）
function offerUndo(trashId, message) {
  if (!trashId) {
    showNotice(message);
    return;
  }
  showNotice(message, 'info', { action: { label: '元に戻す', run: () => undo(trashId) }, duration: UNDO_FOR });
}

// 印を付けて保存した直後だけ「元に戻す」を出す（印を付ける前の画像に、同じ位置で戻す）
function offerRevert(imageId, trashId) {
  if (!trashId) {
    showNotice('印を付けた画像にしました');
    return;
  }
  const run = async () => {
    try {
      await send('revertImage', { id: imageId, trashId });
      showNotice('印を付ける前の画像に戻しました');
    } catch (error) {
      showNotice(errorText(error), 'error');
    }
  };
  showNotice('印を付けた画像にしました。元の画像はゴミ箱にあります', 'info', { action: { label: '元に戻す', run }, duration: UNDO_FOR });
}

async function undo(trashId) {
  try {
    const { memoId } = await send('restoreTrash', { id: trashId });
    await readStorage();
    select(memoId, { force: true });
    focusEditor();
    showNotice('元に戻しました');
  } catch (error) {
    showNotice(errorText(error), 'error');
  }
}

// メモを開くショートカットキーを、はじめての案内に出しておく
async function showShortcuts() {
  const commands = await chrome.commands.getAll();
  state.shortcuts = { open: commands.find((command) => command.name === '_execute_action')?.shortcut ?? '' };
}

// 別の PC の編集で置き換わったメモがあったときのお知らせ（閉じるまで残す）
let alertTarget = 'conflict';
function renderAlert(alert) {
  if (alert?.kind !== 'conflict') {
    closeBar(el.alert, memoInput);
    return;
  }
  const titles = (alert.titles ?? []).map((title) => `「${title || '空のメモ'}」`);
  const names = titles.length > 2 ? `${titles.slice(0, 2).join('、')} ほか ${titles.length - 2} 件` : titles.join('、');
  el.alertText.textContent = `別の PC での編集と重なったため、${names}は後から編集された方の内容になりました。もう一方の内容はバックアップに残っていて、新しいメモとして取り戻せます。`;
  alertTarget = alert.backupAt ? `conflict-${alert.backupAt}` : 'conflict';
  el.alert.hidden = false;
}

function dismissAlert() {
  chrome.storage.local.remove('alert');
  closeBar(el.alert, memoInput);
}

// ---- 入力と操作 ----

function onInput() {
  // 他の端末の内容を映しているだけのときは、保存し直さない
  if (state.applyingExternal) return;
  const id = state.currentId;
  const text = el.memo.value;
  const at = Math.max(Date.now(), state.lastEditAt + 1);
  state.lastEditAt = at;
  const memo = { ...state.doc.memos[id], text, updatedAt: at };
  state.values[memoKey(id)] = memo;
  state.doc.memos[id] = memo;
  state.sent = [text, ...state.sent.slice(0, 4)];
  send('edit', { id, text, at }).catch((error) => showNotice(errorText(error, '保存できませんでした。'), 'error'));
  // 上限で切れたとき（貼り付けた長い文の後ろが入らなかったときなど）は知らせる
  if (text.length >= MAX_TEXT_LENGTH) {
    showNotice(`1 つのメモは ${MAX_TEXT_LENGTH.toLocaleString()} 文字までです。それより後ろは入りません`, 'error');
  }
  updateLinks();
  updateCount();
  sensitive.schedule();
  const button = el.tabs.querySelector(`[data-id="${id}"]`);
  if (button) decorateTab(button, id);
}

// ---- 置換 ----

// 表示中でないメモも含めて、本文を書き換えて保存する（入力したときと同じ流れ）
function setMemoText(id, text) {
  const memo = state.doc.memos[id];
  if (!memo || memo.deleted) return;
  const at = Math.max(Date.now(), state.lastEditAt + 1);
  state.lastEditAt = at;
  const next = { ...memo, text, updatedAt: at };
  state.values[memoKey(id)] = next;
  state.doc.memos[id] = next;
  if (id === state.currentId) {
    if (el.memo.value !== text) replaceEditorText(text);
    state.sent = [text, ...state.sent.slice(0, 4)];
  }
  const button = el.tabs.querySelector(`[data-id="${id}"]`);
  if (button) decorateTab(button, id);
  send('edit', { id, text, at }).catch((error) => showNotice(errorText(error, '保存できませんでした。'), 'error'));
}

// 置き換えた本文を保存し、すぐ後だけ「元に戻す」を出す。長くなりすぎるメモは置き換えない
function applyReplace(changes) {
  const fits = changes.filter((change) => change.text.length <= MAX_TEXT_LENGTH);
  const tooLong = changes.length - fits.length;
  for (const change of fits) setMemoText(change.id, change.text);
  renderTabs();
  const count = fits.reduce((sum, change) => sum + change.count, 0);
  const skipped = tooLong ? `。${MAX_TEXT_LENGTH.toLocaleString()} 文字を超えるメモ ${tooLong} 件は置換していません` : '';
  if (!fits.length) {
    showNotice(`置換すると ${MAX_TEXT_LENGTH.toLocaleString()} 文字を超えるので、置換していません`, 'error');
    return;
  }
  const where = fits.length === 1 ? `メモ ${fits[0].number} で` : `メモ ${fits.length} 件で`;
  showNotice(`${where} ${count} か所を置換しました${skipped}`, 'info', {
    action: { label: '元に戻す', run: () => undoReplace(fits) },
    duration: UNDO_FOR,
  });
}

// 置換の後にまた書き換えたメモは、書いたものを消さないように戻さない
function undoReplace(changes) {
  let kept = 0;
  for (const change of changes) {
    const memo = state.doc.memos[change.id];
    if (memo?.text === change.text) setMemoText(change.id, change.previous);
    else kept++;
  }
  renderTabs();
  search.refresh();
  showNotice(kept ? `置換を元に戻しました。そのあと書き換えたメモ ${kept} 件はそのままです` : '置換を元に戻しました');
}

// ---- 書式を付けて表示 ----

// 画像が読み込めたときなど、本文は同じで見た目だけを作り直す
function repaintLive() {
  if (state.live) live.repaint();
}

// 記号のまま表示する入力欄と、書式を付けたまま書ける入力欄を切り替える。
// カーソルの場所はそのまま移す。focus が true か、切り替える前に入力欄にいたら、切り替えた先へフォーカスを移す
function setLive(on, { focus = false } = {}) {
  if (on === state.live) {
    if (focus) focusEditor();
    return;
  }
  slashMenu.close();
  const hadFocus = state.live ? live.hasFocus() : document.activeElement === el.memo;
  const { start, end } = state.live ? live.selection() : { start: el.memo.selectionStart, end: el.memo.selectionEnd };
  state.live = on;
  el.editor.classList.toggle('live', on);
  el.live.hidden = !on;
  el.togglePreview.setAttribute('aria-pressed', String(on));
  const moveFocus = (focus || hadFocus) && !isVeiled();
  if (on) {
    if (live.getText() !== el.memo.value) live.setText(el.memo.value);
    // 書いている途中でなければ、カーソルの場所まで送らない（読んでいた場所から動かさない）
    live.select(start, end, { focus: moveFocus, scroll: moveFocus });
  } else {
    el.memo.setSelectionRange(start, end);
    if (moveFocus) {
      el.memo.focus();
      scrollToOffset(start);
    }
  }
  saveUi();
  renderTabs();
  updateCount();
}

// ---- 名前・グループ ----

// 保存の返事を待たずに画面に映す（届いた保存が同じ内容で上書きする）
function setLocalLabel(id, changes) {
  const memo = state.doc.memos[id];
  if (!memo) return;
  const next = setLabel(memo, { ...labelFields(memo), ...changes }, Date.now());
  state.doc.memos[id] = next;
  state.values[memoKey(id)] = next;
}

function endInlineEdit() {
  state.inlineEditing = false;
  if (state.pendingRender) {
    state.pendingRender = false;
    renderTabs();
  }
}

// メモをグループに入れる（group が空ならグループから外す）。新しい名前なら、そのグループができる
function moveToGroup(id, group) {
  const memo = state.doc.memos[id];
  if (!memo || (memo.group ?? '') === group) return;
  const number = state.visible.indexOf(id) + 1;
  // 絞り込み中に、表示中のメモを別のグループへ移したときは、メモについていく
  const leaves = !!state.group && group !== state.group;
  if (leaves && id === state.currentId) state.group = group || null;
  setLocalLabel(id, { group });
  saveUi();
  renderTabs();
  send('label', { id, changes: { group } }).catch((error) => showNotice(errorText(error), 'error'));
  const text = group ? `メモ ${number} を「${group}」に入れました` : `メモ ${number} をグループから外しました`;
  // 絞り込んでいる画面から出ていったメモは、どこに行ったかを見に行けるようにする
  if (leaves && id !== state.currentId && group) showNotice(text, 'info', { action: { label: `「${group}」を見る`, run: () => setGroup(group) } });
  else showNotice(text);
}

// グループの右クリック・Shift+F10 で開くメニュー。表示中のメモを入れる・外す、色を選ぶ、並べ替える、名前を変える、グループをやめる。
// ドラッグできない人も、ここからメモをグループに出し入れし、グループを並べ替えられる
function openGroupMenu(name) {
  const chip = groupChipButton(name);
  if (!chip) return;
  const id = state.currentId;
  const number = state.visible.indexOf(id) + 1;
  const inGroup = state.doc.memos[id]?.group === name;
  const index = state.groups.indexOf(name);
  const alt = isMac ? 'Option' : 'Alt';
  menu.open(
    chip,
    [
      inGroup
        ? { type: 'item', label: `メモ ${number} をグループから外す`, onSelect: () => moveToGroup(id, '') }
        : { type: 'item', label: `メモ ${number} をこのグループに入れる`, onSelect: () => moveToGroup(id, name) },
      { type: 'separator' },
      { type: 'item', label: '左へ動かす', shortcut: `${alt}+←`, disabled: index <= 0, onSelect: () => reorderGroups(stepGroup(state.groups, name, -1)) },
      { type: 'item', label: '右へ動かす', shortcut: `${alt}+→`, disabled: index >= state.groups.length - 1, onSelect: () => reorderGroups(stepGroup(state.groups, name, 1)) },
      { type: 'separator' },
      { type: 'item', label: '名前を変える', onSelect: () => renameGroupInline(name) },
      { type: 'item', label: 'グループをやめる', onSelect: () => dissolveGroup(name) },
    ],
    { label: `グループ「${name}」のメニュー`, returnTo: chip },
  );
}

// グループのチップの場所で、名前を書き換える
function renameGroupInline(name) {
  const chip = groupChipButton(name);
  if (!chip) return;
  let shown = name;
  menu.close({ focus: false });
  state.inlineEditing = true;
  editInline(chip, {
    value: name,
    maxLength: MAX_GROUP_LENGTH,
    label: `グループ「${name}」の新しい名前`,
    validate: (value) => {
      const next = cleanLabel(value, MAX_GROUP_LENGTH);
      if (!next) return '名前を入れてください';
      return next !== name && state.groups.includes(next) ? `「${next}」はもうあります。別の名前にしてください` : null;
    },
    onCommit: (value) => {
      const next = cleanLabel(value, MAX_GROUP_LENGTH);
      if (renameGroup(name, next)) shown = next;
    },
    onEnd: () => {
      endInlineEdit();
      return groupChipButton(shown);
    },
  });
}

// ほかのグループと同じ名前にはしない（2 つのグループが混ざらないように）。空のときも変えない
function renameGroup(from, to) {
  if (!to || to === from) return false;
  if (state.groups.includes(to)) {
    showNotice(`グループ「${to}」はもうあるので、名前は変えていません`);
    return false;
  }
  if (state.group === from) state.group = to;
  for (const id of visibleIds(state.doc)) {
    if (state.doc.memos[id].group === from) setLocalLabel(id, { group: to });
  }
  saveUi();
  // 並べ替えた場所は、新しい名前に引き継ぐ
  if (state.groupOrder.includes(from)) saveGroupOrder(renameGroupOrder(state.groupOrder, from, to), { render: false });
  renderTabs();
  send('renameGroup', { from, to })
    .then(() => showNotice(`グループの名前を「${to}」にしました`))
    .catch((error) => showNotice(errorText(error), 'error'));
  return true;
}

// グループをやめる。メモはそのまま「すべて」に残る。すぐ後だけ「元に戻す」を出す
async function dissolveGroup(name) {
  const ids = visibleIds(state.doc).filter((id) => state.doc.memos[id].group === name);
  if (!ids.length) return;
  if (state.group === name) state.group = null;
  for (const id of ids) setLocalLabel(id, { group: '' });
  saveUi();
  renderTabs();
  try {
    await send('renameGroup', { from: name, to: '' });
  } catch (error) {
    showNotice(errorText(error), 'error');
    return;
  }
  showNotice(`グループ「${name}」をやめました。メモ ${ids.length} 件はそのまま残っています`, 'info', {
    action: { label: '元に戻す', run: () => restoreGroup(name, ids) },
    duration: UNDO_FOR,
  });
}

function restoreGroup(name, ids) {
  const alive = ids.filter((id) => state.visible.includes(id));
  for (const id of alive) setLocalLabel(id, { group: name });
  renderTabs();
  for (const id of alive) send('label', { id, changes: { group: name } }).catch((error) => showNotice(errorText(error), 'error'));
  showNotice(`グループ「${name}」に戻しました`);
}

// ---- 隠す ----

function isVeiled(id = state.currentId) {
  return !!state.doc.memos[id]?.hidden && state.revealedId !== id;
}

function renderVeil() {
  const veiled = isVeiled();
  const hidden = !!state.doc.memos[state.currentId]?.hidden;
  el.editor.classList.toggle('veiled', veiled);
  el.veil.hidden = !veiled;
  el.toggleVeil.setAttribute('aria-pressed', String(veiled));
  const label = veiled ? '表示する' : hidden ? 'もう一度隠す' : 'このメモを隠す';
  el.toggleVeil.title = label;
  el.toggleVeil.setAttribute('aria-label', label);
  for (const control of [el.insertTime, el.insertUrl, el.togglePreview]) control.disabled = veiled;
  sensitive.refresh();
}

function reveal() {
  state.revealedId = state.currentId;
  renderVeil();
  updateCount();
  focusEditor();
}

function veil() {
  state.revealedId = null;
  renderVeil();
  el.veilShow.focus();
}

// 「隠す」の印を付けて、すぐに隠す（ほかの PC でも隠れる）
function hideMemo(id) {
  setLocalLabel(id, { hidden: true });
  renderTabs();
  veil();
  showNotice('このメモを隠しました。次に開いたときも隠れています');
  send('label', { id, changes: { hidden: true } }).catch((error) => showNotice(errorText(error), 'error'));
}

// カーソルの位置に文字を入れる（選択中の文字は消さず、その前に入れる）
function insertText(text) {
  if (state.live) {
    live.insert(text);
    return;
  }
  el.memo.focus();
  const start = el.memo.selectionStart;
  el.memo.setSelectionRange(start, start);
  // execCommand は「元に戻す」が効く。使えないときだけ直接書き換える
  if (!document.execCommand('insertText', false, text)) {
    el.memo.setRangeText(text, start, start, 'end');
    onInput();
  }
}

// 押している間に同じボタンをもう一度押せないようにする（二度押しで 2 回動かないため）
async function whileBusy(button, fn) {
  if (button.dataset.busy) return;
  button.dataset.busy = '1';
  button.disabled = true;
  try {
    await fn();
  } finally {
    delete button.dataset.busy;
    button.disabled = false;
    // 隠しているときやメモの数の上限など、もともと押せないボタンは押せないままにする
    renderTabs();
  }
}

async function insertCurrentUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      throw new Error(view === 'panel' ? 'URL を入れるには、タブを読み取る許可が必要です。' : 'このページの URL は読み取れませんでした。');
    }
    const title = tab.title?.trim();
    insertText(title && title !== tab.url ? `${title}\n${tab.url}\n` : `${tab.url}\n`);
  } catch (error) {
    showNotice(errorText(error), 'error');
  }
}

el.memo.addEventListener('input', onInput);
el.memo.addEventListener('input', (event) => slashMenu.edited(event.inputType?.startsWith('insert') ? event.data : null));
el.memo.addEventListener('blur', () => slashMenu.close());

// 切り取りや、選んだ行の上に書いたときなど、キー操作のほかで行を消したときも、下に続く番号を振り直す（書式付きの入力欄と同じ）。
// 書き換える前の本文と選んでいた範囲は beforeinput で覚える。振り直しは消したのとは別に「元に戻す」に入る
let beforeEdit = null;
el.memo.addEventListener('beforeinput', (event) => {
  // 元に戻す・やり直す、日本語の変換中、ドラッグで動かしている途中は振り直さない
  const skip = event.isComposing || event.inputType.startsWith('history') || event.inputType === 'deleteByDrag';
  beforeEdit = skip ? null : { value: el.memo.value, start: el.memo.selectionStart, end: el.memo.selectionEnd, type: event.inputType };
});
el.memo.addEventListener('input', () => {
  const before = beforeEdit;
  beforeEdit = null;
  if (!before || state.applyingExternal || el.memo.readOnly) return;
  // 消した範囲は、選んでいた範囲か、カーソルから消した向きで決める。同じ文字が並ぶ所でも、消した場所を取り違えないため
  const removed = before.value.length - el.memo.value.length;
  let range = null;
  if (before.start !== before.end) range = { from: before.start, to: before.end };
  else if (removed > 0 && before.type.endsWith('Backward')) range = { from: before.start - removed, to: before.start };
  else if (removed > 0 && before.type.endsWith('Forward')) range = { from: before.start, to: before.start + removed };
  const { selectionStart, selectionEnd } = el.memo;
  const result = renumberEdit(before.value, el.memo.value, selectionStart, selectionEnd, range);
  if (result) editTextarea(result);
});

// ⌘B・⌘I・⌘⇧X・⌘⇧C で書式を付け外しし、Tab と Shift+Tab で字下げを変え、Enter でリストを続け、Backspace で記号を消す（書式付きの入力欄と同じ）。
// キーボードだけで使う人のために、Esc を押してから 2 秒以内の Tab は、ふだんどおり次の部品へ移る
const ESCAPE_TAB_FOR = 2000;
let escapedAt = 0;
el.memo.addEventListener('keydown', (event) => {
  if (event.isComposing || el.memo.readOnly) return;
  // 「/」のメニュー。開いている間は ↑↓・Enter・Tab・Esc をメニューに渡し、⌘/ で開く
  const plain = !event.altKey && !event.ctrlKey && !event.metaKey;
  const menuKey = { ArrowDown: 'down', ArrowUp: 'up', Enter: 'enter', Tab: 'enter', Escape: 'escape' }[event.key];
  if ((menuKey && plain && !event.shiftKey && slashMenu.key(menuKey)) || (event.key === '/' && (isMac ? event.metaKey : event.ctrlKey) && slashMenu.openHere())) {
    event.preventDefault();
    return;
  }
  if (event.key === 'Escape') {
    escapedAt = Date.now();
    return;
  }
  const { selectionStart: start, selectionEnd: end, selectionDirection } = el.memo;
  const [anchor, head] = selectionDirection === 'backward' ? [end, start] : [start, end];
  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = event.key.toLowerCase();
  let result;
  if (mod && !event.altKey) {
    const kind = event.shiftKey ? { x: 'strike', c: 'code' }[key] : { b: 'bold', i: 'italic' }[key];
    if (!kind) return;
    result = toggleInline(el.memo.value, anchor, head, kind);
  } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
    if (Date.now() - escapedAt < ESCAPE_TAB_FOR) return;
    result = indentLines(el.memo.value, anchor, head, { outdent: event.shiftKey });
  } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && start === end) {
    // リストでも引用でもない行では、ふつうの改行に任せる
    result = continueList(el.memo.value, start);
    if (!result) return;
  } else if ((event.key === 'Backspace' || event.key === 'Delete') && !event.altKey && !event.ctrlKey && !event.metaKey) {
    // 記号の直後の Backspace は記号を消す。行を消して番号がずれるときは、振り直しも一緒にする。ほかはふつうに消す
    const { value } = el.memo;
    if (event.key === 'Backspace' && start === end) result = removeMarker(value, start);
    const [from, to] = start !== end ? [start, end] : event.key === 'Backspace' ? [start - 1, start] : [start, start + 1];
    if (!result && from >= 0 && to <= value.length) result = deleteRange(value, from, to);
    if (!result) return;
  } else {
    return;
  }
  event.preventDefault();
  if (result) editTextarea(result);
});

// lib/edit-keys.js の書き換えを、入力欄に当てる。execCommand で書き換えて「元に戻す」を効かせる
function editTextarea({ changes, selection }) {
  const from = changes[0].from;
  const to = changes.at(-1).to;
  const insert = applyChanges(el.memo.value.slice(from, to), changes.map((change) => ({ ...change, from: change.from - from, to: change.to - from })));
  el.memo.setSelectionRange(from, to);
  if (!document.execCommand('insertText', false, insert)) {
    el.memo.setRangeText(insert, from, to, 'end');
    onInput();
  }
  const { anchor, head } = selection;
  el.memo.setSelectionRange(Math.min(anchor, head), Math.max(anchor, head), anchor > head ? 'backward' : 'forward');
}
// 選んだ文字数を出すため
document.addEventListener('selectionchange', () => {
  if (document.activeElement !== el.memo) return;
  updateCount();
  slashMenu.sync();
});
for (const type of ['select', 'keyup', 'mouseup', 'blur']) el.memo.addEventListener(type, updateCount);

// ポップアップでは、入力欄の右下をドラッグして変えた高さを覚えておく（画像を貼っても変わらない）。
// ドラッグで変えると入力欄に直接高さが書かれるので、それを設定に移す。書式を付けて表示している間の入力欄も同じ
if (view === 'popup') {
  let heightTimer;
  const observer = new ResizeObserver((entries) => {
    const box = entries.map((entry) => entry.target).find((target) => target.style.height);
    if (!box) return;
    clearTimeout(heightTimer);
    heightTimer = setTimeout(async () => {
      const height = Math.min(480, Math.max(120, Math.round(box.offsetHeight)));
      document.documentElement.style.setProperty('--memo-height', `${height}px`);
      box.style.removeProperty('height');
      const { prefs } = await chrome.storage.local.get('prefs');
      await chrome.storage.local.set({ prefs: { ...prefs, memoHeight: height } });
    }, 400);
  });
  observer.observe(el.memo);
  observer.observe(el.live);
}

// 置換は Windows などでは Ctrl+H。Mac の ⌘H はアプリを隠し、Ctrl+H は 1 文字消すので、⌘⇧H にする
const isMac = /Mac/.test(navigator.platform);
el.openSearch.title = `すべてのメモから探す ${isMac ? '⌘F' : 'Ctrl+F'}`;
$('replace-toggle').title = `置換後の文字の欄を出す ${isMac ? '⌘⇧H' : 'Ctrl+H'}`;
el.togglePreview.title = `書式を付けて表示 ${isMac ? '⌘E' : 'Ctrl+E'}`;
el.togglePreview.addEventListener('click', () => setLive(!state.live));
document.addEventListener('keydown', (event) => {
  if (event.altKey || event.isComposing) return;
  const key = event.key.toLowerCase();
  // 操作とメモを名前で呼ぶ欄（画像を大きく出している間は開かない）
  if (key === 'k' && !event.shiftKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
    event.preventDefault();
    if (!el.viewer.open) palette.toggle();
    return;
  }
  // 書式を付けて表示と、記号のまま表示を切り替える。探している間と、隠しているメモでは切り替えない
  if (key === 'e' && !event.shiftKey && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
    event.preventDefault();
    if (!search.isOpen() && !isVeiled()) setLive(!state.live, { focus: true });
    return;
  }
  const findKey = key === 'f' && (event.metaKey || event.ctrlKey) && !event.shiftKey;
  const replaceKey = key === 'h' && (isMac ? event.metaKey && event.shiftKey : event.ctrlKey && !event.shiftKey && !event.metaKey);
  if (!findKey && !replaceKey) return;
  event.preventDefault();
  search.open({ replace: replaceKey });
});

// Esc で、出しているもの（確認・欄・帯）を手前から 1 つずつ閉じる
document.addEventListener('keydown', (event) => {
  // メニューを出しているときは、メニューが自分で閉じる
  if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || el.viewer.open || menu.isOpen()) return;
  const closers = [
    () => closeBar(el.confirmTabs, el.insertUrl),
    () => closeBar(el.confirmLinks, el.openLinks),
    () => memoCopy.hide(),
    () => sensitive.dismiss(),
    () => {
      if (!search.isOpen()) return false;
      search.close();
      return true;
    },
    () => {
      if (el.alert.hidden) return false;
      dismissAlert();
      return true;
    },
  ];
  if (closers.some((close) => close())) event.preventDefault();
});

el.alertOpen.addEventListener('click', () => {
  openSettings(alertTarget);
  dismissAlert();
});
el.alertClose.addEventListener('click', dismissAlert);
// 画像の貼り付けは、入力欄の外（タブのボタンなど）にいるときも受け付ける
document.addEventListener('paste', (event) => strip.onPaste(event));

el.toggleVeil.addEventListener('click', () => {
  const id = state.currentId;
  if (isVeiled()) return reveal();
  if (state.doc.memos[id]?.hidden) return veil();
  hideMemo(id);
});

el.veilShow.addEventListener('click', reveal);
el.veilOff.addEventListener('click', () => unhideMemo(state.currentId));

function unhideMemo(id) {
  setLocalLabel(id, { hidden: false });
  renderTabs();
  updateCount();
  focusEditor();
  send('label', { id, changes: { hidden: false } }).catch((error) => showNotice(errorText(error), 'error'));
}
// サイドパネルを閉じたり、ウィンドウを隠したりしたら、また隠す
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.revealedId) {
    state.revealedId = null;
    renderVeil();
  }
});

// サイドパネルを開いたまま、アイコンかキーでポップアップを開いたとき（同じメモが 2 つ並ばないように閉じる）。
// 書いた文字は打つたびに保存しているので、ここで閉じても失われない
if (view === 'panel') {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'closePanel' && msg.windowId === state.windowId) window.close();
  });
}

strip.watchDrop(el.editor);
el.memo.addEventListener('compositionstart', () => {
  state.composing = true;
});
el.memo.addEventListener('compositionend', () => {
  state.composing = false;
  if (state.pendingExternal) {
    state.pendingExternal = false;
    applyExternal();
  }
});

// 今の日時を入れる（「日時を入れる」のボタンと、「/」のメニューの「日時」）
function insertNow() {
  insertText(`${formatTimestamp(new Date(), state.prefs.timeFormat)}\n`);
}
el.insertTime.addEventListener('click', insertNow);

// サイドパネルではページを開き直すたびに activeTab の許可が切れるので、タブを読む許可を一度だけもらう。
// Chrome は「閲覧履歴の読み取り」と強く警告するので、求める前に何に使うかを説明する
// 表示中のページの URL を入れる（「URL を入れる」のボタンと、「/」のメニューの「ページの URL」）
function requestUrl() {
  if (view === 'panel' && !state.canReadTabs) {
    el.confirmTabs.hidden = false;
    el.confirmTabsYes.focus();
    return;
  }
  insertCurrentUrl();
}
el.insertUrl.addEventListener('click', requestUrl);
el.confirmTabsNo.addEventListener('click', () => closeBar(el.confirmTabs, el.insertUrl));
el.confirmTabsYes.addEventListener('click', async () => {
  closeBar(el.confirmTabs, el.insertUrl);
  state.canReadTabs = await chrome.permissions.request({ permissions: ['tabs'] });
  if (!state.canReadTabs) {
    showNotice('許可されなかったため、URL を入れられません', 'error');
    return;
  }
  insertCurrentUrl();
});

el.openLinks.addEventListener('click', () => {
  if (state.links.length > LINKS_CONFIRM) {
    el.confirmLinksText.textContent = `リンク ${state.links.length} 個を、新しいタブでまとめて開きます。`;
    el.confirmLinks.hidden = false;
    el.confirmLinksNo.focus();
    return;
  }
  for (const url of state.links) chrome.tabs.create({ url, active: false });
});
el.confirmLinksNo.addEventListener('click', () => closeBar(el.confirmLinks, el.openLinks));
el.confirmLinksYes.addEventListener('click', () => {
  closeBar(el.confirmLinks, el.openLinks);
  for (const url of state.links) chrome.tabs.create({ url, active: false });
});

el.add.addEventListener('click', () =>
  whileBusy(el.add, async () => {
    try {
      // グループで絞り込んでいるときは、そのグループに作る
      const id = await send('add', { group: state.group ?? undefined });
      await readStorage();
      select(id);
      focusEditor();
    } catch (error) {
      showNotice(errorText(error), 'error');
    }
  }),
);

el.remove.addEventListener('click', removeCurrent);

// 「－」：表示中のメモをすぐに削除する。確かめずに、お知らせで「元に戻す」を出す
// （設定画面のゴミ箱からも 30 日間戻せる。空のメモはゴミ箱に入れない）
async function removeCurrent() {
  if (state.visible.length <= MIN_MEMOS) return;
  const id = state.currentId;
  const number = state.visible.indexOf(id) + 1;
  state.removingId = id;
  try {
    const { trashId } = await send('remove', { id });
    offerUndo(trashId, trashId ? `メモ ${number} を削除しました。設定画面の「ゴミ箱」から 30 日間戻せます` : `空のメモ ${number} を削除しました`);
  } catch (error) {
    showNotice(errorText(error), 'error');
  } finally {
    focusEditor();
  }
}

// 「サイドパネルで開く」と「ポップアップに戻す」。どちらも、開いた先が元の画面を閉じる形にする
el.switchView.addEventListener('click', () => {
  // ボタンを押した直後でないと開けないので、待たずに呼ぶ
  if (view === 'popup') {
    chrome.sidePanel
      .open({ windowId: state.windowId })
      .then(() => window.close())
      .catch((error) => showNotice(errorText(error, 'サイドパネルを開けませんでした。'), 'error'));
    return;
  }
  // アイコンでサイドパネルを開く設定のときは、ポップアップを外してあるので付け直す。
  // 開いたポップアップが、このサイドパネルを閉じ、ポップアップを設定どおりに外し直す
  const detached = state.prefs.openIn === 'panel';
  if (detached) chrome.action.setPopup({ popup: 'ui/popup.html' });
  let opening;
  try {
    opening = chrome.action.openPopup({ windowId: state.windowId });
  } catch (error) {
    opening = Promise.reject(error);
  }
  opening.catch((error) => {
    console.warn(error);
    if (detached) chrome.action.setPopup({ popup: '' });
    showNotice(
      detached
        ? 'ポップアップを開けませんでした。設定画面の「アイコンを押したとき」をポップアップにすると、アイコンから開けます。'
        : 'ポップアップを開けませんでした。ツールバーのアイコンを押すと開けます。',
      'error',
    );
  });
});

for (const button of [el.status, el.openOptions]) {
  button.addEventListener('click', () => chrome.runtime.openOptionsPage());
}

init().catch((error) => {
  notices.banner('load', {
    tone: 'danger',
    text: errorText(error, '読み込めませんでした。'),
    actions: [{ label: 'もう一度読む', primary: true, run: () => location.reload() }],
  });
});
