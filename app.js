'use strict';

/* =========================================================
   データの形
   songs ストア（曲。メモもここに入る）
     { id, name, createdAt, done, fullVideoId,
       parts: [{ id, name, start, end, done,
                 notes: [{ id, text, createdAt, mediaId, time }] }] }
   media ストア（動画。大きいので曲とは別に保存する）
     { id, songId, partId, kind: 'full'|'choreo'|'practice', date: 'YYYY-MM-DD', name, blob, createdAt }
   ========================================================= */
const DB_NAME = 'dance-notes-db';
const DB_VERSION = 2;
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5];
const PART_COLORS = ['#7b4dff', '#ff5c8a', '#21a99a', '#f39c12', '#3d8bfd', '#a05cd6', '#e5654b'];

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));

/* ---------- IndexedDB ---------- */
let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = req.result;
        if (!db.objectStoreNames.contains('songs')) db.createObjectStore('songs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('media')) {
          db.createObjectStore('media', { keyPath: 'id' }).createIndex('songId', 'songId');
        }
        if (e.oldVersion === 1 && db.objectStoreNames.contains('videos')) migrateFromV1(db, req.transaction);
      };
      req.onblocked = () => alert('このアプリを別のタブで開いている場合は、そのタブを閉じてから再読み込みしてください。');
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

// 前のバージョン（動画1本＝1件）のデータを「曲＋パート『全体』＋振り動画」に移す
function migrateFromV1(db, tx) {
  tx.objectStore('videos').getAll().onsuccess = (ev) => {
    for (const v of ev.target.result) {
      const songId = newId();
      const partId = newId();
      const mediaId = newId();
      tx.objectStore('media').put({
        id: mediaId, songId, partId, kind: 'choreo',
        date: toDateStr(v.createdAt), name: v.name, blob: v.blob, createdAt: v.createdAt,
      });
      tx.objectStore('songs').put({
        id: songId, name: v.name, createdAt: v.createdAt, done: false, fullVideoId: null,
        parts: [{
          id: partId, name: '全体', start: 0, end: null, done: false,
          notes: (v.notes || []).map((n) => ({
            id: n.id, text: n.text, createdAt: n.createdAt,
            mediaId: n.time == null ? null : mediaId, time: n.time,
          })),
        }],
      });
    }
    db.deleteObjectStore('videos');
  };
}

async function withStore(name, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const req = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const store = {
  allSongs: () => withStore('songs', 'readonly', (s) => s.getAll()),
  putSong: (song) => withStore('songs', 'readwrite', (s) => s.put(song)),
  deleteSong: (id) => withStore('songs', 'readwrite', (s) => s.delete(id)),
  mediaOfSong: (songId) => withStore('media', 'readonly', (s) => s.index('songId').getAll(songId)),
  putMedia: (m) => withStore('media', 'readwrite', (s) => s.put(m)),
  deleteMedia: (id) => withStore('media', 'readwrite', (s) => s.delete(id)),
  deleteMediaOfSong: (songId) => withStore('media', 'readwrite', (s) => {
    const req = s.index('songId').openKeyCursor(IDBKeyRange.only(songId));
    req.onsuccess = () => {
      const c = req.result;
      if (c) { s.delete(c.primaryKey); c.continue(); }
    };
  }),
};

/* =========================================================
   小さな道具
   ========================================================= */
// 要素を作る: h('button', { class: 'btn', text: '押す', onclick: fn }, 子要素...)
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

function toDateStr(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const today = () => toDateStr(Date.now());
const formatDateStr = (s) => (s ? s.replace(/-/g, '/') : '');

function formatDateTime(ts) {
  return new Date(ts).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// 再生位置の表示（1:23）
function formatTime(sec) {
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// パートの秒数の表示（小数があれば残す：1:23.5）
function formatPartTime(sec) {
  if (Number.isInteger(sec)) return formatTime(sec);
  const m = Math.floor(sec / 60);
  const s = (sec - m * 60).toFixed(1);
  return `${m}:${s.padStart(4, '0')}`;
}

function formatRange(p) {
  if (p.end == null) return `${formatPartTime(p.start)}〜`;
  const len = Math.round((p.end - p.start) * 10) / 10;
  return `${formatPartTime(p.start)}〜${formatPartTime(p.end)}（${len}秒）`;
}

// 「1:23」「83」「83.5」を秒に。空なら null、読めなければ NaN
function parseTime(str) {
  const t = String(str).trim().replace('：', ':');
  if (!t) return null;
  const m = t.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  return NaN;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

const isVideo = (f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f.name);

function videoFiles(fileList) {
  const files = [...fileList].filter(isVideo);
  if (files.length === 0) alert('動画ファイルを選んでください。');
  return files;
}

// ファイル選択ボタン
function uploadButton(label, multiple, onFiles, cls = '') {
  const input = h('input', {
    type: 'file', accept: 'video/*', multiple, hidden: true,
    onchange: (e) => {
      const files = videoFiles(e.target.files);
      e.target.value = '';
      if (files.length) onFiles(files);
    },
  });
  return h('label', { class: `btn ${cls}` }, label, input);
}

// 動画をドラッグで落とせる場所にする
function makeDropZone(el, onFiles) {
  let depth = 0;
  const hasFiles = (e) => [...e.dataTransfer.types].includes('Files');
  el.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) el.classList.remove('drag-over');
  });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    el.classList.remove('drag-over');
    const files = videoFiles(e.dataTransfer.files);
    if (files.length) onFiles(files);
  });
}

function download(filename, text) {
  const blob = new Blob(['\ufeff' + text], { type: 'text/plain;charset=utf-8' });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* =========================================================
   動画プレーヤー（速度・左右反転・ABループつき）
   ========================================================= */
function createPlayer() {
  const video = h('video', { controls: true, playsinline: true, preload: 'metadata' });
  const speed = h('select', { 'aria-label': '再生速度' },
    SPEEDS.map((v) => h('option', { value: String(v), text: `${v}×` })));
  speed.value = '1';
  const mirrorBtn = h('button', { class: 'btn', type: 'button', text: '↔ 左右反転', 'aria-pressed': 'false' });
  const btnA = h('button', { class: 'btn', type: 'button', text: 'A点' });
  const btnB = h('button', { class: 'btn', type: 'button', text: 'B点' });
  const btnClear = h('button', { class: 'btn', type: 'button', text: 'ループ解除' });
  const label = h('span', { class: 'loop-label' });

  let url = null;
  let current = null;
  let loopA = null;
  let loopB = null;

  const applySpeed = () => { video.playbackRate = video.defaultPlaybackRate = Number(speed.value); };
  const renderLabel = () => {
    const parts = [];
    if (loopA != null) parts.push(`A ${formatTime(loopA)}`);
    if (loopB != null) parts.push(`B ${formatTime(loopB)}`);
    label.textContent = parts.join(' → ') + (loopA != null && loopB != null ? '（ループ中）' : '');
  };
  const play = () => video.play().catch(() => {});

  speed.addEventListener('change', applySpeed);
  mirrorBtn.addEventListener('click', () => {
    const on = video.classList.toggle('mirrored');
    mirrorBtn.setAttribute('aria-pressed', String(on));
  });
  btnA.addEventListener('click', () => {
    loopA = video.currentTime;
    if (loopB != null && loopB <= loopA) loopB = null;
    renderLabel();
  });
  btnB.addEventListener('click', () => {
    const t = video.currentTime;
    if (loopA == null || t <= loopA) {
      alert('先に A点 を設定し、それより後ろの位置で B点 を押してください。');
      return;
    }
    loopB = t;
    video.currentTime = loopA;
    play();
    renderLabel();
  });
  btnClear.addEventListener('click', () => { loopA = loopB = null; renderLabel(); });
  video.addEventListener('timeupdate', () => {
    if (loopA != null && loopB != null && video.currentTime >= loopB) video.currentTime = loopA;
  });
  video.addEventListener('ended', () => {
    if (loopA != null && loopB != null) { video.currentTime = loopA; play(); }
  });

  const el = h('div', { class: 'player' },
    h('div', { class: 'video-wrap' }, video),
    h('div', { class: 'controls' },
      h('label', {}, '速度 ', speed),
      mirrorBtn,
      h('span', { class: 'loop-group' }, btnA, btnB, btnClear, label)));

  const api = {
    el,
    video,
    currentId: () => (current ? current.id : null),
    load(m) {
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(m.blob);
      current = m;
      video.src = url;
      applySpeed();
      loopA = loopB = null;
      renderLabel();
    },
    unload() {
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (url) URL.revokeObjectURL(url);
      url = null;
      current = null;
      loopA = loopB = null;
      renderLabel();
    },
    seek(t) {
      const go = () => { video.currentTime = t; play(); };
      if (video.readyState >= 1) go();
      else video.addEventListener('loadedmetadata', go, { once: true });
    },
    setLoop(a, b) { loopA = a; loopB = b; renderLabel(); },
  };
  return api;
}

/* =========================================================
   状態
   ========================================================= */
let songs = [];
let songId = null;
let media = [];          // 選んでいる曲の動画だけ
let openPartId = null;
let fullPlayer = null;   // 通し動画のプレーヤー
let partPlayer = null;   // 開いているパートのプレーヤー
const ui = {};           // 画面の中で何度も触る要素

const $ = (id) => document.getElementById(id);
const el = {
  songForm: $('songForm'),
  songName: $('songName'),
  search: $('search'),
  songList: $('songList'),
  listEmpty: $('listEmpty'),
  storageInfo: $('storageInfo'),
  main: $('main'),
};

const currentSong = () => songs.find((s) => s.id === songId) || null;
const colorOf = (i) => PART_COLORS[i % PART_COLORS.length];
const sortParts = (s) => s.parts.sort((a, b) => a.start - b.start);

function mediaOf(partId, kind) {
  const list = media.filter((m) => m.partId === partId && m.kind === kind);
  if (kind === 'practice') return list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  return list.sort((a, b) => a.createdAt - b.createdAt);
}

function mediaTitle(m) {
  if (m.kind === 'choreo') return `振り動画：${m.name}`;
  if (m.kind === 'practice') return `練習動画（${formatDateStr(m.date)}）：${m.name}`;
  return `通し動画：${m.name}`;
}

async function saveSong(s = currentSong()) {
  if (!s) return;
  try {
    await store.putSong(s);
  } catch (err) {
    console.error(err);
    alert('保存に失敗しました。');
  }
}

async function addMediaItem(file, { partId, kind, date }) {
  const item = {
    id: newId(), songId, partId, kind, date,
    name: file.name.replace(/\.[^.]+$/, ''),
    blob: file,
    createdAt: Date.now(),
  };
  try {
    await store.putMedia(item);
    media.push(item);
    return item;
  } catch (err) {
    console.error(err);
    alert(`「${file.name}」を保存できませんでした。ブラウザの保存容量が足りない可能性があります。`);
    return null;
  }
}

async function removeMediaItem(id) {
  await store.deleteMedia(id);
  media = media.filter((m) => m.id !== id);
}

function destroyPlayers() {
  if (fullPlayer) fullPlayer.unload();
  if (partPlayer) partPlayer.unload();
  fullPlayer = partPlayer = null;
}

/* =========================================================
   サイドバー
   ========================================================= */
function songMatches(s, q) {
  return s.name.toLowerCase().includes(q) ||
    s.parts.some((p) => p.name.toLowerCase().includes(q) ||
      p.notes.some((n) => n.text.toLowerCase().includes(q)));
}

function renderSidebar() {
  const q = el.search.value.trim().toLowerCase();
  const list = songs.filter((s) => !q || songMatches(s, q));
  el.songList.replaceChildren(...list.map((s) => {
    const doneParts = s.parts.filter((p) => p.done).length;
    return h('li', {
      class: 'song-item' + (s.id === songId ? ' active' : ''),
      tabIndex: 0,
      onclick: () => selectSong(s.id),
      onkeydown: (e) => { if (e.key === 'Enter') selectSong(s.id); },
    },
      h('div', { class: 'song-item-top' },
        h('span', { class: 'name', text: s.name }),
        s.done ? h('span', { class: 'badge-done', text: '✓ 振り入れ完了' }) : null),
      h('div', { class: 'meta', text: s.parts.length ? `パート ${s.parts.length} ・ 振り入れ済み ${doneParts}/${s.parts.length}` : 'パート未登録' }));
  }));
  el.listEmpty.hidden = songs.length > 0;
}

async function renderStorage() {
  if (!navigator.storage || !navigator.storage.estimate) return;
  const { usage, quota } = await navigator.storage.estimate();
  el.storageInfo.textContent = `使用量 ${formatBytes(usage)} / 上限 約${formatBytes(quota)}`;
}

async function addSong(name) {
  const song = { id: newId(), name, createdAt: Date.now(), done: false, fullVideoId: null, parts: [] };
  try {
    await store.putSong(song);
  } catch (err) {
    console.error(err);
    alert('曲を保存できませんでした。');
    return;
  }
  songs.unshift(song);
  await selectSong(song.id);
}

async function selectSong(id) {
  destroyPlayers();
  songId = id;
  openPartId = null;
  media = id ? await store.mediaOfSong(id) : [];
  // スマホでは「曲一覧」と「曲の画面」を切り替えて表示する
  document.body.classList.toggle('song-open', Boolean(id));
  renderSidebar();
  renderMain();
  window.scrollTo(0, 0);
}

/* =========================================================
   メイン画面（曲）
   ========================================================= */
function renderMain() {
  destroyPlayers();
  const s = currentSong();
  if (!s) {
    el.main.replaceChildren(h('section', { class: 'empty-state' },
      h('p', { class: 'empty-icon', text: '💃' }),
      h('p', { text: '左で曲を追加するか、リストから曲を選んでください。' })));
    return;
  }

  ui.header = buildSongHeader(s);
  ui.fullCard = buildFullCard(s);
  const partsCard = buildPartsCard(s);
  el.main.replaceChildren(h('div', { class: 'song-view' }, ui.header, ui.fullCard, partsCard));

  updateProgress();
  renderTimeline();
  renderParts();
}

function buildSongHeader(s) {
  const nameInput = h('input', {
    type: 'text', class: 'title-input', value: s.name, 'aria-label': '曲名',
    onchange: async (e) => {
      const v = e.target.value.trim();
      if (!v) { e.target.value = s.name; return; }
      s.name = v;
      await saveSong(s);
      renderSidebar();
    },
  });
  const doneBox = h('input', {
    type: 'checkbox', checked: s.done,
    onchange: async (e) => {
      s.done = e.target.checked;
      header.classList.toggle('is-done', s.done);
      await saveSong(s);
      renderSidebar();
    },
  });
  ui.progressText = h('span');
  ui.progressFill = h('span');

  const header = h('section', { class: 'card song-header' + (s.done ? ' is-done' : '') },
    h('button', { class: 'btn back-btn', type: 'button', text: '← 曲一覧', onclick: () => selectSong(null) }),
    h('div', { class: 'title-row' },
      nameInput,
      h('button', { class: 'btn', type: 'button', text: '📄 メモを書き出す', onclick: () => exportSong(s) }),
      h('button', { class: 'btn btn-danger', type: 'button', text: '曲を削除', onclick: deleteSong })),
    h('div', { class: 'status-row' },
      h('label', { class: 'done-toggle' }, doneBox, h('span', { text: 'この曲の振り入れ完了' })),
      h('span', { class: 'progress' }, ui.progressText, h('span', { class: 'progress-bar' }, ui.progressFill))));
  return header;
}

function updateProgress() {
  const s = currentSong();
  if (!s || !ui.progressText) return;
  const n = s.parts.length;
  const d = s.parts.filter((p) => p.done).length;
  ui.progressText.textContent = n ? `パートの振り入れ ${d}/${n}` : 'パートはまだありません';
  ui.progressFill.style.width = n ? `${(d / n) * 100}%` : '0%';
}

async function deleteSong() {
  const s = currentSong();
  if (!s) return;
  if (!confirm(`「${s.name}」と、その動画・メモをすべて削除します。よろしいですか？`)) return;
  destroyPlayers();
  await store.deleteMediaOfSong(s.id);
  await store.deleteSong(s.id);
  songs = songs.filter((x) => x.id !== s.id);
  await selectSong(null);
  renderStorage();
}

/* ---------- 通し動画 ---------- */
function buildFullCard(s) {
  const full = media.find((m) => m.id === s.fullVideoId);
  const card = h('section', { class: 'card' });

  if (full) {
    fullPlayer = createPlayer();
    fullPlayer.load(full);
    fullPlayer.video.addEventListener('loadedmetadata', renderTimeline);
    card.append(
      h('div', { class: 'card-head' },
        h('h2', { text: '通し動画' }),
        h('span', { class: 'muted small', text: full.name }),
        h('span', { class: 'spacer' }),
        uploadButton('差し替え', false, (files) => setFullVideo(files[0])),
        h('button', { class: 'btn btn-danger', type: 'button', text: '外す', onclick: removeFullVideo })),
      fullPlayer.el);
  } else {
    card.append(
      h('div', { class: 'card-head' }, h('h2', { text: '通し動画' }), h('span', { class: 'muted small', text: '（任意）' })),
      h('p', { class: 'muted small', style: 'margin:0', text: '曲全体の動画を入れると、下のパートのブロックを押したときに、その範囲だけをくり返し再生できます。' }),
      h('div', {}, uploadButton('＋ 通し動画を追加', false, (files) => setFullVideo(files[0]), 'btn-primary')));
  }
  makeDropZone(card, (files) => setFullVideo(files[0]));
  return card;
}

function rebuildFullCard() {
  if (fullPlayer) fullPlayer.unload();
  fullPlayer = null;
  const card = buildFullCard(currentSong());
  ui.fullCard.replaceWith(card);
  ui.fullCard = card;
  renderTimeline();
}

async function setFullVideo(file) {
  const s = currentSong();
  const oldId = s.fullVideoId;
  const m = await addMediaItem(file, { partId: null, kind: 'full', date: today() });
  if (!m) return;
  s.fullVideoId = m.id;
  await saveSong(s);
  if (oldId) await removeMediaItem(oldId);
  rebuildFullCard();
  renderStorage();
}

async function removeFullVideo() {
  const s = currentSong();
  if (!s.fullVideoId || !confirm('通し動画を外して削除しますか？（パートやメモは残ります）')) return;
  const id = s.fullVideoId;
  s.fullVideoId = null;
  await saveSong(s);
  await removeMediaItem(id);
  rebuildFullCard();
  renderStorage();
}

function loopFull(p) {
  if (!fullPlayer) return;
  const end = p.end ?? fullPlayer.video.duration;
  fullPlayer.setLoop(p.start, end);
  fullPlayer.seek(p.start);
}

/* ---------- パート構成（タイムライン＋追加フォーム） ---------- */
function buildPartsCard(s) {
  ui.timeline = h('div', { class: 'timeline' });
  ui.timelineScale = h('div', { class: 'timeline-scale' });
  ui.partsList = h('div', { class: 'parts-list' });

  const lastEnd = s.parts.length ? s.parts[s.parts.length - 1].end : 0;
  const nameIn = h('input', { type: 'text', class: 'input', placeholder: 'パート名（例：イントロ、Aメロ、サビ1）', 'aria-label': 'パート名' });
  const startIn = h('input', { type: 'text', class: 'input input-time', placeholder: '開始', value: lastEnd == null ? '' : formatPartTime(lastEnd), 'aria-label': '開始' });
  const endIn = h('input', { type: 'text', class: 'input input-time', placeholder: '終了', 'aria-label': '終了' });

  const form = h('form', {
    class: 'part-form',
    onsubmit: async (e) => {
      e.preventDefault();
      const part = await addPart(nameIn.value, startIn.value, endIn.value);
      if (!part) return;
      nameIn.value = '';
      startIn.value = formatPartTime(part.end);
      endIn.value = '';
      nameIn.focus();
    },
  }, nameIn, startIn, h('span', { text: '〜' }), endIn, h('button', { class: 'btn btn-primary', type: 'submit', text: '＋ パートを追加' }));

  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { text: 'パート構成' })),
    ui.timeline,
    ui.timelineScale,
    form,
    h('p', { class: 'hint', text: '秒数は「1:23」または「83」のように入力できます。ブロックを押すとそのパートが開きます。' }),
    ui.partsList);
}

function validatePart(name, startStr, endStr) {
  const n = name.trim();
  const start = parseTime(startStr);
  const end = parseTime(endStr);
  if (!n) { alert('パート名を入力してください。'); return null; }
  if (start == null || Number.isNaN(start) || end == null || Number.isNaN(end)) {
    alert('開始と終了を「1:23」または「83」のように入力してください。');
    return null;
  }
  if (end <= start) { alert('終了は開始より後の時間にしてください。'); return null; }
  return { name: n, start, end };
}

async function addPart(name, startStr, endStr) {
  const v = validatePart(name, startStr, endStr);
  if (!v) return null;
  const s = currentSong();
  const part = { id: newId(), ...v, done: false, notes: [] };
  s.parts.push(part);
  sortParts(s);
  await saveSong(s);
  renderTimeline();
  renderParts();
  updateProgress();
  renderSidebar();
  return part;
}

function renderTimeline() {
  const s = currentSong();
  if (!s || !ui.timeline) return;

  if (!s.parts.length) {
    ui.timeline.replaceChildren(h('div', { class: 'timeline-empty', text: 'パートを追加すると、ここにブロックが並びます' }));
    ui.timelineScale.replaceChildren();
    return;
  }

  const duration = fullPlayer && Number.isFinite(fullPlayer.video.duration) ? fullPlayer.video.duration : 0;
  const maxEnd = Math.max(...s.parts.map((p) => p.end ?? p.start));
  const total = Math.max(duration, maxEnd, 1);

  ui.timeline.replaceChildren(...s.parts.map((p, i) => {
    const end = p.end ?? total;
    const block = h('button', {
      type: 'button',
      class: 'block' + (p.id === openPartId ? ' active' : ''),
      title: `${p.name}　${formatRange(p)}${p.done ? '　✓振り入れ済み' : ''}`,
      text: (p.done ? '✓ ' : '') + p.name,
      onclick: () => {
        if (fullPlayer) {
          openPart(p.id, false);
          loopFull(p);
          ui.fullCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else {
          openPart(p.id, true);
        }
      },
    });
    block.style.left = `${(p.start / total) * 100}%`;
    block.style.width = `${((end - p.start) / total) * 100}%`;
    block.style.background = colorOf(i);
    return block;
  }));
  ui.timelineScale.replaceChildren(h('span', { text: '0:00' }), h('span', { text: formatTime(total) }));
}

/* ---------- パートの一覧 ---------- */
function openPart(id, scroll) {
  openPartId = id;
  renderParts();
  renderTimeline();
  if (id && scroll) {
    const card = ui.partsList.querySelector(`[data-part-id="${id}"]`);
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderParts() {
  if (partPlayer) partPlayer.unload();
  partPlayer = null;
  const s = currentSong();
  if (!s || !ui.partsList) return;
  ui.partsList.replaceChildren(...s.parts.map((p, i) => buildPartCard(p, i)));
}

function buildPartCard(p, i) {
  const isOpen = p.id === openPartId;
  const counts = () => `振り ${mediaOf(p.id, 'choreo').length} ・ 練習 ${mediaOf(p.id, 'practice').length} ・ メモ ${p.notes.length}`;
  const countEl = h('span', { class: 'part-counts', text: counts() });

  const doneBox = h('input', {
    type: 'checkbox', checked: p.done,
    onchange: async (e) => {
      p.done = e.target.checked;
      card.classList.toggle('done', p.done);
      await saveSong();
      renderTimeline();
      updateProgress();
      renderSidebar();
    },
  });

  const head = h('div', {
    class: 'part-head', role: 'button', tabIndex: 0, 'aria-expanded': String(isOpen),
    onclick: () => openPart(isOpen ? null : p.id, false),
    onkeydown: (e) => { if (e.key === 'Enter' && e.target === head) openPart(isOpen ? null : p.id, false); },
  },
    h('span', { class: 'part-color', style: `background:${colorOf(i)}` }),
    h('span', { class: 'part-name', text: p.name }),
    h('span', { class: 'part-range', text: formatRange(p) }),
    countEl,
    h('label', { class: 'part-done', onclick: (e) => e.stopPropagation() }, doneBox, h('span', { text: '振り入れ済み' })),
    h('span', { class: 'chev', text: isOpen ? '▲' : '▼' }));

  const card = h('article', { class: 'part-card' + (p.done ? ' done' : '') + (isOpen ? ' open' : ''), 'data-part-id': p.id }, head);
  if (isOpen) card.append(buildPartBody(p, () => { countEl.textContent = counts(); }));
  return card;
}

function buildPartEditForm(p) {
  const nameIn = h('input', { type: 'text', class: 'input', value: p.name, 'aria-label': 'パート名' });
  const startIn = h('input', { type: 'text', class: 'input input-time', value: formatPartTime(p.start), 'aria-label': '開始' });
  const endIn = h('input', { type: 'text', class: 'input input-time', value: p.end == null ? '' : formatPartTime(p.end), 'aria-label': '終了' });
  return h('form', {
    class: 'part-form edit', hidden: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const v = validatePart(nameIn.value, startIn.value, endIn.value);
      if (!v) return;
      Object.assign(p, v);
      const s = currentSong();
      sortParts(s);
      await saveSong(s);
      renderParts();
      renderTimeline();
      renderSidebar();
    },
  }, nameIn, startIn, h('span', { text: '〜' }), endIn, h('button', { class: 'btn btn-primary', type: 'submit', text: '保存' }));
}

async function deletePart(p) {
  if (!confirm(`パート「${p.name}」と、その動画・メモをすべて削除します。よろしいですか？`)) return;
  if (partPlayer) partPlayer.unload();
  for (const m of media.filter((x) => x.partId === p.id)) await removeMediaItem(m.id);
  const s = currentSong();
  s.parts = s.parts.filter((x) => x.id !== p.id);
  openPartId = null;
  await saveSong(s);
  renderParts();
  renderTimeline();
  updateProgress();
  renderSidebar();
  renderStorage();
}

/* ---------- 開いたパートの中身（動画・プレーヤー・メモ） ---------- */
function buildPartBody(p, refreshCounts) {
  partPlayer = createPlayer();
  const player = partPlayer;
  const playerTitle = h('div', { class: 'player-title small muted', text: '上のリストから動画を選ぶと、ここで再生されます' });

  /* --- ツールバー --- */
  const editForm = buildPartEditForm(p);
  const toolbar = h('div', { class: 'part-toolbar' },
    h('button', {
      class: 'btn', type: 'button', text: '🔁 通し動画でこの範囲をループ',
      onclick: () => {
        if (!fullPlayer) { alert('上の「通し動画」に曲全体の動画を追加すると使えます。'); return; }
        loopFull(p);
        ui.fullCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      },
    }),
    h('button', { class: 'btn', type: 'button', text: '✎ パートを編集', onclick: () => { editForm.hidden = !editForm.hidden; } }),
    h('button', { class: 'btn btn-danger', type: 'button', text: 'パートを削除', onclick: () => deletePart(p) }));

  /* --- 動画リスト --- */
  const choreoList = h('ul', { class: 'media-list' });
  const practiceList = h('ul', { class: 'media-list' });
  const practiceDate = h('input', { type: 'date', class: 'input input-date', value: today(), title: '練習した日', 'aria-label': '練習した日' });

  function playMedia(m) {
    player.load(m);
    playerTitle.textContent = mediaTitle(m);
    playerTitle.classList.remove('muted');
    renderMedia();
  }

  function mediaRow(m) {
    const select = h('button', {
      type: 'button',
      class: 'media-select' + (player.currentId() === m.id ? ' active' : ''),
      title: m.name,
      text: m.name,
      onclick: () => playMedia(m),
    });
    const dateIn = m.kind === 'practice'
      ? h('input', {
        type: 'date', class: 'input input-date', value: m.date, title: '練習した日',
        onchange: async (e) => {
          if (!e.target.value) { e.target.value = m.date; return; }
          m.date = e.target.value;
          await store.putMedia(m);
          renderMedia();
          renderNotes();
        },
      })
      : null;
    const del = h('button', {
      type: 'button', class: 'icon-btn danger', text: '✕', title: '動画を削除',
      onclick: async () => {
        if (!confirm(`「${m.name}」を削除しますか？`)) return;
        if (player.currentId() === m.id) {
          player.unload();
          playerTitle.textContent = '上のリストから動画を選ぶと、ここで再生されます';
          playerTitle.classList.add('muted');
        }
        await removeMediaItem(m.id);
        renderMedia();
        renderNotes();
        renderStorage();
      },
    });
    return h('li', { class: 'media-row' }, dateIn, select, del);
  }

  function renderMedia() {
    const fill = (list, kind) => {
      const items = mediaOf(p.id, kind);
      list.replaceChildren(...(items.length
        ? items.map(mediaRow)
        : [h('li', { class: 'muted small', text: matchMedia('(pointer: coarse)').matches ? 'まだありません' : 'まだありません（ここに動画をドラッグしても追加できます）' })]));
    };
    fill(choreoList, 'choreo');
    fill(practiceList, 'practice');
    refreshCounts();
  }

  async function addVideos(files, kind) {
    let last = null;
    for (const f of files) {
      const date = kind === 'practice' ? (practiceDate.value || today()) : today();
      last = (await addMediaItem(f, { partId: p.id, kind, date })) || last;
    }
    renderStorage();
    if (last) playMedia(last); else renderMedia();
  }

  const choreoCol = h('div', { class: 'media-col' },
    h('div', { class: 'media-col-head' },
      h('h3', { text: '🎬 振り動画' }),
      uploadButton('＋ 追加', true, (files) => addVideos(files, 'choreo'))),
    choreoList);
  const practiceCol = h('div', { class: 'media-col' },
    h('div', { class: 'media-col-head' },
      h('h3', { text: '📅 練習動画' }),
      practiceDate,
      uploadButton('＋ 追加', true, (files) => addVideos(files, 'practice'))),
    practiceList);
  makeDropZone(choreoCol, (files) => addVideos(files, 'choreo'));
  makeDropZone(practiceCol, (files) => addVideos(files, 'practice'));

  /* --- メモ --- */
  const noteText = h('textarea', { rows: 3, class: 'input', placeholder: 'このパートのメモ（例：2カウント目で右足を引く）　Ctrl+Enter で追加' });
  const withTime = h('input', { type: 'checkbox', checked: true });
  const noteList = h('ul', { class: 'note-list' });

  const noteForm = h('form', {
    class: 'note-form',
    onsubmit: async (e) => {
      e.preventDefault();
      const text = noteText.value.trim();
      if (!text) return;
      const mid = withTime.checked ? player.currentId() : null;
      p.notes.push({ id: newId(), text, createdAt: Date.now(), mediaId: mid, time: mid ? player.video.currentTime : null });
      await saveSong();
      noteText.value = '';
      noteText.focus();
      renderNotes();
      refreshCounts();
      renderSidebar();
    },
  },
    noteText,
    h('div', { class: 'note-form-row' },
      h('label', { class: 'checkbox' }, withTime, h('span', { text: '再生中の動画の位置を記録する' })),
      h('button', { class: 'btn btn-primary', type: 'submit', text: 'メモを追加' })));
  noteText.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); noteForm.requestSubmit(); }
  });

  function noteRow(n) {
    const m = n.mediaId ? media.find((x) => x.id === n.mediaId) : null;
    let chip;
    if (n.time != null && m) {
      chip = h('button', {
        type: 'button', class: 'note-time', text: formatTime(n.time), title: `${mediaTitle(m)} のこの位置から再生`,
        onclick: () => {
          if (player.currentId() !== m.id) playMedia(m);
          player.seek(n.time);
        },
      });
    } else if (n.time != null) {
      chip = h('span', { class: 'note-time none', text: formatTime(n.time), title: '元の動画は削除されています' });
    } else {
      chip = h('span', { class: 'note-time none', text: '—' });
    }

    const source = m ? (m.kind === 'choreo' ? `振り動画「${m.name}」` : `練習 ${formatDateStr(m.date)}`) : '';
    const meta = [formatDateTime(n.createdAt), source, n.updatedAt ? '編集済み' : ''].filter(Boolean).join(' ・ ');
    const body = h('div', { class: 'note-body' },
      h('div', { class: 'note-text', text: n.text }),
      h('div', { class: 'note-meta', text: meta }));

    const editBtn = h('button', { type: 'button', class: 'icon-btn', text: '✎', title: 'メモを編集', onclick: startEdit });
    const delBtn = h('button', {
      type: 'button', class: 'icon-btn danger', text: '✕', title: 'メモを削除',
      onclick: async () => {
        if (!confirm('このメモを削除しますか？')) return;
        p.notes = p.notes.filter((x) => x.id !== n.id);
        await saveSong();
        renderNotes();
        refreshCounts();
        renderSidebar();
      },
    });

    function startEdit() {
      const ta = h('textarea', { class: 'input', rows: 3 });
      ta.value = n.text;
      const save = async () => {
        const v = ta.value.trim();
        if (!v) return;
        n.text = v;
        n.updatedAt = Date.now();
        await saveSong();
        renderNotes();
        renderSidebar();
      };
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
        if (e.key === 'Escape') renderNotes();
      });
      body.replaceChildren(ta, h('div', { class: 'note-edit-actions' },
        h('button', { class: 'btn btn-primary', type: 'button', text: '保存', onclick: save }),
        h('button', { class: 'btn', type: 'button', text: 'キャンセル', onclick: renderNotes })));
      editBtn.hidden = true;
      ta.focus();
    }

    return h('li', { class: 'note-item' }, chip, body, editBtn, delBtn);
  }

  function renderNotes() {
    if (!p.notes.length) {
      noteList.replaceChildren(h('li', { class: 'muted small', text: 'まだメモがありません。' }));
      return;
    }
    const sorted = [...p.notes].sort((a, b) => b.createdAt - a.createdAt); // 新しい順
    noteList.replaceChildren(...sorted.map(noteRow));
  }

  /* --- 組み立て --- */
  renderMedia();
  renderNotes();

  // 開いたときに動画を1本読み込んでおく（振り動画 → 最新の練習動画の順）
  const first = mediaOf(p.id, 'choreo')[0] || mediaOf(p.id, 'practice')[0];
  if (first) playMedia(first);

  return h('div', { class: 'part-body' },
    toolbar,
    editForm,
    h('div', { class: 'media-cols' }, choreoCol, practiceCol),
    h('div', { class: 'player' }, playerTitle, player.el),
    h('div', {}, h('h3', { text: '📝 メモ', style: 'margin-bottom:8px' }), noteForm),
    noteList);
}

/* =========================================================
   メモの書き出し（テキストファイル）
   ========================================================= */
function exportSong(s) {
  const lines = [
    `# ${s.name}`,
    `振り入れ：${s.done ? '完了' : '未完了'}（パート ${s.parts.filter((p) => p.done).length}/${s.parts.length}）`,
    `書き出し日時：${formatDateTime(Date.now())}`,
    '',
  ];
  if (!s.parts.length) lines.push('（パートはまだありません）');

  for (const p of s.parts) {
    lines.push(`## ${p.name}　${formatRange(p)}${p.done ? '　✓振り入れ済み' : ''}`);
    const choreo = mediaOf(p.id, 'choreo');
    const practice = mediaOf(p.id, 'practice');
    const dates = [...new Set(practice.map((m) => formatDateStr(m.date)))];
    lines.push(`動画：振り ${choreo.length}本 / 練習 ${practice.length}本${dates.length ? `（${dates.join('、')}）` : ''}`);

    if (!p.notes.length) lines.push('- メモなし');
    for (const n of [...p.notes].sort((a, b) => a.createdAt - b.createdAt)) {
      const m = n.mediaId ? media.find((x) => x.id === n.mediaId) : null;
      const where = m ? (m.kind === 'choreo' ? '振り' : `練習${formatDateStr(m.date)}`) : '';
      const tag = [formatDateTime(n.createdAt), [where, n.time != null ? formatTime(n.time) : ''].filter(Boolean).join(' ')]
        .filter(Boolean).join(' / ');
      lines.push(`- [${tag}] ${n.text.replace(/\n/g, '\n  ')}`);
    }
    lines.push('');
  }

  const safe = s.name.replace(/[\\/:*?"<>|]/g, '_');
  openExport(`${safe}_メモ.txt`, lines.join('\n'));
}

// 書き出しダイアログ（iPhone ではファイル保存が使いにくいので、コピーもできるようにする）
const exportUi = {
  dialog: $('exportDialog'),
  text: $('exportText'),
  copy: $('exportCopy'),
  save: $('exportSave'),
  close: $('exportClose'),
  filename: '',
};

function openExport(filename, text) {
  exportUi.filename = filename;
  exportUi.text.value = text;
  exportUi.copy.textContent = 'コピー';
  if (exportUi.dialog.showModal) exportUi.dialog.showModal();
  else exportUi.dialog.setAttribute('open', '');
}

exportUi.copy.addEventListener('click', async () => {
  const text = exportUi.text.value;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // クリップボードが使えないときは、選択してコピーする昔の方法
    exportUi.text.select();
    document.execCommand('copy');
  }
  exportUi.copy.textContent = '✓ コピーしました';
});
exportUi.save.addEventListener('click', () => {
  download(exportUi.filename, exportUi.text.value.replace(/\n/g, '\r\n'));
});
exportUi.close.addEventListener('click', () => {
  if (exportUi.dialog.close) exportUi.dialog.close();
  else exportUi.dialog.removeAttribute('open');
});

/* =========================================================
   イベント・起動
   ========================================================= */
el.songForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = el.songName.value.trim();
  if (!name) { el.songName.focus(); return; }
  el.songName.value = '';
  await addSong(name);
});

el.search.addEventListener('input', renderSidebar);

// 決められた場所以外に動画を落としたとき、ブラウザが動画を開いてしまわないようにする
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

// iPhone / iPad の Safari で開いたときは「ホーム画面に追加」を案内する
(function showInstallHint() {
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let dismissed = false;
  try { dismissed = localStorage.getItem('installHintDismissed') === '1'; } catch { /* 使えなくてもよい */ }
  if (!isIOS || isStandalone || dismissed) return;
  const hint = $('installHint');
  hint.hidden = false;
  $('installHintClose').addEventListener('click', () => {
    hint.hidden = true;
    try { localStorage.setItem('installHintDismissed', '1'); } catch { /* 使えなくてもよい */ }
  });
})();

// ネットにつながっていなくてもアプリを開けるようにする（https で公開したときだけ）
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((err) => console.error(err));
}

(async function init() {
  try {
    // ブラウザが勝手にデータを消さないようにお願いする（対応ブラウザのみ）
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    songs = await store.allSongs();
    songs.sort((a, b) => b.createdAt - a.createdAt);
    songs.forEach(sortParts);
  } catch (err) {
    console.error(err);
    alert('保存データを読み込めませんでした。');
  }
  renderSidebar();
  renderMain();
  renderStorage();
})();
