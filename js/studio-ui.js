// VertaCut Stüdyo arayüzü — önizleme, çok izli zaman çizelgesi, özellikler paneli
import { $, $$, clamp, uid, fmtTime, escapeHtml } from './util.js';
import { Compositor, ratioH } from './render.js';
import { CAPTION_FONTS } from './captions.js';
import {
  FILTERS, TRANSITIONS, TEXT_PRESETS, TEXT_ANIMS, STICKERS,
  initStudio, segOut, studioTotal, studioRanges, mapOut, segStart, splitAt,
  hitOverlay, audioGain, newText, newSticker, PLACEHOLDER
} from './studio.js';

let D = null;          // app.js'den gelen bağımlılıklar
let st = null;         // düzenlenen clip.studio
let clip = null;
let sel = null;        // { kind: 'video'|'text'|'sticker'|'audio', id }
let panel = null;      // özellik paneli modu: null | 'speed' | 'volume' | 'filter' | 'trans' | 'stickerPick'
let T = 0;             // çıktı zamanı (oynatma çizgisi)
let playing = false, raf = 0, curSeg = 0;
let pps = 40;          // saniye başına piksel
const hist = { undo: [], redo: [] };
const video = () => $('#stVideo');
const canvas = () => $('#stCanvas');
let comp = null;
const prevAudio = new Map(); // audio id → HTMLAudioElement
const thumbs = new Map();    // kaynak saniyesi (0,5 adım) → dataURL
let thumbQ = [], thumbBusy = false, thumbVid = null;

export function initStudioUI(deps) {
  D = deps;
  comp = new Compositor(canvas());
  comp.preview = true;
  bind();
}

// ------------------------------------------------------------------ aç / kapat
export function openStudio(c) {
  clip = c;
  if (!clip.studio) {
    clip.studio = initStudio(D.rangesFor({ ...clip, studio: null }, D.S.project));
    commit(false);
  }
  clip.studio.on = true;
  st = clip.studio;
  sel = null; panel = null; T = 0; curSeg = 0; hist.undo = []; hist.redo = [];
  $('#stClipTitle').textContent = clip.title || '';
  D.show('studio');
  const v = video();
  if (v.src !== D.S.videoUrl) v.src = D.S.videoUrl;
  v.muted = false;
  fitZoom();
  renderAll();
  seekTo(0);
  cancelAnimationFrame(raf); raf = requestAnimationFrame(loop);
}

export function closeStudio() {
  if (!st) return;
  pause();
  cancelAnimationFrame(raf); raf = 0;
  for (const a of prevAudio.values()) { a.pause(); }
  const c = clip;
  st = null; clip = null;
  D.onClose(c);
}
export const studioOpen = () => !!st;

// ------------------------------------------------------------------ geçmiş ve kayıt
const snap = () => JSON.stringify(st);
let lastSnap = null;
function beginEdit() { lastSnap = snap(); }
/** Düzenlemeyi kaydeder; önce beginEdit() çağrıldıysa geri alınabilir adım oluşturur */
function commit(history = true) {
  if (!clip) return;
  if (history && st) {
    const before = lastSnap;
    if (before && before !== snap()) { hist.undo.push(before); if (hist.undo.length > 80) hist.undo.shift(); hist.redo = []; }
    lastSnap = null;
  }
  const s = clip.studio;
  if (s?.segs?.length) { clip.start = Math.min(...s.segs.map(x => x.a)); clip.end = Math.max(...s.segs.map(x => x.b)); }
  clip.touched = true; clip._rev = (clip._rev || 0) + 1; clip.thumbRev = null;
  D.save();
  updHist();
}
function updHist() { $('#stUndo').disabled = !hist.undo.length; $('#stRedo').disabled = !hist.redo.length; }
function undo(redo = false) {
  const from = redo ? hist.redo : hist.undo, to = redo ? hist.undo : hist.redo;
  if (!from.length) return;
  to.push(snap());
  const data = JSON.parse(from.pop());
  Object.keys(st).forEach(k => delete st[k]); Object.assign(st, data);
  if (sel && !findSel()) sel = null;
  commit(false); T = Math.min(T, studioTotal(st)); renderAll(); seekTo(T);
}
/** Tek adımlık değişiklik: geçmişe ekle, kaydet, yeniden çiz */
function change(fn, rerender = true) { beginEdit(); fn(); commit(); if (rerender) renderAll(); else renderTimeline(); }

// ------------------------------------------------------------------ seçim
function findSel() {
  if (!sel) return null;
  const list = sel.kind === 'video' ? st.segs : sel.kind === 'text' ? st.texts : sel.kind === 'sticker' ? st.stickers : st.audios;
  return list.find(x => x.id === sel.id) || null;
}
function select(kind, id, mode = null) { sel = kind ? { kind, id } : null; panel = mode; comp.selected = sel && (kind === 'text' || kind === 'sticker') ? id : null; renderAll(); }
const listFor = kind => kind === 'video' ? st.segs : kind === 'text' ? st.texts : kind === 'sticker' ? st.stickers : st.audios;

// ------------------------------------------------------------------ oynatma
function total() { return studioTotal(st); }
function seekTo(t) {
  T = clamp(t, 0, Math.max(0, total() - 0.001));
  const m = mapOut(st, T); curSeg = m.i;
  const v = video(), s = st.segs[m.i];
  if (!s) return;
  v.playbackRate = s.speed || 1;
  if (Math.abs(v.currentTime - m.src) > 0.04) v.currentTime = m.src;
  syncAudio(false);
  drawFrame();
  placePlayhead();
}
function play() {
  if (!st.segs.length) return;
  if (T >= total() - 0.05) seekTo(0);
  const m = mapOut(st, T), s = st.segs[m.i], v = video();
  curSeg = m.i;
  v.playbackRate = s.speed || 1; v.volume = clamp(s.mute ? 0 : (s.vol ?? 1), 0, 1);
  v.currentTime = m.src;
  v.play().then(() => { playing = true; setIcon(); }).catch(e => D.snack('Oynatılamadı: ' + e.message, { err: true }));
}
function pause() { playing = false; video().pause(); syncAudio(false); setIcon(); }
function toggle() { playing ? pause() : play(); }
function setIcon() { $('#stPlay use').setAttribute('href', playing ? '#i-pause' : '#i-play'); }

function loop() {
  raf = requestAnimationFrame(loop);
  if (!st) return;
  const v = video();
  if (playing && !v.seeking) {
    let s = st.segs[curSeg];
    if (!s) { pause(); return; }
    if (v.currentTime >= s.b - 0.03 || v.ended) {
      if (curSeg + 1 < st.segs.length) {
        curSeg++; s = st.segs[curSeg];
        v.playbackRate = s.speed || 1; v.volume = clamp(s.mute ? 0 : (s.vol ?? 1), 0, 1);
        v.currentTime = s.a;
      } else { pause(); T = total() - 0.001; }
    }
    s = st.segs[curSeg];
    if (s && playing) T = segStart(st, curSeg) + clamp((v.currentTime - s.a) / (s.speed || 1), 0, segOut(s));
    syncAudio(true);
    placePlayhead(true);
  }
  drawFrame();
}
function drawFrame() {
  const cv = canvas(), box = cv.parentElement;
  const dpr = Math.min(2, devicePixelRatio || 1);
  const w = Math.min(1080, Math.round(box.clientWidth * dpr));
  if (w > 0) comp.setSize(w, Math.round(w * ratioH(clip.ratio)));
  const ranges = studioRanges(st);
  if (!ranges.length) { const g = comp.ctx; g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); return; }
  const tot = total(), m = mapOut(st, T);
  comp.still = !playing;
  comp.draw(video(), clip, D.S.project, playing ? video().currentTime : m.src, tot ? T / tot : 0, null, ranges);
  $('#stTc').textContent = `${fmtTime(T, true)} / ${fmtTime(tot, true)}`;
}
function syncAudio(on) {
  for (const a of st.audios) {
    let el = prevAudio.get(a.id);
    if (!el) {
      const blob = D.musicBlob(a.mediaId);
      if (!blob) continue;
      el = new Audio(URL.createObjectURL(blob)); el.preload = 'auto'; prevAudio.set(a.id, el);
    }
    const g = audioGain(a, T), want = (a.off || 0) + (T - a.t0);
    el.volume = clamp(g, 0, 1);
    if (on && g > 0 && want < (el.duration || Infinity)) {
      if (Math.abs(el.currentTime - want) > 0.3) el.currentTime = want;
      if (el.paused) el.play().catch(() => {});
    } else if (!el.paused) el.pause();
  }
  for (const [id, el] of prevAudio) if (!st.audios.some(a => a.id === id)) { el.pause(); URL.revokeObjectURL(el.src); prevAudio.delete(id); }
}

// ------------------------------------------------------------------ zaman çizelgesi
function fitZoom() {
  const w = $('#stScroll').clientWidth || 800;
  pps = clamp((w - 40) / Math.max(1, total()), 6, 400);
  $('#stZoom').value = zoomToSlider(pps);
}
const zoomToSlider = p => Math.log(p / 6) / Math.log(400 / 6);
const sliderToZoom = v => 6 * Math.pow(400 / 6, v);

function renderAll() { renderTimeline(); renderProps(); drawFrame(); renderToolState(); }

function renderTimeline() {
  const tot = total();
  // kısalan klipte çizelge çok dar kalmasın
  const vw = $('#stScroll').clientWidth || 600;
  if (!drag && tot * pps < (vw - 40) * 0.45) { pps = clamp((vw - 40) / Math.max(1, tot), 6, 400); $('#stZoom').value = zoomToSlider(pps); }
  const inner = $('#stInner');
  const width = Math.max(($('#stScroll').clientWidth || 600), tot * pps + 120);
  inner.style.width = width + 'px';
  $('#stTotal').textContent = `Süre ${fmtTime(tot, true)}, ${st.segs.length} parça`;
  // cetvel
  const step = pps > 120 ? 1 : pps > 50 ? 2 : pps > 20 ? 5 : pps > 9 ? 10 : 30;
  let r = '';
  for (let t = 0; t <= tot + step; t += step) r += `<span style="left:${t * pps}px">${fmtTime(t)}</span>`;
  $('#stRuler').innerHTML = r;
  // video parçaları
  let acc = 0;
  $('.st-track[data-track="video"]').innerHTML = st.segs.map((s, i) => {
    const w = segOut(s) * pps, left = acc * pps; acc += segOut(s);
    const on = sel?.kind === 'video' && sel.id === s.id;
    const tags = [s.speed !== 1 ? `${+s.speed.toFixed(2)}×` : '', s.mute ? 'sessiz' : s.vol !== 1 ? `%${Math.round(s.vol * 100)}` : '', s.filter !== 'none' ? FILTERS[s.filter]?.label : ''].filter(Boolean).join(' · ');
    return `<div class="st-blk vid ${on ? 'on' : ''}" data-kind="video" data-id="${s.id}" style="left:${left}px;width:${Math.max(4, w)}px" title="${fmtTime(s.a)}–${fmtTime(s.b)}">
      <div class="st-frames" data-thumbs="${s.id}"></div>
      ${tags ? `<span class="st-tag">${escapeHtml(tags)}</span>` : ''}
      <i class="st-h l"></i><i class="st-h r"></i></div>
      ${i > 0 ? `<button class="st-tr ${s.trans !== 'none' ? 'set' : ''}" data-trans="${s.id}" style="left:${left}px" title="Geçiş: ${TRANSITIONS[s.trans]?.label || 'Yok'}" aria-label="Geçiş ekle"><svg class="ic"><use href="#i-trans"/></svg></button>` : ''}`;
  }).join('');
  const blk = (kind, x, label, cls = '') => {
    const t0 = kind === 'audio' ? x.t0 : x.t0, t1 = kind === 'audio' ? x.t0 + x.dur : x.t1;
    const on = sel?.kind === kind && sel.id === x.id;
    return `<div class="st-blk ${kind} ${cls} ${on ? 'on' : ''}" data-kind="${kind}" data-id="${x.id}" style="left:${t0 * pps}px;width:${Math.max(6, (t1 - t0) * pps)}px"><span class="st-lbl">${label}</span><i class="st-h l"></i><i class="st-h r"></i></div>`;
  };
  $('.st-track[data-track="text"]').innerHTML = st.texts.map(x => blk('text', x, escapeHtml(x.text.replace(/\n/g, ' ').trim() || PLACEHOLDER), x.text.trim() ? '' : 'empty')).join('');
  $('.st-track[data-track="sticker"]').innerHTML = st.stickers.map(x => blk('sticker', x, x.emoji)).join('');
  $('.st-track[data-track="audio"]').innerHTML = st.audios.map(x => blk('audio', x, `<svg class="ic sm"><use href="#i-music"/></svg>${escapeHtml(x.name || 'Ses')}`)).join('');
  placePlayhead();
  queueThumbs();
}
function placePlayhead(follow = false) {
  const x = T * pps;
  $('#stPlayhead').style.transform = `translateX(${x}px)`;
  if (follow) {
    const sc = $('#stScroll');
    if (x > sc.scrollLeft + sc.clientWidth - 60 || x < sc.scrollLeft) sc.scrollLeft = x - 80;
  }
}

// parça küçük resimleri (kaynaktan kareler)
function queueThumbs() {
  for (const s of st.segs) {
    const el = $(`.st-frames[data-thumbs="${s.id}"]`); if (!el) continue;
    const w = segOut(s) * pps, n = clamp(Math.ceil(w / 56), 1, 14);
    const keys = Array.from({ length: n }, (_, i) => Math.round((s.a + (s.b - s.a) * (i + 0.5) / n) * 2) / 2);
    el.innerHTML = keys.map(k => `<span data-k="${k}"${thumbs.has(k) ? ` style="background-image:url(${thumbs.get(k)})"` : ''}></span>`).join('');
    for (const k of keys) if (!thumbs.has(k) && !thumbQ.includes(k)) thumbQ.push(k);
  }
  pumpThumbs();
}
async function pumpThumbs() {
  if (thumbBusy || !thumbQ.length || !D.S.videoUrl) return;
  thumbBusy = true;
  try {
    if (!thumbVid || thumbVid.src !== D.S.videoUrl) { thumbVid = document.createElement('video'); thumbVid.muted = true; thumbVid.preload = 'auto'; thumbVid.src = D.S.videoUrl; await new Promise(r => { thumbVid.onloadeddata = r; thumbVid.onerror = r; }); }
    const cv = document.createElement('canvas'); cv.width = 96; cv.height = 54;
    const g = cv.getContext('2d');
    while (thumbQ.length && st) {
      const k = thumbQ.shift(); if (thumbs.has(k)) continue;
      const ok = await new Promise(r => { const t = setTimeout(() => r(false), 2500); thumbVid.onseeked = () => { clearTimeout(t); r(true); }; thumbVid.currentTime = k; });
      if (!ok || thumbVid.readyState < 2) { if (!thumbQ.includes(k)) thumbQ.push(k); continue; }
      // karenin gerçekten çözülmesini bekle
      if (thumbVid.requestVideoFrameCallback) await new Promise(r => { const t = setTimeout(r, 300); thumbVid.requestVideoFrameCallback(() => { clearTimeout(t); r(); }); });
      g.drawImage(thumbVid, 0, 0, 96, 54);
      const url = cv.toDataURL('image/jpeg', 0.6); thumbs.set(k, url);
      $$(`.st-frames span[data-k="${k}"]`).forEach(e => { e.style.backgroundImage = `url(${url})`; });
    }
  } finally { thumbBusy = false; }
}

// ------------------------------------------------------------------ sürükleme
let drag = null;
function snapT(t, ignoreId) {
  if (!$('#stSnap').checked) return t;
  const tol = 8 / pps;
  const pts = [0, T, total()];
  let acc = 0; for (const s of st.segs) { acc += segOut(s); pts.push(acc); }
  for (const x of [...st.texts, ...st.stickers]) if (x.id !== ignoreId) pts.push(x.t0, x.t1);
  for (const a of st.audios) if (a.id !== ignoreId) pts.push(a.t0, a.t0 + a.dur);
  let best = t, bd = tol;
  for (const p of pts) if (Math.abs(p - t) < bd) { bd = Math.abs(p - t); best = p; }
  return best;
}
function onTlDown(e) {
  const tr = e.target.closest('[data-trans]');
  if (tr) { select('video', tr.dataset.trans, 'trans'); return; }
  const b = e.target.closest('.st-blk');
  const sc = $('#stScroll'), rect = sc.getBoundingClientRect();
  const xAt = ev => ev.clientX - rect.left + sc.scrollLeft;
  if (!b) {
    // boş alana veya cetvele tıklama: oynatma çizgisini taşı (sürüklenebilir)
    if (playing) pause();
    seekTo(xAt(e) / pps);
    drag = { kind: 'scrub' };
    if (!e.target.closest('.st-ruler')) select(null);
  } else {
    const kind = b.dataset.kind, id = b.dataset.id;
    const item = listFor(kind).find(x => x.id === id);
    const r = b.getBoundingClientRect();
    const edge = e.clientX - r.left < 10 ? 'l' : r.right - e.clientX < 10 ? 'r' : null;
    if (sel?.id !== id) select(kind, id);
    beginEdit();
    drag = { kind, id, item, edge, x0: xAt(e), orig: JSON.parse(JSON.stringify(item)), moved: false };
  }
  sc.setPointerCapture?.(e.pointerId);
  const move = ev => onTlMove(ev, xAt(ev));
  const up = () => { sc.removeEventListener('pointermove', move); sc.removeEventListener('pointerup', up); sc.removeEventListener('pointercancel', up); onTlUp(); };
  sc.addEventListener('pointermove', move); sc.addEventListener('pointerup', up); sc.addEventListener('pointercancel', up);
}
function onTlMove(e, x) {
  if (!drag) return;
  if (drag.kind === 'scrub') { seekTo(x / pps); return; }
  const dt = (x - drag.x0) / pps;
  if (Math.abs(x - drag.x0) > 3) drag.moved = true;
  if (!drag.moved) return;
  const it = drag.item, o = drag.orig;
  if (drag.kind === 'video') {
    const sp = it.speed || 1, D0 = D.S.project.video.duration;
    if (drag.edge === 'l') it.a = clamp(o.a + dt * sp, 0, o.b - 0.2);
    else if (drag.edge === 'r') it.b = clamp(o.b + dt * sp, o.a + 0.2, D0);
    else {
      // sıralama: işaretçinin üstünde olduğu parçanın yerine taşı
      const idx = st.segs.indexOf(it);
      let acc = 0, target = st.segs.length - 1;
      const tx = x / pps;
      for (let i = 0; i < st.segs.length; i++) { const d = segOut(st.segs[i]); if (tx < acc + d) { target = i; break; } acc += d; }
      if (target !== idx) { st.segs.splice(idx, 1); st.segs.splice(target, 0, it); drag.x0 = x; drag.orig = JSON.parse(JSON.stringify(it)); }
    }
  } else if (drag.kind === 'audio') {
    if (drag.edge === 'l') { const nt = clamp(snapT(o.t0 + dt, it.id), Math.max(0, o.t0 - (o.off || 0)), o.t0 + o.dur - 0.3); it.off = (o.off || 0) + (nt - o.t0); it.dur = o.dur - (nt - o.t0); it.t0 = nt; }
    else if (drag.edge === 'r') it.dur = clamp(snapT(o.t0 + o.dur + dt, it.id) - o.t0, 0.3, (it.srcDur || 1e9) - (o.off || 0));
    else it.t0 = Math.max(0, snapT(o.t0 + dt, it.id));
  } else {
    const len = o.t1 - o.t0;
    if (drag.edge === 'l') it.t0 = clamp(snapT(o.t0 + dt, it.id), 0, o.t1 - 0.2);
    else if (drag.edge === 'r') it.t1 = Math.max(o.t0 + 0.2, snapT(o.t1 + dt, it.id));
    else { const nt = Math.max(0, snapT(o.t0 + dt, it.id)); it.t0 = nt; it.t1 = nt + len; }
  }
  renderTimeline();
  if (drag.kind === 'video' && drag.edge) { const m = segStart(st, st.segs.indexOf(it)); seekTo(drag.edge === 'l' ? m : m + segOut(it) - 0.05); }
  else drawFrame();
}
function onTlUp() {
  if (!drag) return;
  if (drag.kind !== 'scrub') {
    if (drag.moved) { commit(); renderAll(); }
    else lastSnap = null;
  }
  drag = null;
}

// önizlemede metin/çıkartma sürükleme
function onStageDown(e) {
  const cv = canvas(), r = cv.getBoundingClientRect();
  const sx = cv.width / r.width, px = (e.clientX - r.left) * sx, py = (e.clientY - r.top) * (cv.height / r.height);
  const hit = hitOverlay(comp.ctx, st, T, cv.width, cv.height, px, py);
  if (!hit) { if (!sel || sel.kind === 'text' || sel.kind === 'sticker') toggle(); return; }
  if (playing) pause();
  if (sel?.id !== hit.item.id) select(hit.kind, hit.item.id);
  beginEdit();
  const o = { x: hit.item.x, y: hit.item.y }, x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  cv.setPointerCapture?.(e.pointerId);
  const move = ev => {
    const dx = (ev.clientX - x0) / r.width, dy = (ev.clientY - y0) / r.height;
    if (Math.abs(dx) + Math.abs(dy) > 0.004) moved = true;
    let nx = clamp(o.x + dx, 0.03, 0.97), ny = clamp(o.y + dy, 0.03, 0.97);
    if ($('#stSnap').checked && Math.abs(nx - 0.5) < 0.02) nx = 0.5; // ortaya hizala
    hit.item.x = nx; hit.item.y = ny; drawFrame();
  };
  const up = () => { cv.removeEventListener('pointermove', move); cv.removeEventListener('pointerup', up); if (moved) commit(); else lastSnap = null; };
  cv.addEventListener('pointermove', move); cv.addEventListener('pointerup', up);
}

// ------------------------------------------------------------------ araçlar
function act(k) {
  const item = findSel();
  const segSel = sel?.kind === 'video' ? item : st.segs[mapOut(st, T).i];
  switch (k) {
    case 'split': {
      if (sel && sel.kind !== 'video' && item) {
        // katmanı oynatma çizgisinden böl
        if (sel.kind === 'audio') { if (T <= item.t0 + 0.2 || T >= item.t0 + item.dur - 0.2) return D.snack('Oynatma çizgisini sesin içine getir.'); change(() => { const right = { ...item, id: uid(), t0: T, off: (item.off || 0) + (T - item.t0), dur: item.t0 + item.dur - T }; item.dur = T - item.t0; st.audios.push(right); }); }
        else { if (T <= item.t0 + 0.1 || T >= item.t1 - 0.1) return D.snack('Oynatma çizgisini katmanın içine getir.'); change(() => { const right = { ...item, id: uid(), t0: T }; item.t1 = T; listFor(sel.kind).push(right); }); }
        return;
      }
      let ok = null; change(() => { ok = splitAt(st, T); });
      if (!ok) D.snack('Parçanın kenarına çok yakın; oynatma çizgisini biraz kaydır.');
      return;
    }
    case 'dup': {
      if (!item) return D.snack('Önce bir öğe seç.');
      change(() => {
        const copy = { ...JSON.parse(JSON.stringify(item)), id: uid() };
        if (sel.kind === 'video') st.segs.splice(st.segs.indexOf(item) + 1, 0, copy);
        else if (sel.kind === 'audio') { copy.t0 = item.t0 + item.dur; st.audios.push(copy); }
        else { const len = item.t1 - item.t0; copy.t0 = item.t1; copy.t1 = item.t1 + len; listFor(sel.kind).push(copy); }
        sel = { kind: sel.kind, id: copy.id };
      });
      return;
    }
    case 'del': {
      if (!item) return D.snack('Önce bir öğe seç.');
      if (sel.kind === 'video' && st.segs.length === 1) return D.snack('Son parça silinemez.');
      change(() => { const l = listFor(sel.kind); l.splice(l.indexOf(item), 1); sel = null; panel = null; });
      seekTo(Math.min(T, total() - 0.01));
      return;
    }
    case 'speed': case 'volume': case 'filter': case 'trans':
      if (!segSel) return;
      if (k === 'trans' && st.segs.indexOf(segSel) === 0) { if (st.segs.length < 2) return D.snack('Geçiş için önce videoyu böl.'); select('video', st.segs[1].id, 'trans'); return; }
      select('video', segSel.id, k); return;
    case 'text': {
      const x = newText(T, total() || 3);
      change(() => { st.texts.push(x); sel = { kind: 'text', id: x.id }; panel = null; comp.selected = x.id; });
      setTimeout(() => $('#stTextIn')?.focus(), 30);
      return;
    }
    case 'sticker': select(null, null, 'stickerPick'); return;
    case 'audio': $('#stAudioIn').click(); return;
  }
}
function renderToolState() {
  const has = !!findSel();
  $('#stTools [data-st="dup"]').disabled = !has;
  $('#stTools [data-st="del"]').disabled = !has || (sel?.kind === 'video' && st.segs.length < 2);
}

// ------------------------------------------------------------------ özellikler paneli
const chipRow = (name, items, cur) => `<div class="st-chips" data-chips="${name}">${items.map(([v, l]) => `<button data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
const range = (id, label, val, min, max, step, fmt) => `<div class="field"><label for="${id}">${label} <output>${fmt(val)}</output></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"></div>`;
const pct = v => `%${Math.round(v * 100)}`;

function renderProps() {
  const el = $('#stProps'), item = findSel();
  if (panel === 'stickerPick' || (sel?.kind === 'sticker' && panel === 'emoji')) {
    el.innerHTML = `<h3>Çıkartma ${sel?.kind === 'sticker' ? 'değiştir' : 'ekle'}</h3><div class="st-emoji">${STICKERS.map(e => `<button data-emoji="${e}" aria-label="${e}">${e}</button>`).join('')}</div>`;
    return;
  }
  if (!item) {
    el.innerHTML = `<h3>Stüdyo</h3>
      <p class="muted sm">Zaman çizelgesinde bir parçaya veya katmana dokunup düzenle. Önizlemedeki metin ve çıkartmaları sürükleyerek taşıyabilirsin.</p>
      <div class="st-quick">
        <button class="btn tonal sm" data-st="text"><svg class="ic"><use href="#i-text"/></svg>Metin ekle</button>
        <button class="btn tonal sm" data-st="sticker"><svg class="ic"><use href="#i-smile"/></svg>Çıkartma ekle</button>
        <button class="btn tonal sm" data-st="audio"><svg class="ic"><use href="#i-music"/></svg>Ses ekle</button>
      </div>
      <div class="st-kbd muted sm"><b>Kısayollar</b><span><kbd>Boşluk</kbd> oynat</span><span><kbd>S</kbd> böl</span><span><kbd>Delete</kbd> sil</span><span><kbd>Ctrl</kbd>+<kbd>D</kbd> kopyala</span><span><kbd>←</kbd><kbd>→</kbd> kare kare</span></div>
      <button class="btn text sm st-reset" data-st-reset><svg class="ic"><use href="#i-undo"/></svg>Stüdyo düzenlemesini kaldır</button>`;
    return;
  }
  if (sel.kind === 'video') {
    const i = st.segs.indexOf(item), m = panel || 'speed';
    const tabs = [['speed', 'Hız'], ['volume', 'Ses'], ['filter', 'Filtre'], ['trans', 'Geçiş']];
    let body = '';
    if (m === 'speed') body = `${chipRow('speed', [[0.5, '0,5×'], [0.75, '0,75×'], [1, '1×'], [1.25, '1,25×'], [1.5, '1,5×'], [2, '2×'], [3, '3×']], item.speed)}
      ${range('stSpeed', 'Hız', item.speed, 0.25, 4, 0.05, v => `${(+v).toFixed(2)}×`)}
      <p class="muted sm">Parça süresi: ${fmtTime(segOut(item), true)} (kaynakta ${fmtTime(item.b - item.a, true)})</p>`;
    else if (m === 'volume') body = `${range('stVol', 'Ses düzeyi', item.vol ?? 1, 0, 2, 0.05, pct)}
      <label class="switch"><input type="checkbox" id="stMute" ${item.mute ? 'checked' : ''}><span></span>Bu parçanın sesini kapat</label>
      <p class="muted sm">%100'ün üstü dışa aktarmada uygulanır; önizlemede en fazla %100 duyulur.</p>`;
    else if (m === 'filter') body = `<div class="st-filters">${Object.entries(FILTERS).map(([k, f]) => `<button data-filter="${k}" class="${item.filter === k ? 'on' : ''}"><span class="sw sw-${k}"></span>${f.label}</button>`).join('')}</div>
      ${range('stBri', 'Parlaklık', item.bri ?? 1, 0.5, 1.5, 0.01, pct)}${range('stCon', 'Kontrast', item.con ?? 1, 0.5, 1.6, 0.01, pct)}${range('stSat', 'Doygunluk', item.sat ?? 1, 0, 2, 0.01, pct)}
      <button class="btn outlined sm" id="stFilterAll">Tüm parçalara uygula</button>`;
    else body = i === 0 ? '<p class="muted sm">İlk parçanın girişine geçiş eklenmez. Geçiş, bir önceki parçadan bu parçaya geçerken oynar.</p>'
      : `<p class="muted sm">${i}. ve ${i + 1}. parça arasında oynar.</p><div class="st-chips wrap" data-chips="trans">${Object.entries(TRANSITIONS).map(([k, t]) => `<button data-v="${k}" class="${item.trans === k ? 'on' : ''}">${t.label}</button>`).join('')}</div>
        <button class="btn outlined sm" id="stTransAll">Tüm geçişlere uygula</button>`;
    el.innerHTML = `<h3>Video parçası ${i + 1}<small class="muted"> ${fmtTime(item.a)}–${fmtTime(item.b)}</small></h3>
      <div class="seg st-ptabs">${tabs.map(([k, l]) => `<button data-ptab="${k}" class="${m === k ? 'on' : ''}">${l}</button>`).join('')}</div>${body}`;
    return;
  }
  if (sel.kind === 'text') {
    el.innerHTML = `<h3>Metin</h3>
      <div class="field"><label for="stTextIn">Yazı</label><textarea id="stTextIn" rows="2" maxlength="160" placeholder="${PLACEHOLDER}">${escapeHtml(item.text)}</textarea></div>
      <div class="field"><label>Stil</label><div class="st-chips wrap" data-chips="preset">${Object.entries(TEXT_PRESETS).map(([k, p]) => `<button data-v="${k}" class="${item.preset === k ? 'on' : ''}" style="font-family:'${p.font}'">${p.label}</button>`).join('')}</div></div>
      <div class="field"><label for="stFont">Yazı tipi</label><select id="stFont">${CAPTION_FONTS.map(f => `<option value="${f.id}" ${f.id === item.font ? 'selected' : ''}>${f.label}</option>`).join('')}</select></div>
      <div class="st-colors">
        <label>Renk<input type="color" id="stColor" value="${item.color || '#ffffff'}"></label>
        <label>Kontur<input type="color" id="stStroke" value="${item.stroke || '#000000'}"></label>
        <label>Arka plan<input type="color" id="stBg" value="${item.bg && item.bg !== 'none' ? item.bg : '#ffffff'}"></label>
        <label class="switch sm"><input type="checkbox" id="stBgOn" ${item.bg && item.bg !== 'none' ? 'checked' : ''}><span></span>Kutu</label>
      </div>
      ${range('stSize', 'Boyut', item.size, 30, 220, 1, v => Math.round(v))}
      ${range('stStrokeW', 'Kontur kalınlığı', item.strokeW || 0, 0, 16, 1, v => Math.round(v))}
      ${range('stRot', 'Döndür', item.rot || 0, -45, 45, 1, v => `${Math.round(v)}°`)}
      <div class="field"><label>Animasyon</label>${chipRow('anim', Object.entries(TEXT_ANIMS), item.anim)}</div>
      <p class="muted sm">${fmtTime(item.t0, true)} – ${fmtTime(item.t1, true)}</p>
      <div class="st-quick"><button class="btn outlined sm" id="stFull">Klip boyunca göster</button><button class="btn outlined sm" id="stCenter">Ortala</button></div>`;
    return;
  }
  if (sel.kind === 'sticker') {
    el.innerHTML = `<h3>Çıkartma <span class="st-big">${item.emoji}</span></h3>
      <button class="btn outlined sm" id="stEmojiChange">Çıkartmayı değiştir</button>
      ${range('stSSize', 'Boyut', item.size, 60, 520, 1, v => Math.round(v))}
      ${range('stSRot', 'Döndür', item.rot || 0, -60, 60, 1, v => `${Math.round(v)}°`)}
      <div class="field"><label>Animasyon</label>${chipRow('anim', Object.entries(TEXT_ANIMS).filter(([k]) => k !== 'type'), item.anim)}</div>
      <p class="muted sm">${fmtTime(item.t0, true)} – ${fmtTime(item.t1, true)}</p>`;
    return;
  }
  if (sel.kind === 'audio') {
    el.innerHTML = `<h3>Ses: ${escapeHtml(item.name || '')}</h3>
      ${range('stAVol', 'Ses düzeyi', item.vol ?? 0.8, 0, 1, 0.01, pct)}
      ${range('stFin', 'Yavaşça başla', item.fadeIn || 0, 0, 5, 0.1, v => `${(+v).toFixed(1)} sn`)}
      ${range('stFout', 'Yavaşça bitir', item.fadeOut || 0, 0, 5, 0.1, v => `${(+v).toFixed(1)} sn`)}
      <p class="muted sm">Başlangıç ${fmtTime(item.t0, true)}, süre ${fmtTime(item.dur, true)}. Kenarlarından sürükleyerek kırp.</p>`;
  }
}

// panelde canlı değişiklik: kaydırıcı sürüklenirken tek geri alma adımı
let live = null;
function liveEdit(fn) {
  if (!live) { beginEdit(); live = true; }
  fn(); drawFrame(); renderTimeline();
}
function liveEnd() { if (live) { live = null; commit(); } }

function onPropsInput(e) {
  const item = findSel(), t = e.target; if (!item && !t.closest('[data-emoji]')) return;
  const out = t.parentElement?.querySelector?.('output') || t.closest('.field')?.querySelector('output');
  const v = t.type === 'range' ? +t.value : t.value;
  const map = {
    stSpeed: () => { item.speed = v; out && (out.textContent = `${v.toFixed(2)}×`); syncSeg(); },
    stVol: () => { item.vol = v; out && (out.textContent = pct(v)); syncSeg(); },
    stBri: () => { item.bri = v; out && (out.textContent = pct(v)); },
    stCon: () => { item.con = v; out && (out.textContent = pct(v)); },
    stSat: () => { item.sat = v; out && (out.textContent = pct(v)); },
    stTextIn: () => { item.text = v; },
    stSize: () => { item.size = v; out && (out.textContent = Math.round(v)); },
    stStrokeW: () => { item.strokeW = v; out && (out.textContent = Math.round(v)); },
    stRot: () => { item.rot = v; out && (out.textContent = `${Math.round(v)}°`); },
    stColor: () => { item.color = v; },
    stStroke: () => { item.stroke = v; if (!item.strokeW) item.strokeW = 6; },
    stBg: () => { item.bg = v; $('#stBgOn').checked = true; },
    stSSize: () => { item.size = v; out && (out.textContent = Math.round(v)); },
    stSRot: () => { item.rot = v; out && (out.textContent = `${Math.round(v)}°`); },
    stAVol: () => { item.vol = v; out && (out.textContent = pct(v)); },
    stFin: () => { item.fadeIn = v; out && (out.textContent = `${v.toFixed(1)} sn`); },
    stFout: () => { item.fadeOut = v; out && (out.textContent = `${v.toFixed(1)} sn`); }
  };
  if (map[t.id]) liveEdit(map[t.id]);
}
function syncSeg() { if (!playing) seekTo(T); else { const s = st.segs[curSeg], v = video(); if (s) { v.playbackRate = s.speed || 1; v.volume = clamp(s.mute ? 0 : (s.vol ?? 1), 0, 1); } } }

function onPropsClick(e) {
  const item = findSel();
  const q = e.target.closest('[data-st]'); if (q) { act(q.dataset.st); return; }
  if (e.target.closest('[data-st-reset]')) { removeStudio(); return; }
  const em = e.target.closest('[data-emoji]');
  if (em) {
    if (sel?.kind === 'sticker' && item) change(() => { item.emoji = em.dataset.emoji; panel = null; });
    else { const s = newSticker(T, total() || 2, em.dataset.emoji); change(() => { st.stickers.push(s); sel = { kind: 'sticker', id: s.id }; panel = null; comp.selected = s.id; }); }
    return;
  }
  const pt = e.target.closest('[data-ptab]'); if (pt) { panel = pt.dataset.ptab; renderProps(); return; }
  const chip = e.target.closest('[data-chips] button');
  if (chip && item) {
    const name = chip.parentElement.dataset.chips, v = chip.dataset.v;
    change(() => {
      if (name === 'speed') item.speed = +v;
      else if (name === 'trans') item.trans = v;
      else if (name === 'anim') item.anim = v;
      else if (name === 'preset') { const p = TEXT_PRESETS[v]; Object.assign(item, { preset: v, font: p.font, weight: p.weight, color: p.color, stroke: p.stroke, strokeW: p.strokeW || 0, bg: p.bg || 'none', glow: p.glow || null, shadow: !!p.shadow }); }
    });
    if (name === 'speed') syncSeg();
    if (name === 'trans' && v !== 'none') seekTo(Math.max(0, segStart(st, st.segs.indexOf(item)) - 0.6));
    if (name === 'anim') seekTo(item.t0);
    return;
  }
  const f = e.target.closest('[data-filter]'); if (f && item) { change(() => { item.filter = f.dataset.filter; }); return; }
  if (e.target.id === 'stFilterAll' && item) { change(() => st.segs.forEach(s => { s.filter = item.filter; s.bri = item.bri; s.con = item.con; s.sat = item.sat; })); D.snack('Filtre bütün parçalara uygulandı'); }
  if (e.target.id === 'stTransAll' && item) { change(() => st.segs.forEach((s, i) => { if (i) s.trans = item.trans; })); D.snack('Geçiş bütün parçalara uygulandı'); }
  if (e.target.id === 'stFull' && item) change(() => { item.t0 = 0; item.t1 = total(); });
  if (e.target.id === 'stCenter' && item) change(() => { item.x = 0.5; item.y = 0.5; });
  if (e.target.id === 'stEmojiChange') { panel = 'emoji'; renderProps(); }
}
function onPropsChange(e) {
  const item = findSel(); if (!item) return;
  const t = e.target;
  if (t.id === 'stMute') change(() => { item.mute = t.checked; }), syncSeg();
  else if (t.id === 'stFont') change(() => { item.font = t.value; item.weight = CAPTION_FONTS.find(f => f.id === t.value)?.weight || 800; });
  else if (t.id === 'stBgOn') change(() => { item.bg = t.checked ? $('#stBg').value : 'none'; });
  else if (t.type === 'range' || t.type === 'color' || t.tagName === 'TEXTAREA') liveEnd();
  if (t.tagName === 'TEXTAREA') renderTimeline();
}

async function addAudio(file) {
  if (!file) return;
  const id = uid();
  await D.storeMusic(id, file);
  const dur = await new Promise(r => { const a = new Audio(URL.createObjectURL(file)); a.onloadedmetadata = () => { r(a.duration); URL.revokeObjectURL(a.src); }; a.onerror = () => r(30); });
  const tot = total();
  const t0 = T >= tot - 0.5 ? 0 : T;
  const item = { id: uid(), mediaId: id, name: file.name.replace(/\.[^.]+$/, ''), t0, off: 0, dur: Math.max(0.5, Math.min(dur, tot - t0)), srcDur: dur, vol: 0.5, fadeIn: 0.5, fadeOut: 1 };
  change(() => { st.audios.push(item); sel = { kind: 'audio', id: item.id }; panel = null; });
}

function removeStudio() {
  if (!confirm('Stüdyo düzenlemesi (parçalar, hız, metin, çıkartma, eklenen sesler, filtre ve geçişler) kaldırılsın mı? Klip, Stüdyo\'ya girmeden önceki kesimine döner.')) return;
  const c = clip, before = JSON.stringify(c.studio);
  const first = c.studio.segs[0], last = c.studio.segs[c.studio.segs.length - 1];
  c.studio = null;
  if (first) { c.start = Math.min(first.a, last.a); c.end = Math.max(first.b, last.b); }
  c.touched = true; c._rev = (c._rev || 0) + 1; c.thumbRev = null; D.save();
  pause(); cancelAnimationFrame(raf); raf = 0;
  st = null; clip = null;
  D.onClose(c);
  D.snack('Stüdyo düzenlemesi kaldırıldı', { action: 'Geri al', onAction: () => { c.studio = JSON.parse(before); c._rev++; D.save(); D.reopen(c); } });
}

// ------------------------------------------------------------------ olaylar
function bind() {
  $('#stBack').addEventListener('click', closeStudio);
  $('#stPlay').addEventListener('click', toggle);
  $('#stUndo').addEventListener('click', () => undo());
  $('#stRedo').addEventListener('click', () => undo(true));
  $('#stExport').addEventListener('click', () => { pause(); D.exportClip(clip); });
  $('#stTools').addEventListener('click', e => { const b = e.target.closest('[data-st]'); if (b) act(b.dataset.st); });
  $('#stScroll').addEventListener('pointerdown', onTlDown);
  $('#stScroll').addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const sc = $('#stScroll'), x = e.clientX - sc.getBoundingClientRect().left, tAt = (sc.scrollLeft + x) / pps;
    pps = clamp(pps * (e.deltaY < 0 ? 1.15 : 0.87), 6, 400);
    $('#stZoom').value = zoomToSlider(pps);
    renderTimeline(); sc.scrollLeft = tAt * pps - x;
  }, { passive: false });
  $('#stZoom').addEventListener('input', e => { pps = sliderToZoom(+e.target.value); renderTimeline(); placePlayhead(true); });
  canvas().addEventListener('pointerdown', onStageDown);
  const props = $('#stProps');
  props.addEventListener('input', onPropsInput);
  props.addEventListener('change', onPropsChange);
  props.addEventListener('click', onPropsClick);
  props.addEventListener('focusout', e => { if (e.target.tagName === 'TEXTAREA') liveEnd(); });
  $('#stAudioIn').addEventListener('change', e => { addAudio(e.target.files[0]); e.target.value = ''; });
  addEventListener('resize', () => { if (st) renderTimeline(); });
  document.addEventListener('keydown', e => {
    if (!st || document.querySelector('dialog[open]')) return;
    const typing = /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox';
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === ' ' && !(e.target.tagName === 'BUTTON')) { e.preventDefault(); toggle(); }
    else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(e.shiftKey); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); undo(true); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); act('dup'); }
    else if (!mod && e.key.toLowerCase() === 's') { e.preventDefault(); act('split'); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); act('del'); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); if (playing) pause(); seekTo(T + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 1 / 30)); placePlayhead(true); }
    else if (e.key === 'Escape') { if (sel) select(null); else closeStudio(); }
    else if (e.key === 'Home') { seekTo(0); placePlayhead(true); }
  });
}
