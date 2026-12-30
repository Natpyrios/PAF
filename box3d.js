// 3D case viewer — the "Okładki 3D po kliknięciu" setting. Loaded lazily by
// script.js (dynamic import) so three.js is only downloaded by visitors who
// turned the option on. Shows a DVD / Blu-ray / VHS case: cover on the front,
// a generated sleeve with the entry's details on the back, title on the spine.
//
// The model is two meshes, built the way the real object is: a plastic body
// (rounded edges, the seam between the two halves, a finger slot on the
// opening side) and one printed insert that wraps back -> spine -> front
// under the clear sleeve, as a single sheet of paper does.
import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js';

// Real-world case sizes in millimetres.
//   r       radius of the edges where the faces meet the sides (the spine folds)
//   rc      radius of the four corners, seen from the front
//   groove  depth of the seam between the lid and the tray (0 = one-piece box)
//   slot    depth of the finger slot on the opening side (0 = none)
//   mSide / mTop / mBottom   bare plastic left around the printed insert: at the
//           opening edge, above it (wide on Blu-ray: its top band) and below it
const FORMATS = {
  dvd:    { w: 135, h: 190, d: 14, r: 2.2, rc: 3.2, groove: 0.5, slot: 1.3, mSide: 5,   mTop: 3.5, mBottom: 3.5, body: '#1a1b1f', gloss: true  },
  bluray: { w: 128, h: 171, d: 13, r: 2.2, rc: 3.6, groove: 0.5, slot: 1.3, mSide: 4.5, mTop: 12,  mBottom: 3.5, body: '#0b57b8', gloss: true  },
  // A laminated cardboard slipcase: soft folds instead of moulded edges, no
  // seam, printed almost to the edge. `worn` rubs the print off the folds and
  // corners, down to the grey board underneath (`body`).
  vhs:    { w: 105, h: 187, d: 25, r: 1.6, rc: 1.8, groove: 0,   slot: 0,   mSide: 1.6, mTop: 1.6, mBottom: 1.6, body: '#c9c3b6', gloss: false, worn: true },
};
const MM = 0.01;             // millimetres -> scene units
const TEX_H = 1448;          // insert texture height in px; widths follow its real proportions
const FONT = '-apple-system, "Segoe UI", Roboto, sans-serif';
const AGE_COLORS = { 3: '#34d399', 7: '#38bdf8', 12: '#facc15', 16: '#fb923c', 18: '#f87171' };
// The site logo (same file as the top bar), printed in white on the back of
// the sleeve. imgur serves it with CORS headers, which is what lets a canvas
// that contains it still be uploaded as a WebGL texture.
const LOGO_URL = 'https://i.imgur.com/RBkZCAb.png';
let logoPromise = null;

// VHS for anything released before 1999. Otherwise a black DVD case, except
// for the blue Blu-ray one when the file is disc quality: 1080p or better
// ("1080p", "2160p", "4K", "UHD", …) AND more than BLURAY_MIN_GB per episode —
// a high-bitrate rip, not a small re-encode. The sheet's size is the whole
// folder, hence the division by the episode count. Unknown quality stays black.
const BLURAY_MIN_GB = 10;
function formatFor(d) {
  if (d.year && d.year < 1999) return 'vhs';
  const q = String(d.quality || '');
  const hd = (parseInt(q, 10) || 0) >= 1080 || /\b[24]k\b|uhd/i.test(q);
  const gb = parseFloat(String(d.fileSize || '').replace(',', '.')) || 0;   // "11,55"
  const perEpisode = gb / (parseInt(d.episodes, 10) || 1);
  return hd && perEpisode > BLURAY_MIN_GB ? 'bluray' : 'dvd';
}

function loadImage(url, crossOrigin) {
  return new Promise(function (resolve, reject) {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = 'anonymous';
    img.onload = function () { resolve(img); };
    img.onerror = reject;
    img.src = url;
  });
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return c;
}

// object-fit: cover
function drawCover(ctx, img, x, y, w, h) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s, sh = h / s;
  ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, x, y, w, h);
}

// Word-wrap honouring the "\n" in the text. Returns the lines.
function wrap(ctx, text, maxW) {
  const lines = [];
  String(text).split('\n').forEach(function (para) {
    let line = '';
    para.split(/\s+/).forEach(function (word) {
      const next = line ? line + ' ' + word : word;
      if (line && ctx.measureText(next).width > maxW) { lines.push(line); line = word; }
      else line = next;
    });
    lines.push(line);
  });
  return lines;
}

// Cut `lines` to `max`, ending the last kept line with an ellipsis.
function clampLines(lines, max) {
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, Math.max(1, max));
  kept[kept.length - 1] = kept[kept.length - 1].replace(/[\s.,;:]*$/, '') + '…';
  return kept;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// Age-rating sticker for the bottom-right corner of the front: a small round
// label in the same colour the site uses for that age.
// `bottom` is the y of the edge it sits above.
function drawAgeSticker(ctx, age, W, bottom) {
  const r = W * 0.051, cx = W - r - W * 0.04, cy = bottom - r - W * 0.04;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = r * 0.35;
  ctx.shadowOffsetY = r * 0.08;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.88, 0, Math.PI * 2);
  ctx.fillStyle = AGE_COLORS[age] || '#cbd5e1';
  ctx.fill();
  ctx.fillStyle = '#0b0f1a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 ' + Math.round(r * 0.82) + 'px ' + FONT;
  ctx.fillText('+' + age, 0, r * 0.04, r * 1.5);
  ctx.restore();
}

function frontCanvas(fmt, d, img, W, H) {
  const c = makeCanvas(W, H), ctx = c.getContext('2d');
  const top = 0;
  // A VHS sleeve is much narrower than a poster, so cropping to fill would cut
  // the sides off. Show the whole poster at full width instead and give the
  // leftover strip at the bottom to the title, like a rental-store sleeve.
  const posterH = Math.round(W * img.height / img.width);
  const strip = H - top - posterH;
  if (fmt !== FORMATS.vhs || strip < H * 0.06) {
    drawCover(ctx, img, 0, top, W, H - top);
    if (d.age != null) drawAgeSticker(ctx, d.age, W, H);
    return c;
  }
  ctx.drawImage(img, 0, top, W, posterH);
  ctx.fillStyle = '#0c0c0d';
  ctx.fillRect(0, top + posterH, W, strip);
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, top + posterH, W, Math.max(2, Math.round(H * 0.003)));
  const pad = W * 0.07, name = d.name.toUpperCase();
  let size = Math.round(strip * 0.34), lines;
  do {
    ctx.font = '800 ' + size + 'px ' + FONT;
    lines = wrap(ctx, name, W - pad * 2);
    size -= 2;
  } while (size > strip * 0.14 && (lines.length > 2 || lines.some(function (l) { return ctx.measureText(l).width > W - pad * 2; })));
  lines = clampLines(lines, 2);
  const lh = (size + 2) * 1.15;
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach(function (line, i) {
    ctx.fillText(line, W / 2, top + posterH + strip / 2 + (i - (lines.length - 1) / 2) * lh, W - pad * 2);
  });
  // On a VHS sleeve the corner of the poster, not of the title strip below it.
  if (d.age != null) drawAgeSticker(ctx, d.age, W, top + posterH);
  return c;
}

function spineCanvas(d, w, h) {
  const c = makeCanvas(w, h), ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, w, 0);
  g.addColorStop(0, '#0a0d16'); g.addColorStop(0.5, '#161c2c'); g.addColorStop(1, '#0a0d16');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const pad = w * 0.5, len = h - pad * 2;
  // Text runs top-to-bottom, the way a case on a shelf is read.
  ctx.translate(w / 2, pad);
  ctx.rotate(Math.PI / 2);
  ctx.textBaseline = 'middle';
  const year = d.yearText ? d.yearText : '';
  ctx.font = '500 ' + Math.round(w * 0.3) + 'px ' + FONT;
  const yearW = year ? ctx.measureText(year).width + w * 0.4 : 0;
  let size = Math.round(w * 0.44);
  do { ctx.font = '700 ' + size + 'px ' + FONT; size -= 2; }
  while (size > w * 0.24 && ctx.measureText(d.name).width > len - yearW);
  let name = d.name;
  while (name.length > 4 && ctx.measureText(name).width > len - yearW) name = name.slice(0, -2).trimEnd() + '…';
  ctx.fillStyle = '#f1f5f9';
  ctx.fillText(name, 0, 0);
  if (year) {
    ctx.font = '500 ' + Math.round(w * 0.3) + 'px ' + FONT;
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'right';
    ctx.fillText(year, len, 0);
  }
  return c;
}

// The back of the sleeve: everything the detail modal shows, laid out like the
// back of a retail case (title, rating, tags, synopsis, spec table, barcode).
function backCanvas(d, img, logo, W, H) {
  const c = makeCanvas(W, H), ctx = c.getContext('2d');
  const u = W / 1000;                       // design unit: the layout is drawn 1000 wide
  const px = function (n) { return Math.round(n * u); };
  const font = function (weight, size) { ctx.font = weight + ' ' + px(size) + 'px ' + FONT; };

  // Backdrop: the cover itself, blown up, blurred and darkened, so every case
  // gets its own colours. Browsers without canvas filters just get it darker.
  ctx.fillStyle = '#0b0f1a';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.filter = 'blur(' + px(46) + 'px) saturate(1.3)';
  ctx.globalAlpha = 0.55;
  drawCover(ctx, img, -px(80), -px(80), W + px(160), H + px(160));
  ctx.restore();
  const shade = ctx.createLinearGradient(0, 0, 0, H);
  shade.addColorStop(0, 'rgba(6, 8, 15, 0.5)');
  shade.addColorStop(1, 'rgba(6, 8, 15, 0.86)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, W, H);

  const pad = px(64), innerW = W - pad * 2;
  let y = pad;
  ctx.textBaseline = 'top';

  // Title
  font(700, 64);
  ctx.fillStyle = '#f8fafc';
  clampLines(wrap(ctx, d.title, innerW), 3).forEach(function (line) {
    ctx.fillText(line, pad, y);
    y += px(78);
  });
  y += px(8);

  // Rating
  font(400, 50);
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = i < d.rating ? '#fbbf24' : '#475569';
    ctx.fillText(i < d.rating ? '★' : '☆', pad + i * px(56), y);
  }
  y += px(76);

  // Tag / type / age chips
  font(600, 27);
  let x = pad;
  d.chips.forEach(function (chip) {
    const color = chip.age != null ? (AGE_COLORS[chip.age] || '#cbd5e1') : '#5eead4';
    const w = ctx.measureText(chip.text).width + px(36);
    if (x + w > pad + innerW) { x = pad; y += px(58); }
    roundRect(ctx, x, y, w, px(48), px(24));
    ctx.globalAlpha = 0.14; ctx.fillStyle = color; ctx.fill();
    ctx.globalAlpha = 0.5;  ctx.strokeStyle = color; ctx.lineWidth = px(2); ctx.stroke();
    ctx.globalAlpha = 1;    ctx.fillStyle = color;
    ctx.fillText(chip.text, x + px(18), y + px(10));
    x += w + px(10);
  });
  if (d.chips.length) y += px(78);

  // Bottom strip: barcode + site name.
  const stripH = px(96), stripY = H - pad - stripH;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(pad, stripY, px(250), stripH);
  ctx.fillStyle = '#0b0f1a';
  let seed = 0;
  for (let i = 0; i < d.title.length; i++) seed = (seed * 31 + d.title.charCodeAt(i)) >>> 0;
  for (let bx = pad + px(14); bx < pad + px(236);) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const bw = px(2 + (seed >>> 28) % 4);
    ctx.fillRect(bx, stripY + px(10), bw, stripH - px(20));
    bx += bw + px(2 + (seed >>> 24) % 4);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  font(800, 46);
  ctx.fillStyle = '#5eead4';
  ctx.fillText('PAF', W - pad, stripY + stripH / 2);
  if (logo) {
    // Recolour to white: keep the logo's alpha, replace every pixel's colour.
    const lw = Math.round(stripH * logo.width / logo.height);
    const tint = makeCanvas(lw, stripH), tctx = tint.getContext('2d');
    tctx.drawImage(logo, 0, 0, lw, stripH);
    tctx.globalCompositeOperation = 'source-in';
    tctx.fillStyle = '#f8fafc';
    tctx.fillRect(0, 0, lw, stripH);
    ctx.drawImage(tint, W - pad - ctx.measureText('PAF').width - px(22) - lw, stripY);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';

  // Spec table (the modal's Długość / Odcinki / Język / … grid), above the strip.
  const labelW = px(180);
  font(500, 29);
  const rows = d.meta.map(function (m) {
    return { label: m[0], lines: clampLines(wrap(ctx, m[1], innerW - labelW - px(48)), 2) };
  });
  const rowH = function (r) { return r.lines.length * px(38) + px(20); };
  const tableH = rows.reduce(function (sum, r) { return sum + rowH(r); }, 0);
  const tableY = stripY - px(28) - tableH;
  if (rows.length) {
    roundRect(ctx, pad, tableY, innerW, tableH, px(14));
    ctx.fillStyle = 'rgba(6, 8, 15, 0.55)'; ctx.fill();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'; ctx.lineWidth = px(2); ctx.stroke();
    let ry = tableY;
    rows.forEach(function (r, i) {
      if (i) {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
        ctx.fillRect(pad + px(20), ry, innerW - px(40), px(1.5));
      }
      font(700, 19);
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(r.label.toUpperCase(), pad + px(24), ry + px(18));
      font(500, 29);
      ctx.fillStyle = '#e2e8f0';
      r.lines.forEach(function (line, li) { ctx.fillText(line, pad + px(24) + labelW, ry + px(10) + li * px(38)); });
      ry += rowH(r);
    });
  }

  // Synopsis fills whatever is left; the type shrinks before the text is cut.
  const room = (rows.length ? tableY : stripY) - px(30) - y;
  if (d.opis && room > px(60)) {
    let size = 39, lines, lh;
    do {
      size -= 1;
      font(400, size);
      lh = px(size * 1.5);
      lines = wrap(ctx, d.opis, innerW);
    } while (size > 22 && lines.length * lh > room);
    ctx.fillStyle = '#dbe4ef';
    clampLines(lines, Math.floor(room / lh)).forEach(function (line, i) { ctx.fillText(line, pad, y + i * lh); });
  }
  return c;
}

// The whole insert as one image, left to right: back | spine | front — the
// order the sheet is wrapped around the case in insertGeometry().
function insertCanvas(f, d, img, logo) {
  const scale = TEX_H / (f.h - f.mTop - f.mBottom);
  const faceW = Math.round((f.w - f.mSide - f.r) * scale);
  const spineW = Math.round((f.d - 2 * f.r + Math.PI * f.r) * scale);
  const c = makeCanvas(faceW * 2 + spineW, TEX_H), ctx = c.getContext('2d');
  ctx.drawImage(backCanvas(d, img, logo, faceW, TEX_H), 0, 0);
  ctx.drawImage(spineCanvas(d, spineW, TEX_H), faceW, 0);
  ctx.drawImage(frontCanvas(f, d, img, faceW, TEX_H), faceW + spineW, 0);
  if (f.worn) wearPaper(ctx, c.width, TEX_H, [faceW + Math.PI * f.r / 4 * scale, faceW + spineW - Math.PI * f.r / 4 * scale], d.title);
  return c;
}

// Makes a printed sheet read as old laminated cardboard: a fine grain over the
// whole print, and scuffs where the ink has cracked — along the two spine
// folds (`folds`, x in px) and the top and bottom edges. Seeded from the title,
// so a given case always wears the same way.
function wearPaper(ctx, W, H, folds, seedText) {
  let seed = 7;
  for (let i = 0; i < seedText.length; i++) seed = (seed * 31 + seedText.charCodeAt(i)) >>> 0;
  const rnd = function () { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

  const grain = makeCanvas(160, 160), gctx = grain.getContext('2d');
  const noise = gctx.createImageData(160, 160);
  for (let i = 0; i < noise.data.length; i += 4) {
    const v = 255 * rnd();
    noise.data[i] = noise.data[i + 1] = noise.data[i + 2] = v;
    noise.data[i + 3] = 255;
  }
  gctx.putImageData(noise, 0, 0);
  ctx.save();
  ctx.globalAlpha = 0.07;
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = ctx.createPattern(grain, 'repeat');
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  ctx.fillStyle = '#e9e4d8';
  const scuff = function (x, y, w, h) {
    ctx.globalAlpha = 0.1 + 0.4 * rnd() * rnd();
    ctx.fillRect(x, y, w, h);
  };
  folds.forEach(function (fx) {            // short vertical cracks, denser toward the ends of the fold
    for (let i = 0; i < 260; i++) {
      const t = rnd(), y = (rnd() < 0.5 ? t * t : 1 - t * t) * H;
      scuff(fx + (rnd() - 0.5) * 7, y, 1 + rnd() * 2.5, 4 + rnd() * 30);
    }
  });
  [0, H].forEach(function (ey) {           // top and bottom edges
    for (let i = 0; i < 420; i++) scuff(rnd() * W, ey + (ey ? -1 : 1) * rnd() * rnd() * 9 - (ey ? 2 : 0), 3 + rnd() * 26, 1 + rnd() * 2.5);
  });
  ctx.globalAlpha = 1;
}

// Where the seam and the finger slot sit, in mm. The slot is the long, shallow
// recess in the side wall of a DVD case: a flat-bottomed groove with rounded
// ends, in the wider (front) half, a third of the case's height. In the
// (y, z) plane of the side wall it is a stadium: every point within `R` of
// the segment y = -L..L at z = zc, with the last `ramp` mm sloping up to the
// surface.
const SLOT_H = 62;
function seamAndSlot(f) {
  const seamZ = -f.d * 0.2;                      // the seam sits toward the back
  const zLo = seamZ + f.groove + 1.1, zHi = f.d / 2 - f.r - 0.6;
  const R = (zHi - zLo) / 2;
  return { seamZ: seamZ, zLo: zLo, zHi: zHi, zc: (zLo + zHi) / 2, R: R, ramp: 0.6, L: SLOT_H / 2 - R };
}

// Closed outline of the case seen from the front, counter-clockwise, each
// point with its outward normal. The opening (right) edge gets extra points,
// packed around the two rounded ends of the finger slot so they come out
// round; the other edges are single spans.
function caseOutline(f) {
  const pts = [];
  const x = f.w / 2 - f.rc, y = f.h / 2 - f.rc;
  [[x, y], [-x, y], [-x, -y], [x, -y]].forEach(function (c, q) {
    for (let j = 0; j <= 8; j++) {
      const a = (q + j / 8) * Math.PI / 2, nx = Math.cos(a), ny = Math.sin(a);
      pts.push({ x: c[0] + f.rc * nx, y: c[1] + f.rc * ny, nx: nx, ny: ny, opening: false, corner: Math.sin(j / 8 * Math.PI) });
    }
  });
  const ys = [];
  if (f.slot) {
    const sl = seamAndSlot(f);
    for (let i = 1; i < 10; i++) ys.push(-y + 2 * y * i / 10);
    [-1, 1].forEach(function (end) {
      for (let k = 0; k <= 8; k++) ys.push(end * (sl.L - 0.3 + (sl.R + 0.6) * k / 8));
    });
    ys.sort(function (a, b) { return a - b; });
  }
  ys.forEach(function (v, i) {
    if (i && v - ys[i - 1] < 0.05) return;   // a coarse point landing on a fine one
    pts.push({ x: f.w / 2, y: v, nx: 1, ny: 0, opening: true, corner: 0 });
  });
  return pts;
}

// The plastic body: the outline above, swept from the back face to the front
// face through a stack of rings. Each ring pulls the outline inward by some
// amount, and that is what shapes everything:
//   - a quarter-circle of rings at each face rounds the edges (the spine folds
//     included), radius f.r;
//   - one ring pulled in by f.groove is the seam where lid and tray meet. It
//     fades out on the spine side: there the two halves are one piece, hinged;
//   - on the opening edge, the rings that cross the finger slot are pulled in
//     by f.slot inside its stadium outline (see seamAndSlot).
function bodyGeometry(f) {
  const out = caseOutline(f), n = out.length;
  const sl = seamAndSlot(f), seamZ = sl.seamZ;
  const rings = [];                      // { z, inset, groove }
  const STEPS = 6, FILL = 6;
  const fill = function (z0, z1) {       // evenly spaced plain rings, ends excluded
    for (let k = 1; k <= FILL; k++) rings.push({ z: z0 + (z1 - z0) * k / (FILL + 1), inset: 0, groove: 0 });
  };
  for (let i = 0; i <= STEPS; i++) {
    const a = i / STEPS * Math.PI / 2;
    rings.push({ z: -f.d / 2 + f.r * (1 - Math.cos(a)), inset: f.r * (1 - Math.sin(a)), groove: 0, edge: Math.sin(2 * a) });
  }
  fill(-f.d / 2 + f.r, seamZ - f.groove);
  if (f.groove) rings.push({ z: seamZ - f.groove, inset: 0, groove: 0 });
  rings.push({ z: seamZ, inset: 0, groove: f.groove });
  if (f.groove) rings.push({ z: seamZ + f.groove, inset: 0, groove: 0 });
  if (f.slot) {
    // Rings exactly on the slot's edges and floor, so its walls stay crisp.
    [sl.zLo, sl.zLo + sl.ramp, sl.zc - sl.R / 2, sl.zc, sl.zc + sl.R / 2, sl.zHi - sl.ramp, sl.zHi].forEach(function (z) {
      rings.push({ z: z, inset: 0, groove: 0 });
    });
  } else {
    fill(seamZ + f.groove, f.d / 2 - f.r);
  }
  for (let i = STEPS; i >= 0; i--) {
    const a = i / STEPS * Math.PI / 2;
    rings.push({ z: f.d / 2 - f.r * (1 - Math.cos(a)), inset: f.r * (1 - Math.sin(a)), groove: 0, edge: Math.sin(2 * a) });
  }

  const pos = [], col = [], idx = [];
  rings.forEach(function (ring, k) {
    out.forEach(function (p, i) {
      const onSpine = Math.max(0, Math.min(1, (p.nx + 0.9) / 0.7));   // 0 on the spine side, 1 elsewhere
      let inset = ring.inset + ring.groove * onSpine;
      if (f.slot && p.opening) {
        const dist = Math.hypot(Math.max(0, Math.abs(p.y) - sl.L), ring.z - sl.zc);
        inset += f.slot * Math.max(0, Math.min(1, (sl.R - dist) / sl.ramp));
      }
      pos.push((p.x - p.nx * inset) * MM, (p.y - p.ny * inset) * MM, ring.z * MM);
      // The bottom of the seam is in shadow on a real case; a groove this
      // fine would otherwise vanish at normal viewing distance.
      let shade = ring.groove ? 1 - 0.8 * onSpine : 1;
      if (f.worn) {
        // Printed black everywhere (the vertex colour multiplies the grey
        // board down to near-black), except along folds and corners, where
        // the ink has rubbed off in uneven patches.
        const rub = Math.max(ring.edge || 0, p.corner);
        const patchy = 0.5 + 0.5 * Math.sin(i * 12.9898 + k * 4.1414) * Math.sin(i * 0.37 + 1.7);
        shade = 0.012 + 0.4 * rub * rub * patchy;   // linear: 0.012 is the black of the print
      }
      col.push(shade, shade, shade);
    });
  });
  for (let k = 0; k < rings.length - 1; k++) {
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + (i + 1) % n, c = b + n, e = a + n;
      idx.push(a, b, c, a, c, e);
    }
  }
  // Flat caps: a fan from the centre of each face.
  const last = (rings.length - 1) * n, backC = pos.length / 3, frontC = backC + 1;
  pos.push(0, 0, -f.d / 2 * MM, 0, 0, f.d / 2 * MM);
  const capShade = f.worn ? 0.012 : 1;
  col.push(capShade, capShade, capShade, capShade, capShade, capShade);
  for (let i = 0; i < n; i++) {
    idx.push(backC, (i + 1) % n, i);
    idx.push(frontC, last + i, last + (i + 1) % n);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// The printed insert: one sheet a hair above the body, running from the
// opening edge of the back, across the back, round the spine and across the
// front. u follows the distance along the sheet, so insertCanvas() maps on
// without stretching.
function insertGeometry(f) {
  const lift = 0.12;                                 // mm above the plastic, so the two never z-fight
  const R = f.r + lift, hw = f.w / 2, hd = f.d / 2, ARC = 8;
  const path = [[hw - f.mSide, -hd - lift]];         // [x, z], starting on the back at the opening edge
  for (let j = 0; j <= ARC; j++) {                   // back -> spine fold
    const a = j / ARC * Math.PI / 2;
    path.push([-hw + f.r - R * Math.sin(a), -hd + f.r - R * Math.cos(a)]);
  }
  for (let j = 0; j <= ARC; j++) {                   // spine -> front fold
    const a = j / ARC * Math.PI / 2;
    path.push([-hw + f.r - R * Math.cos(a), hd - f.r + R * Math.sin(a)]);
  }
  path.push([hw - f.mSide, hd + lift]);
  const dist = [0];
  for (let i = 1; i < path.length; i++) {
    dist.push(dist[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  }
  const total = dist[dist.length - 1];
  const y0 = (-f.h / 2 + f.mBottom) * MM, y1 = (f.h / 2 - f.mTop) * MM;
  const pos = [], uv = [], idx = [];
  path.forEach(function (p, i) {
    pos.push(p[0] * MM, y0, p[1] * MM, p[0] * MM, y1, p[1] * MM);
    uv.push(dist[i] / total, 0, dist[i] / total, 1);
    if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 3, a, a + 3, a + 1); }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function buildCase(f, d, img, logo, renderer) {
  const map = new THREE.CanvasTexture(insertCanvas(f, d, img, logo));
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const group = new THREE.Group();
  group.add(new THREE.Mesh(bodyGeometry(f), new THREE.MeshPhysicalMaterial({
    color: f.body,
    vertexColors: true,
    roughness: f.gloss ? 0.32 : 0.95,
    clearcoat: f.gloss ? 0.5 : 0,
    clearcoatRoughness: 0.2,
  })));
  group.add(new THREE.Mesh(insertGeometry(f), new THREE.MeshPhysicalMaterial({
    map: map,
    roughness: f.gloss ? 0.42 : 0.7,
    clearcoat: f.gloss ? 0.6 : 0.18,      // clear plastic sleeve over the paper; on VHS, the print's own laminate
    clearcoatRoughness: f.gloss ? 0.25 : 0.55,
  })));
  return group;
}

function disposeCase(group) {
  group.children.forEach(function (mesh) {
    mesh.geometry.dispose();
    if (mesh.material.map) mesh.material.map.dispose();
    mesh.material.dispose();
  });
}

// ---------- viewer (one overlay + renderer, reused across opens) ----------
let ui = null;       // { overlay, canvas, renderer, scene, camera }
let state = null;    // per-open: { mesh, fmt, rotX, rotY, targetX, targetY, scale, dist, zoom, targetZoom, raf }
let openToken = 0;

function ensureUi() {
  if (ui) return ui;
  const overlay = document.createElement('div');
  overlay.className = 'paf-box3d';
  overlay.innerHTML =
    '<canvas></canvas>' +
    '<button type="button" class="paf-modal-close" aria-label="Zamknij">×</button>' +
    '<div class="paf-box3d-hint">' + (window.matchMedia('(pointer: coarse)').matches
      ? 'Przeciągnij, aby obrócić · dotknij pudełka, aby je odwrócić · rozsuń palce, aby przybliżyć'
      : 'Przeciągnij, aby obrócić · kliknij pudełko, aby je odwrócić · kółko myszy przybliża') + '</div>';
  const canvas = overlay.querySelector('canvas');
  // Throws when WebGL is unavailable — the caller falls back to the modal.
  const renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x4b5563, 2.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-2.5, 3, 5);
  scene.add(key);
  // A second light from behind the right shoulder: it runs a highlight along
  // the rounded edges and into the seam, which is what makes them read.
  const rim = new THREE.DirectionalLight(0xffffff, 1.1);
  rim.position.set(4, 1.5, 1.5);
  scene.add(rim);
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 100);
  document.body.appendChild(overlay);
  ui = { overlay: overlay, canvas: canvas, renderer: renderer, scene: scene, camera: camera };

  overlay.querySelector('.paf-modal-close').addEventListener('click', closeBox3d);
  window.addEventListener('resize', fit);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeBox3d(); });

  // Drag rotates; a press that doesn't move is a click: on the case it flips
  // it over, anywhere else it closes the viewer.
  // Wheel and two-finger pinch zoom in, so the back of the sleeve is readable.
  const zoomBy = function (factor) {
    if (state) state.targetZoom = Math.max(0.7, Math.min(2.6, state.targetZoom * factor));
  };
  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    zoomBy(Math.exp(-e.deltaY * 0.0015));
  }, { passive: false });
  const touches = new Map();   // pointerId -> {x, y}, to tell a pinch from a drag
  const spread = function () {
    const p = Array.from(touches.values());
    return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  };

  let drag = null;
  canvas.addEventListener('pointerdown', function (e) {
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!drag || !state) return;
    if (touches.size === 2) {
      const before = spread();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      zoomBy(spread() / before);
      drag.moved = 99;   // a pinch is never a click
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    state.targetY += dx * 0.009;
    state.targetX = Math.max(-0.6, Math.min(0.6, state.targetX + dy * 0.006));
  });
  const release = function (e) {
    touches.delete(e.pointerId);
    if (!drag) return;
    if (touches.size) {   // one finger of a pinch lifted: keep dragging with the other
      const rest = touches.values().next().value;
      drag.x = rest.x; drag.y = rest.y;
      return;
    }
    const wasClick = drag.moved < 6 && e.type === 'pointerup';
    drag = null;
    canvas.classList.remove('dragging');
    if (!wasClick || !state) return;
    const r = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2((e.clientX - r.left) / r.width * 2 - 1, -((e.clientY - r.top) / r.height * 2 - 1));
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    if (ray.intersectObject(state.mesh, true).length) {
      // Snap to the next flat face: front <-> back.
      state.targetY = (Math.round(state.targetY / Math.PI) + 1) * Math.PI;
      state.targetX = 0;
    } else {
      closeBox3d();
    }
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  return ui;
}

// Size the renderer to the overlay and pull the camera back until the case
// fits, whichever of height / width is the tighter constraint.
function fit() {
  if (!ui || !state) return;
  const w = ui.overlay.clientWidth, h = ui.overlay.clientHeight;
  if (!w || !h) return;
  ui.renderer.setSize(w, h, false);
  ui.camera.aspect = w / h;
  const f = state.fmt, t = Math.tan(ui.camera.fov * Math.PI / 360);
  const diag = Math.hypot(f.w, f.d) / 100;   // widest silhouette while turning
  state.dist = Math.max((f.h / 100) / 0.8 / 2 / t, diag / 0.86 / 2 / (t * ui.camera.aspect));
  ui.camera.updateProjectionMatrix();
}

function frame() {
  if (!state) return;
  state.rotX += (state.targetX - state.rotX) * 0.14;
  state.rotY += (state.targetY - state.rotY) * 0.14;
  state.scale += (1 - state.scale) * 0.12;
  state.zoom += (state.targetZoom - state.zoom) * 0.18;
  ui.camera.position.z = state.dist / state.zoom;
  state.mesh.rotation.set(state.rotX, state.rotY, 0);
  state.mesh.scale.setScalar(state.scale);
  ui.renderer.render(ui.scene, ui.camera);
  state.raf = requestAnimationFrame(frame);
}

export function closeBox3d() {
  openToken++;
  if (!ui) return;
  ui.overlay.classList.remove('open');
  document.body.style.overflow = '';
  if (!state) return;
  cancelAnimationFrame(state.raf);
  ui.scene.remove(state.mesh);
  disposeCase(state.mesh);
  state = null;
}

// d: { title, name, yearText, year, quality, fileSize, episodes, rating, age, chips: [{text, age?}],
//      opis, meta: [[label, value]], cover, fallbackCover }
export async function openBox3d(d) {
  ensureUi();
  closeBox3d();
  const token = openToken;
  ui.overlay.classList.add('open');
  document.body.style.overflow = 'hidden';
  // The logo is fetched once and reused; a case without it is still fine.
  if (!logoPromise) logoPromise = loadImage(LOGO_URL, true).catch(function () { return null; });
  let placeholder = d.cover === d.fallbackCover;
  const loaded = await Promise.all([
    loadImage(d.cover).catch(function () { placeholder = true; return loadImage(d.fallbackCover); }),
    logoPromise,
  ]);
  if (token !== openToken) return;   // closed (or reopened) while the images were loading
  let img = loaded[0];
  const logo = loaded[1];
  // The placeholder poster is re-tinted per theme, same as on the cards (see
  // --paf-placeholder-filter in styles.css). Browsers without canvas filters
  // just show it untinted.
  const tint = getComputedStyle(document.documentElement).getPropertyValue('--paf-placeholder-filter').trim();
  if (placeholder && tint && tint !== 'none') {
    const tinted = makeCanvas(img.width, img.height), tctx = tinted.getContext('2d');
    tctx.filter = tint;
    tctx.drawImage(img, 0, 0);
    img = tinted;
  }
  const fmt = FORMATS[formatFor(d)];
  const mesh = buildCase(fmt, d, img, logo, ui.renderer);
  ui.scene.add(mesh);
  // Starts a little small and turned away, then settles at a three-quarter
  // view so the spine shows and it reads as an object, not a flat picture.
  state = { mesh: mesh, fmt: fmt, rotX: 0, rotY: 1.5, targetX: 0.06, targetY: 0.42, scale: 0.8, dist: 5, zoom: 1, targetZoom: 1, raf: 0 };
  fit();
  frame();
}
