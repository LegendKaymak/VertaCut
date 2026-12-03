// VertaCut Stüdyo — çok izli düzenleme modeli: video parçaları, metin, çıkartma, ses, filtre ve geçişler.
// Zaman iki türlüdür: kaynak zamanı (yayın videosundaki saniye) ve çıktı zamanı (klibin içindeki saniye).
import { roundRect } from './captions.js';
import { uid, clamp } from './util.js';

export const FILTERS = {
  none:    { label: 'Yok', css: '' },
  vivid:   { label: 'Canlı', css: 'saturate(1.35) contrast(1.08)' },
  cine:    { label: 'Sinematik', css: 'contrast(1.15) saturate(.85) brightness(.97)', tint: ['rgba(0,90,110,.10)', 'rgba(255,140,60,.07)'] },
  warm:    { label: 'Sıcak', css: 'sepia(.22) saturate(1.12) brightness(1.02)' },
  cool:    { label: 'Soğuk', css: 'saturate(.92) hue-rotate(-8deg)', tint: ['rgba(40,110,255,.10)'] },
  fade:    { label: 'Soluk', css: 'contrast(.86) brightness(1.08) saturate(.8)' },
  drama:   { label: 'Drama', css: 'contrast(1.35) saturate(1.1) brightness(.94)' },
  mono:    { label: 'Siyah beyaz', css: 'grayscale(1) contrast(1.1)' },
  retro:   { label: 'Retro', css: 'sepia(.45) contrast(1.05) saturate(1.2) hue-rotate(-12deg)' },
  neon:    { label: 'Neon', css: 'saturate(1.6) contrast(1.15) hue-rotate(8deg)' }
};

export const TRANSITIONS = {
  none:  { label: 'Yok' },
  fade:  { label: 'Kararma', dur: 0.4 },
  flash: { label: 'Flaş', dur: 0.25 },
  zoom:  { label: 'Zoom', dur: 0.35 },
  slide: { label: 'Kaydır', dur: 0.35 },
  whip:  { label: 'Savur', dur: 0.3 },
  shake: { label: 'Sarsıntı', dur: 0.35 },
  glitch:{ label: 'Glitch', dur: 0.3 }
};

export const TEXT_PRESETS = {
  bold:    { label: 'Kalın', font: 'Anton', color: '#FFFFFF', stroke: '#000000', strokeW: 8, bg: 'none' },
  box:     { label: 'Kutulu', font: 'Montserrat', weight: 800, color: '#111111', bg: '#FFFFFF', strokeW: 0 },
  neon:    { label: 'Neon', font: 'Bricolage Grotesque', weight: 800, color: '#FF3D8B', glow: '#FF3D8B', strokeW: 0, bg: 'none' },
  comic:   { label: 'Çizgi roman', font: 'Bangers', color: '#FFE14D', stroke: '#000000', strokeW: 9, bg: 'none' },
  clean:   { label: 'Sade', font: 'Allo', weight: 700, color: '#FFFFFF', shadow: true, strokeW: 0, bg: 'none' },
  tag:     { label: 'Etiket', font: 'Archivo Black', color: '#FFFFFF', bg: '#FF2D6F', strokeW: 0 },
  mono:    { label: 'Daktilo', font: 'Rubik Mono One', color: '#FFFFFF', stroke: '#000000', strokeW: 6, bg: 'none' }
};
export const TEXT_ANIMS = { pop: 'Zıpla', fade: 'Belir', slide: 'Kay', type: 'Daktilo', bounce: 'Sek', none: 'Yok' };
export const PLACEHOLDER = 'Metin girin';
export const STICKERS = ['😂', '💀', '🔥', '😱', '🤯', '😭', '👀', '💯', '❤️', '👏', '🙏', '😎', '🤡', '🥶', '⚡', '🎯', '🏆', '💥', '✨', '❗', '❓', '🚨', '⬆️', '➡️', '👇', '🎮', '🕹️', '💸', '🍿', '🤝'];

/** Mevcut klip aralıklarından Stüdyo düzenlemesi başlatır */
export function initStudio(ranges) {
  return {
    on: true,
    segs: ranges.map(([a, b]) => ({ id: uid(), a, b, speed: 1, vol: 1, filter: 'none', bri: 1, con: 1, sat: 1, trans: 'none' })),
    texts: [], stickers: [], audios: []
  };
}

export const segOut = s => (s.b - s.a) / (s.speed || 1);
export const studioTotal = st => st.segs.reduce((a, s) => a + segOut(s), 0);

/** Oynatıcı ve dışa aktarma için aralıklar: [a, b, hız, ses] */
export function studioRanges(st) {
  const out = st.segs.filter(s => s.b - s.a > 0.05).map(s => { const r = [s.a, s.b, s.speed || 1, s.mute ? 0 : (s.vol ?? 1)]; r.id = s.id; return r; });
  out.studio = true;
  return out;
}

/** Çıktı zamanı → { i: parça, src: kaynak zamanı, local: parça içi çıktı zamanı } */
export function mapOut(st, t) {
  let acc = 0;
  const segs = st.segs;
  for (let i = 0; i < segs.length; i++) {
    const d = segOut(segs[i]);
    if (t < acc + d || i === segs.length - 1) {
      const local = clamp(t - acc, 0, d);
      return { i, src: segs[i].a + local * (segs[i].speed || 1), local, start: acc };
    }
    acc += d;
  }
  return { i: 0, src: segs[0]?.a ?? 0, local: 0, start: 0 };
}
/** Parça başlangıcının çıktı zamanı */
export function segStart(st, i) { let acc = 0; for (let k = 0; k < i; k++) acc += segOut(st.segs[k]); return acc; }

/** Oynatıcıda parçayı ikiye böler (çıktı zamanında) */
export function splitAt(st, t) {
  const m = mapOut(st, t), s = st.segs[m.i];
  if (!s || m.src - s.a < 0.1 || s.b - m.src < 0.1) return null;
  const right = { ...s, id: uid(), a: m.src, trans: 'none' };
  s.b = m.src;
  st.segs.splice(m.i + 1, 0, right);
  return right;
}

const ease = p => 1 - Math.pow(1 - clamp(p, 0, 1), 3);
const easeBack = p => { p = clamp(p, 0, 1); const c = 1.7; return 1 + (c + 1) * Math.pow(p - 1, 3) + c * Math.pow(p - 1, 2); };

/**
 * Video katmanına filtre ve geçiş uygular (altyazı ve kancadan önce çağrılır).
 * Tuvali kendi üstüne filtreyle çizer; böylece düzen kodu değişmeden her düzende çalışır.
 */
export function applyVideoFx(ctx, st, t, W, H) {
  const m = mapOut(st, t), s = st.segs[m.i];
  if (!s) return;
  const F = FILTERS[s.filter] || FILTERS.none;
  const adj = (s.bri ?? 1) !== 1 || (s.con ?? 1) !== 1 || (s.sat ?? 1) !== 1;
  const canvas = ctx.canvas;
  if (F.css || adj) {
    ctx.save();
    ctx.filter = [F.css, adj ? `brightness(${s.bri ?? 1}) contrast(${s.con ?? 1}) saturate(${s.sat ?? 1})` : ''].filter(Boolean).join(' ');
    ctx.drawImage(canvas, 0, 0);
    ctx.restore();
  }
  if (F.tint) {
    ctx.save(); ctx.globalCompositeOperation = 'soft-light';
    F.tint.forEach((c, i) => {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(i ? 1 : 0, c); g.addColorStop(i ? 0 : 1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    });
    ctx.restore();
  }
  // geçiş: parçanın ilk anlarında (önceki parçadan bu parçaya)
  const T = TRANSITIONS[s.trans];
  if (!T?.dur || m.i === 0 || m.local > T.dur) return;
  const p = m.local / T.dur, k = W / 1080;
  ctx.save();
  switch (s.trans) {
    case 'fade': ctx.fillStyle = `rgba(0,0,0,${1 - ease(p)})`; ctx.fillRect(0, 0, W, H); break;
    case 'flash': ctx.fillStyle = `rgba(255,255,255,${(1 - p) * 0.9})`; ctx.fillRect(0, 0, W, H); break;
    case 'zoom': { const z = 1 + 0.35 * (1 - ease(p)); ctx.translate(W / 2, H / 2); ctx.scale(z, z); ctx.translate(-W / 2, -H / 2); ctx.drawImage(canvas, 0, 0); break; }
    case 'slide': {
      const x = W * (1 - ease(p));
      const tmp = snapshot(canvas);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.drawImage(tmp, x, 0);
      break;
    }
    case 'whip': {
      const tmp = snapshot(canvas), a = 1 - ease(p);
      for (let i = 1; i <= 5; i++) { ctx.globalAlpha = 0.22 * a; ctx.drawImage(tmp, i * 28 * k * a, 0); ctx.drawImage(tmp, -i * 28 * k * a, 0); }
      break;
    }
    case 'shake': {
      const a = (1 - p) * 26 * k, tmp = snapshot(canvas);
      ctx.drawImage(tmp, Math.sin(p * 60) * a, Math.cos(p * 47) * a * 0.6);
      break;
    }
    case 'glitch': {
      const tmp = snapshot(canvas), a = 1 - p;
      for (let i = 0; i < 9; i++) {
        const y = ((i * 97 + Math.floor(p * 30) * 41) % 100) / 100 * H, h = (0.02 + (i % 3) * 0.02) * H;
        ctx.drawImage(tmp, 0, y, W, h, ((i % 2 ? 1 : -1) * 60 * k * a), y, W, h);
      }
      ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = 0.35 * a; ctx.drawImage(tmp, 10 * k * a, 0);
      break;
    }
  }
  ctx.restore();
}
let snapCanvas = null;
function snapshot(c) {
  snapCanvas ||= document.createElement('canvas');
  if (snapCanvas.width !== c.width || snapCanvas.height !== c.height) { snapCanvas.width = c.width; snapCanvas.height = c.height; }
  const g = snapCanvas.getContext('2d'); g.clearRect(0, 0, c.width, c.height); g.drawImage(c, 0, 0);
  return snapCanvas;
}

/** Metin katmanının ölçüleri (tıklama ve sürükleme için de kullanılır) */
export function textBox(ctx, x, W, H) {
  const k = W / 1080, size = (x.size || 84) * k;
  ctx.save();
  ctx.font = `${x.weight || 800} ${size}px "${x.font || 'Anton'}", "Allo", system-ui, sans-serif`;
  const lines = String(x.text || PLACEHOLDER).split('\n');
  const w = Math.max(...lines.map(l => ctx.measureText(l).width), size * 0.5);
  ctx.restore();
  const lh = size * 1.12, h = lh * lines.length;
  const pad = x.bg && x.bg !== 'none' ? size * 0.32 : size * 0.12;
  return { cx: x.x * W, cy: x.y * H, w: w + pad * 2, h: h + pad * 2, size, lh, lines, pad };
}

const STILL = { scale: 1, alpha: 1, dy: 0, chars: Infinity };
function animState(item, t) {
  const age = t - item.t0, left = item.t1 - t, a = item.anim || 'pop';
  let scale = 1, alpha = 1, dy = 0, chars = Infinity;
  const inP = clamp(age / 0.35, 0, 1);
  if (a === 'pop') scale = 0.4 + 0.6 * easeBack(inP);
  else if (a === 'fade') alpha = ease(inP);
  else if (a === 'slide') { dy = (1 - ease(inP)) * 0.06; alpha = ease(inP); }
  else if (a === 'bounce') scale = 1 + Math.sin(Math.min(age, 0.6) / 0.6 * Math.PI * 3) * 0.12 * (1 - Math.min(1, age / 0.6));
  else if (a === 'type') chars = Math.floor(age * 22);
  if (left < 0.2) alpha *= clamp(left / 0.2, 0, 1);
  return { scale, alpha, dy, chars };
}

/** Metin ve çıkartma katmanlarını çizer (her şeyin üstünde) */
export function drawOverlays(ctx, st, t, W, H, opts = {}) {
  const k = W / 1080;
  for (const x of st.texts) {
    if (t < x.t0 || t >= x.t1) continue;
    // boş metin yalnızca Stüdyo önizlemesinde soluk yer tutucu olarak görünür, dışa aktarmada çizilmez
    const empty = !String(x.text || '').trim();
    if (empty && !opts.preview) continue;
    // duraklatılmış önizlemede seçili katman animasyonsuz, tam boyutta gösterilir
    const an = opts.still && opts.selected === x.id ? STILL : animState(x, t), b = textBox(ctx, x, W, H);
    ctx.save();
    ctx.globalAlpha = an.alpha * (empty ? 0.45 : 1);
    ctx.translate(b.cx, b.cy + an.dy * H);
    ctx.rotate((x.rot || 0) * Math.PI / 180);
    ctx.scale(an.scale, an.scale);
    ctx.font = `${x.weight || 800} ${b.size}px "${x.font || 'Anton'}", "Allo", system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    if (x.bg && x.bg !== 'none') {
      ctx.fillStyle = x.bg; roundRect(ctx, -b.w / 2, -b.h / 2, b.w, b.h, b.size * 0.28); ctx.fill();
    }
    let remain = an.chars;
    b.lines.forEach((ln, i) => {
      const txt = remain === Infinity ? ln : ln.slice(0, Math.max(0, remain));
      if (remain !== Infinity) remain -= ln.length;
      const y = -((b.lines.length - 1) * b.lh) / 2 + i * b.lh;
      if (x.shadow) { ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = 18 * k; ctx.shadowOffsetY = 4 * k; }
      if (x.glow) { ctx.shadowColor = x.glow; ctx.shadowBlur = 34 * k; }
      if (x.strokeW) { ctx.lineWidth = x.strokeW * k * 2; ctx.strokeStyle = x.stroke || '#000'; ctx.strokeText(txt, 0, y); }
      ctx.fillStyle = x.color || '#fff'; ctx.fillText(txt, 0, y);
      ctx.shadowColor = 'transparent';
    });
    ctx.restore();
    if (opts.selected === x.id) selBox(ctx, b.cx, b.cy, b.w * an.scale, b.h * an.scale, x.rot, k);
  }
  for (const s of st.stickers) {
    if (t < s.t0 || t >= s.t1) continue;
    const an = opts.still && opts.selected === s.id ? STILL : animState(s, t), size = (s.size || 180) * k;
    ctx.save();
    ctx.globalAlpha = an.alpha;
    ctx.translate(s.x * W, s.y * H + an.dy * H);
    ctx.rotate((s.rot || 0) * Math.PI / 180);
    ctx.scale(an.scale, an.scale);
    ctx.font = `${size}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 16 * k; ctx.shadowOffsetY = 6 * k;
    ctx.fillText(s.emoji, 0, size * 0.06);
    ctx.restore();
    if (opts.selected === s.id) selBox(ctx, s.x * W, s.y * H, size * 1.15 * an.scale, size * 1.15 * an.scale, s.rot, k);
  }
}
function selBox(ctx, cx, cy, w, h, rot, k) {
  ctx.save();
  ctx.translate(cx, cy); ctx.rotate((rot || 0) * Math.PI / 180);
  ctx.setLineDash([10 * k, 8 * k]); ctx.lineWidth = 3 * k; ctx.strokeStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6 * k;
  ctx.strokeRect(-w / 2 - 8 * k, -h / 2 - 8 * k, w + 16 * k, h + 16 * k);
  ctx.restore();
}

/** Önizlemede tıklanan noktadaki en üst katman */
export function hitOverlay(ctx, st, t, W, H, px, py) {
  const k = W / 1080;
  for (let i = st.stickers.length - 1; i >= 0; i--) {
    const s = st.stickers[i]; if (t < s.t0 || t >= s.t1) continue;
    const r = (s.size || 180) * k * 0.6;
    if (Math.abs(px - s.x * W) < r && Math.abs(py - s.y * H) < r) return { kind: 'sticker', item: s };
  }
  for (let i = st.texts.length - 1; i >= 0; i--) {
    const x = st.texts[i]; if (t < x.t0 || t >= x.t1) continue;
    const b = textBox(ctx, x, W, H);
    if (Math.abs(px - b.cx) < b.w / 2 + 10 && Math.abs(py - b.cy) < b.h / 2 + 10) return { kind: 'text', item: x };
  }
  return null;
}

/** Ses izi öğesinin çıktı zamanı t'deki ses düzeyi (giriş/çıkış yumuşatma dahil) */
export function audioGain(a, t) {
  if (t < a.t0 || t >= a.t0 + a.dur) return 0;
  let g = a.vol ?? 0.8;
  if (a.fadeIn && t - a.t0 < a.fadeIn) g *= (t - a.t0) / a.fadeIn;
  const left = a.t0 + a.dur - t;
  if (a.fadeOut && left < a.fadeOut) g *= left / a.fadeOut;
  return g;
}

export const newText = (t, total, preset = 'bold') => ({ id: uid(), kind: 'text', t0: t, t1: Math.min(total, t + 3), text: '', x: 0.5, y: 0.42, size: 96, rot: 0, anim: 'pop', preset, ...TEXT_PRESETS[preset] });
export const newSticker = (t, total, emoji) => ({ id: uid(), kind: 'sticker', t0: t, t1: Math.min(total, t + 2), emoji, x: 0.72, y: 0.3, size: 200, rot: -8, anim: 'pop' });
