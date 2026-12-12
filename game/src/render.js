// Tideglass Reef — render.js
// Original deep-sea jewel art for a pearl-diver coral maze.
// Pure Canvas 2D, no network, no external assets, no libraries.
//
// Conventions (shared with game.js):
//   - Coordinates are canvas pixels. `s` is the maze cell size in pixels.
//   - `t` is elapsed time in SECONDS (float). All bobbing / pulsing /
//     drifting animation is derived from it, so a fixed t gives a
//     deterministic frame (handy for screenshots). One exception:
//     drawFloorTile has no `t` in its (frozen) signature, so its caustics
//     drift on a slow internal clock instead; every other tile detail is
//     seeded and stable.
//   - `seedN` is any stable number per cell / creature; it only drives
//     deterministic decoration (speckles, coral, hue jitter), never layout.
//   - Every function saves/restores ctx state and leaves shadowBlur,
//     globalAlpha and line dash reset for the next caller.
//   - Glow is mostly painted with radial gradients (cheap). shadowBlur is
//     used sparingly: only the exit gate and the player orb.

'use strict';

// ---------------------------------------------------------------------------
// Palettes — one deep-sea jewel scheme per level.
//   deep     darkest water (background / fog base)
//   water    lit water (background gradient, portal tint)
//   floor    explored floor tile
//   floorAlt alternate explored floor tile (mosaic patchwork)
//   wall     coral wall body
//   wallGlow wall rim-light / coral highlight
//   accent   sparkle / gem colour
//   sand     pale speckle / shell colour
// ---------------------------------------------------------------------------

export const PALETTES = [
  { // 1 · Tideglass Reef — teal water, coral walls
    deep: '#03182b', water: '#075e75', floor: '#116b7a', floorAlt: '#0c576b',
    wall: '#ff6b5e', wallGlow: '#ffb199', accent: '#ffd166', sand: '#f4e3b2',
  },
  { // 2 · Violet Abyss — amethyst dark, orchid walls
    deep: '#12042e', water: '#2d1160', floor: '#3d1e80', floorAlt: '#32176e',
    wall: '#b06bf0', wallGlow: '#e3c2ff', accent: '#22d3ee', sand: '#e9d5ff',
  },
  { // 3 · Emerald Kelp — green depths, lime-coral walls
    deep: '#02231a', water: '#065f46', floor: '#0b7d5e', floorAlt: '#08684e',
    wall: '#8fd94e', wallGlow: '#d9f99d', accent: '#fde68a', sand: '#fef3c7',
  },
  { // 4 · Ruby Grotto — wine dark, rose walls
    deep: '#2b0416', water: '#701038', floor: '#8a1c4f', floorAlt: '#74163f',
    wall: '#fb7185', wallGlow: '#fecdd3', accent: '#67e8f9', sand: '#ffe4e6',
  },
  { // 5 · Sapphire Vault — royal blue, golden walls
    deep: '#020617', water: '#1e3a8a', floor: '#2456a6', floorAlt: '#1d438c',
    wall: '#f0a832', wallGlow: '#fde68a', accent: '#38bdf8', sand: '#fef3c7',
  },
];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const TAU = Math.PI * 2;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Deterministic 0..1 hash from a seed + salt. Stable across frames, so
// speckles and coral never flicker or swim around.
function hash01(seed, salt) {
  // Math.imul keeps the mixing in true 32-bit arithmetic, so neighbouring
  // cell seeds (x*31+y*17, y*cols+x, ...) still scatter uniformly.
  let n = Math.imul(Math.floor(Math.abs(seed) * 1000) + 1, 374761393)
        + Math.imul(salt + 1, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

// Parsed-colour cache: palettes are tiny and fixed, so after the first
// frame rgba()/mix() never re-parse a hex string in the hot loops.
const RGB_CACHE = new Map();
function hexToRgb(hex) {
  let rgb = RGB_CACHE.get(hex);
  if (!rgb) {
    const n = parseInt(hex.slice(1), 16);
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    if (RGB_CACHE.size < 256) RGB_CACHE.set(hex, rgb);
  }
  return rgb;
}

// '#rrggbb' + alpha -> 'rgba(r,g,b,a)'
function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

// Blend two '#rrggbb' colours; k = 0 gives a, k = 1 gives b.
function mix(a, b, k) {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * k);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * k);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * k);
  return `rgb(${r},${g},${bl})`;
}

function circle(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(r, 0.1), 0, TAU);
}

function fillCircle(ctx, cx, cy, r, style) {
  ctx.fillStyle = style;
  circle(ctx, cx, cy, r);
  ctx.fill();
}

// Soft radial halo — the cheap substitute for shadowBlur.
function glowHalo(ctx, cx, cy, r, hex, alpha) {
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, rgba(hex, alpha));
  g.addColorStop(0.55, rgba(hex, alpha * 0.38));
  g.addColorStop(1, rgba(hex, 0));
  ctx.fillStyle = g;
  circle(ctx, cx, cy, r);
  ctx.fill();
}

// Layered halo: a wide faint wash plus a tighter bright core. Reads as
// real volumetric glow in a still screenshot, still just two gradients.
function layeredGlow(ctx, cx, cy, r, hex, alpha) {
  glowHalo(ctx, cx, cy, r, hex, alpha * 0.55);
  glowHalo(ctx, cx, cy, r * 0.55, hex, alpha);
}

// Per-cell seed enriched with the cell's own coordinates. game.js passes
// seedN = (x*31 + y*17) % 13 — only 13 distinct values, which made the
// floor repeat visibly. Folding the tile position in gives every tile its
// own stable decoration while staying deterministic across frames.
function cellSeed(x, y, s, seedN) {
  const cell = Math.max(s, 1);
  return seedN * 131 + Math.round(x / cell) * 17 + Math.round(y / cell) * 29;
}

// Slow clock for floor caustics (drawFloorTile's signature carries no t).
function floorClockSeconds() {
  return (typeof performance !== 'undefined' && performance.now)
    ? performance.now() / 1000 : 0;
}

// ---------------------------------------------------------------------------
// Sprite caches — the technical-art performance backbone of v3.
// Floor tiles, wall segments and the background's static layer never
// change between frames (only caustics, rays and creatures animate), so
// each is painted once into an offscreen canvas and blitted afterwards.
// That keeps the rich layered shading at roughly v2's per-frame cost,
// even under software rasterisation. Caches are keyed by geometry +
// palette colours, bounded, and simply bypassed where `document` is
// unavailable (headless tests), falling back to direct painting.
// ---------------------------------------------------------------------------

const TILE_SPRITES = new Map();
const WALL_SPRITES = new Map();
let BG_SPRITE = null; // { key, canvas } — one background at a time

function paletteKey(pal) {
  return pal.deep + pal.water + pal.floor + pal.floorAlt
       + pal.wall + pal.wallGlow + pal.accent + pal.sand;
}

function cachedSprite(cache, key, w, h, paint) {
  let sprite = cache.get(key);
  if (sprite) return sprite;
  if (typeof document === 'undefined' || !document.createElement) return null;
  sprite = document.createElement('canvas');
  sprite.width = Math.max(1, Math.ceil(w));
  sprite.height = Math.max(1, Math.ceil(h));
  const g = sprite.getContext('2d');
  if (!g) return null;
  paint(g);
  if (cache.size > 1100) cache.clear(); // level/resize churn guard
  cache.set(key, sprite);
  return sprite;
}

// Four-point sparkle star, twinkling with phase.
function sparkle(ctx, cx, cy, r, t, phase, hex) {
  const tw = 0.55 + 0.45 * Math.sin(t * 3.1 + phase);
  const rr = r * tw;
  if (rr < 0.6) return;
  ctx.save();
  ctx.globalAlpha = 0.35 + 0.6 * tw;
  ctx.fillStyle = hex;
  ctx.beginPath();
  ctx.moveTo(cx, cy - rr);
  ctx.quadraticCurveTo(cx, cy, cx + rr, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy + rr);
  ctx.quadraticCurveTo(cx, cy, cx - rr, cy);
  ctx.quadraticCurveTo(cx, cy, cx, cy - rr);
  ctx.fill();
  ctx.restore();
}

// Rounded-rect path (manual, so older canvas implementations still work).
function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

// ---------------------------------------------------------------------------
// Background — deep water, god-rays, plankton, kelp silhouettes, vignette
// ---------------------------------------------------------------------------

// Far reef ridge silhouette: a bumpy crest line with coral knobs, filled
// down to the bottom edge. Two of these at different depths give the
// background real parallax layers instead of a flat gradient.
function drawReefRidge(ctx, w, h, baseY, amp, style, salt) {
  ctx.fillStyle = style;
  ctx.beginPath();
  ctx.moveTo(-8, h + 8);
  const steps = 14;
  for (let i = 0; i <= steps; i++) {
    const px = (i / steps) * (w + 16) - 8;
    const py = baseY - hash01(i, salt) * amp - Math.sin(i * 1.7 + salt) * amp * 0.22;
    if (i === 0) {
      ctx.lineTo(px, py);
    } else {
      const prevX = ((i - 1) / steps) * (w + 16) - 8;
      ctx.quadraticCurveTo(prevX + (px - prevX) * 0.5, py - amp * 0.20, px, py);
    }
  }
  ctx.lineTo(w + 8, h + 8);
  ctx.closePath();
  ctx.fill();
  for (let i = 0; i < 22; i++) {
    const px = hash01(i, salt + 1) * w;
    const py = baseY - hash01(i, salt + 2) * amp * 0.92;
    fillCircle(ctx, px, py, 3 + hash01(i, salt + 3) * 9, style);
  }
}

// A ghost jelly drifting in the far water — pure atmosphere depth cue.
function drawDistantJelly(ctx, cx, cy, r, t, phase, hex) {
  const y = cy + Math.sin(t * 0.7 + phase) * r * 0.16;
  ctx.save();
  ctx.globalAlpha = 0.20;
  glowHalo(ctx, cx, y, r * 2.1, hex, 0.35);
  ctx.fillStyle = rgba(hex, 0.55);
  ctx.beginPath();
  ctx.arc(cx, y, r, Math.PI, 0);
  ctx.quadraticCurveTo(cx + r * 0.5, y + r * 0.34, cx, y + r * 0.16);
  ctx.quadraticCurveTo(cx - r * 0.5, y + r * 0.34, cx - r, y);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = rgba(hex, 0.6);
  ctx.lineWidth = Math.max(1, r * 0.09);
  ctx.lineCap = 'round';
  for (let i = -2; i <= 2; i++) {
    const sx = cx + i * r * 0.36;
    const sway = Math.sin(t * 1.6 + phase + i) * r * 0.16;
    ctx.beginPath();
    ctx.moveTo(sx, y + r * 0.14);
    ctx.quadraticCurveTo(sx + sway, y + r * 0.8, sx - sway, y + r * 1.45);
    ctx.stroke();
  }
  ctx.restore();
}

// A small school of fish silhouettes crossing the mid-water.
function drawFishSchool(ctx, w, h, t, pal) {
  ctx.save();
  ctx.fillStyle = rgba(pal.deep, 0.40);
  for (let i = 0; i < 9; i++) {
    const speed = 0.013 + hash01(i, 31) * 0.006;
    const fx = (((hash01(i, 32) + t * speed) % 1.24) + 1.24) % 1.24 - 0.12;
    const px = fx * w;
    const py = h * (0.15 + hash01(i, 33) * 0.30)
             + Math.sin(t * 1.8 + i * 1.4) * 7 + (i % 3) * 13;
    const r = 4.5 + hash01(i, 34) * 5.5;
    const wag = Math.sin(t * 7 + i * 2.1) * r * 0.24;
    ctx.beginPath();
    ctx.ellipse(px, py, r * 1.45, r * 0.52, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(px - r * 1.25, py);
    ctx.lineTo(px - r * 2.05, py - r * 0.72 + wag);
    ctx.lineTo(px - r * 2.05, py + r * 0.72 + wag);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

// Static background layer: water column, jewel blooms, surface bloom,
// reef ridges and vignette. Painted once per size/palette into the
// BG_SPRITE cache; the animated layer (rays, life, plankton, kelp) is
// drawn over it every frame.
function paintBackgroundStatic(ctx, w, h, pal) {
  // Water column: lit surface glow up top, abyss at the bottom.
  const water = ctx.createLinearGradient(0, 0, 0, h);
  water.addColorStop(0, mix(pal.water, '#bfefff', 0.30));
  water.addColorStop(0.30, pal.water);
  water.addColorStop(0.74, pal.deep);
  water.addColorStop(1, mix(pal.deep, '#000000', 0.52));
  ctx.fillStyle = water;
  ctx.fillRect(0, 0, w, h);

  // Jewel colour blooms in the depths so no corner is flat.
  glowHalo(ctx, w * 0.08, h * 0.82, Math.max(w, h) * 0.34, pal.wall, 0.16);
  glowHalo(ctx, w * 0.94, h * 0.66, Math.max(w, h) * 0.30, pal.accent, 0.13);
  glowHalo(ctx, w * 0.82, h * 0.10, Math.max(w, h) * 0.28, pal.wallGlow, 0.13);

  // Broad bloom where the light enters the water. (One modest radial:
  // full-screen radial gradients are the priciest fill in software raster.)
  glowHalo(ctx, w * 0.5, -h * 0.14, Math.max(w, h) * 0.62, '#9fe8ff', 0.34);

  // Layered reef ridges along the bottom: pale far crest, dark near crest.
  drawReefRidge(ctx, w, h, h * 0.965, h * 0.075, rgba(pal.water, 0.42), 41);
  drawReefRidge(ctx, w, h, h * 1.005, h * 0.055, rgba(pal.deep, 0.72), 43);

  // Vignette to pull the eye to the maze.
  const vig = ctx.createRadialGradient(
    w / 2, h / 2, Math.min(w, h) * 0.40,
    w / 2, h / 2, Math.max(w, h) * 0.78);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(0.72, 'rgba(0,4,12,0.16)');
  vig.addColorStop(1, 'rgba(0,4,12,0.52)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, w, h);
}

export function drawBackground(ctx, w, h, t, palette) {
  const pal = palette || PALETTES[0];
  ctx.save();

  // Static layer from cache (painted directly if no DOM canvas exists).
  const bgKey = w + 'x' + h + '|' + paletteKey(pal);
  if (!BG_SPRITE || BG_SPRITE.key !== bgKey) {
    const canvas = (typeof document !== 'undefined' && document.createElement)
      ? document.createElement('canvas') : null;
    if (canvas) {
      canvas.width = Math.max(1, Math.ceil(w));
      canvas.height = Math.max(1, Math.ceil(h));
      const g = canvas.getContext('2d');
      if (g) paintBackgroundStatic(g, w, h, pal);
      BG_SPRITE = g ? { key: bgKey, canvas } : null;
    }
  }
  if (BG_SPRITE && BG_SPRITE.key === bgKey) ctx.drawImage(BG_SPRITE.canvas, 0, 0);
  else paintBackgroundStatic(ctx, w, h, pal);

  // God-rays: each shaft is a wide faint wedge plus a narrow bright core,
  // swaying very slowly. Additive blending makes overlaps bloom.
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 6; i++) {
    const baseX = w * (0.08 + i * 0.165);
    const sway = Math.sin(t * 0.22 + i * 1.7) * w * 0.020;
    for (let layer = 0; layer < 2; layer++) {
      const topW = w * (layer === 0 ? 0.030 : 0.013);
      const botW = w * (layer === 0 ? 0.088 : 0.038);
      const alpha = layer === 0 ? 0.16 : 0.25;
      const ray = ctx.createLinearGradient(0, 0, 0, h * 0.96);
      ray.addColorStop(0, `rgba(190,240,255,${alpha})`);
      ray.addColorStop(0.55, `rgba(160,225,255,${alpha * 0.45})`);
      ray.addColorStop(1, 'rgba(160,225,255,0)');
      ctx.fillStyle = ray;
      ctx.beginPath();
      ctx.moveTo(baseX - topW, -4);
      ctx.lineTo(baseX + topW, -4);
      ctx.lineTo(baseX + sway + botW, h * 0.96);
      ctx.lineTo(baseX + sway - botW, h * 0.96);
      ctx.closePath();
      ctx.fill();
    }
  }
  // Surface caustic shimmer: wavy light lines just under the surface.
  ctx.lineCap = 'round';
  for (let k = 0; k < 4; k++) {
    const baseY = h * (0.025 + k * 0.035);
    ctx.strokeStyle = `rgba(205,248,255,${0.16 - k * 0.03})`;
    ctx.lineWidth = 2.2 - k * 0.35;
    ctx.beginPath();
    for (let i = 0; i <= 16; i++) {
      const px = (i / 16) * w;
      const py = baseY + Math.sin(px * 0.018 + t * 1.1 + k * 1.9) * 5
                       + Math.cos(px * 0.007 - t * 0.6 + k) * 4;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';

  // Far life: ghost jellies and a fish school, behind everything.
  drawDistantJelly(ctx, w * 0.13, h * 0.30, Math.min(w, h) * 0.045, t, 1.3, pal.wallGlow);
  drawDistantJelly(ctx, w * 0.88, h * 0.22, Math.min(w, h) * 0.034, t, 4.1, pal.accent);
  drawDistantJelly(ctx, w * 0.70, h * 0.48, Math.min(w, h) * 0.026, t, 2.6, pal.wallGlow);
  drawFishSchool(ctx, w, h, t, pal);

  // Drifting plankton motes + larger, slower marine snow.
  for (let i = 0; i < 110; i++) {
    const px = hash01(i, 11) * w + Math.sin(t * 0.25 + i) * 6;
    const py = ((hash01(i, 12) - t * 0.006 * (0.4 + hash01(i, 13))) % 1 + 1) % 1 * h;
    const r = 0.8 + hash01(i, 14) * 1.9;
    const a = 0.10 + 0.32 * hash01(i, 15) * (0.6 + 0.4 * Math.sin(t * 1.4 + i * 2.3));
    fillCircle(ctx, px, py, r, `rgba(205,245,255,${a.toFixed(3)})`);
  }
  for (let i = 0; i < 20; i++) {
    const px = hash01(i, 17) * w + Math.sin(t * 0.18 + i * 2.7) * 12;
    const py = ((hash01(i, 18) + t * 0.0045 * (0.5 + hash01(i, 19))) % 1) * h;
    const r = 2.2 + hash01(i, 20) * 2.8;
    fillCircle(ctx, px, py, r, 'rgba(220,248,255,0.10)');
    fillCircle(ctx, px, py, r * 0.45, 'rgba(235,252,255,0.20)');
  }
  // A few plankton sparkles catching the light.
  for (let i = 0; i < 7; i++) {
    sparkle(ctx, hash01(i, 24) * w, hash01(i, 25) * h * 0.85,
            5 + hash01(i, 26) * 5, t, i * 1.9, 'rgba(215,248,255,0.9)');
  }

  // Kelp silhouettes in two depth layers, tips swaying in the current.
  ctx.lineCap = 'round';
  for (let layer = 0; layer < 2; layer++) {
    const far = layer === 0;
    ctx.strokeStyle = far ? rgba(pal.water, 0.38) : rgba(pal.deep, 0.66);
    const strands = Math.max(5, Math.floor(w / (far ? 110 : 130)));
    for (let i = 0; i < strands; i++) {
      const salt = far ? 21 : 27;
      const bx = (i + 0.5 + (hash01(i, salt) - 0.5) * 0.7) * (w / strands);
      const len = h * ((far ? 0.14 : 0.10) + hash01(i, salt + 1) * (far ? 0.20 : 0.16));
      const sway = Math.sin(t * 0.7 + i * 1.3 + layer * 2.0) * (far ? 10 : 14);
      ctx.lineWidth = (far ? 3.5 : 5) + hash01(i, salt + 2) * (far ? 4 : 6);
      ctx.beginPath();
      ctx.moveTo(bx, h + 6);
      ctx.bezierCurveTo(bx - sway * 0.4, h - len * 0.4,
                        bx + sway, h - len * 0.75,
                        bx + sway * 1.5, h - len);
      ctx.stroke();
      // Leaf blades.
      ctx.lineWidth = far ? 2.2 : 3;
      for (let j = 1; j <= (far ? 2 : 3); j++) {
        const ly = h - len * (j / 3.6);
        const lx = bx + sway * (j / 3);
        const dir = j % 2 === 0 ? 1 : -1;
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.quadraticCurveTo(lx + dir * 16, ly - 8, lx + dir * 24, ly - 22);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Floor tile — jewel mosaic when explored, dark fog when not
// ---------------------------------------------------------------------------

// Caustic ribbons: wavy light bands in WORLD space, so the pattern flows
// continuously across tile borders (the strongest de-gridding cue) and
// drifts slowly on the internal clock. Drawn live over the cached tile
// sprite every frame; (x, y) is the draw origin, (worldX, worldY) the
// tile's real position, which drives the phase.
function drawCausticRibbons(ctx, x, y, s, worldX, worldY) {
  const ct = floorClockSeconds();
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (let k = 0; k < 3; k++) {
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
      const px = x + (i / 6) * s;
      const worldPx = worldX + (i / 6) * s;
      const py = y + s * (0.18 + k * 0.32)
               + Math.sin(worldPx * 0.045 + worldY * 0.019 + ct * 1.15 + k * 1.9) * s * 0.065
               + Math.cos(worldPx * 0.021 - ct * 0.7 + k) * s * 0.030;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = 'rgba(185,240,255,0.095)';
    ctx.lineWidth = Math.max(1.5, s * 0.055);
    ctx.stroke();
    if (k === 1) { // bright core on the middle ribbon only
      ctx.strokeStyle = 'rgba(220,250,255,0.14)';
      ctx.lineWidth = Math.max(1, s * 0.024);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Paints one floor tile at (x, y). The static detail is sprite-cached by
// drawFloorTile below; caustics are only painted here on the no-cache
// fallback path (withCaustics), otherwise they overlay live so they drift.
function paintFloorTile(ctx, x, y, s, explored, seedN, pal, worldX, worldY, withCaustics) {
  const seed = cellSeed(worldX, worldY, s, seedN);
  ctx.save();
  // No per-tile clip (pricey in software raster): decorations are sized
  // to stay inside the tile, and the few soft discs that spill a pixel
  // into a neighbour only help tiles melt together.

  if (!explored) {
    // Fog of the unexplored: a deep blue-black gradient (lit toward the
    // surface corner, abyssal opposite), never flat black, with faint
    // plankton, distant silhouettes and a whisper of caustic light so the
    // dark reads as deep water with things living in it.
    const fog = ctx.createLinearGradient(x, y, x + s, y + s);
    fog.addColorStop(0, mix(pal.deep, pal.water, 0.30 + hash01(seed, 35) * 0.14));
    fog.addColorStop(0.55, mix(pal.deep, '#000000', 0.34));
    fog.addColorStop(1, mix(pal.deep, '#000000', 0.68));
    ctx.fillStyle = fog;
    ctx.fillRect(x, y, s, s);
    // Cold light pool, seeded per tile — breaks up the fog field.
    glowHalo(ctx, x + s * (0.3 + hash01(seed, 36) * 0.4),
             y + s * (0.3 + hash01(seed, 37) * 0.4),
             s * 0.85, '#7cc7ee', 0.07 + hash01(seed, 38) * 0.05);
    // Distant silhouettes: kelp strands or a coral mound, barely there.
    const sil = hash01(seed, 39);
    if (sil < 0.16) {
      ctx.strokeStyle = 'rgba(1,6,15,0.45)';
      ctx.lineCap = 'round';
      for (let i = 0; i < 3; i++) {
        const bx = x + s * (0.30 + i * 0.20 + (hash01(seed, 140 + i) - 0.5) * 0.1);
        const lean = (hash01(seed, 143 + i) - 0.5) * s * 0.30;
        ctx.lineWidth = Math.max(1.6, s * 0.045);
        ctx.beginPath();
        ctx.moveTo(bx, y + s + 2);
        ctx.quadraticCurveTo(bx - lean * 0.4, y + s * 0.55, bx + lean, y + s * 0.16);
        ctx.stroke();
      }
    } else if (sil < 0.26) {
      const mx = x + s * (0.35 + hash01(seed, 146) * 0.3);
      const my = y + s * 0.86;
      fillCircle(ctx, mx, my, s * 0.20, 'rgba(1,6,15,0.42)');
      fillCircle(ctx, mx - s * 0.16, my + s * 0.05, s * 0.13, 'rgba(1,6,15,0.42)');
      fillCircle(ctx, mx + s * 0.16, my + s * 0.05, s * 0.14, 'rgba(1,6,15,0.42)');
    }
    // Faint caustic arc drifting through the murk.
    ctx.strokeStyle = 'rgba(150,215,250,0.07)';
    ctx.lineWidth = Math.max(1, s * 0.05);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x + s * (0.3 + hash01(seed, 147) * 0.4),
            y + s * (0.3 + hash01(seed, 148) * 0.4),
            s * (0.20 + hash01(seed, 149) * 0.16),
            hash01(seed, 150) * TAU, hash01(seed, 150) * TAU + 2.0);
    ctx.stroke();
    // Plankton sparkle, varied size/alpha, one warm accent mote.
    for (let i = 0; i < 6; i++) {
      const px = x + (0.10 + hash01(seed, 30 + i) * 0.80) * s;
      const py = y + (0.10 + hash01(seed, 40 + i) * 0.80) * s;
      const a = 0.10 + hash01(seed, 190 + i) * 0.26;
      fillCircle(ctx, px, py, Math.max(0.8, s * (0.014 + hash01(seed, 196 + i) * 0.022)),
                 i === 0 ? rgba(pal.accent, a * 0.8) : `rgba(150,215,250,${a.toFixed(3)})`);
    }
    // Feathered edge: a whisper of top light, almost no grid line, so fog
    // melts into explored tiles instead of butting against them.
    ctx.strokeStyle = 'rgba(150,215,250,0.12)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y + 0.5);
    ctx.lineTo(x + s, y + 0.5);
    ctx.moveTo(x + 0.5, y);
    ctx.lineTo(x + 0.5, y + s);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(120,190,235,0.06)';
    ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
    ctx.restore();
    return;
  }

  // Explored floor: a per-tile gradient, hue-shifted by seed toward the
  // water, accent or sand tones, lit from the top-left. Neighbouring
  // tiles differ in value and hue, so the floor reads as reef rock and
  // sand patches — not a spreadsheet of identical squares.
  const alt = hash01(seed, 51) < 0.5;
  const base = alt ? pal.floorAlt : pal.floor;
  const tintRoll = hash01(seed, 56);
  const tinted = tintRoll < 0.34 ? mix(base, pal.water, 0.22)
               : tintRoll < 0.64 ? mix(base, pal.accent, 0.10)
               : mix(base, pal.sand, 0.08);
  // Light direction varies per tile (seeded quadrant) so the gradient
  // never repeats as a visible tile pattern.
  const gDir = Math.floor(hash01(seed, 153) * 4);
  const gx0 = (gDir & 1) ? x + s : x;
  const gy0 = (gDir & 2) ? y + s : y;
  const floorGrad = ctx.createLinearGradient(gx0, gy0, x + s - (gx0 - x), y + s - (gy0 - y));
  floorGrad.addColorStop(0, mix(tinted, '#ffffff', 0.10 + hash01(seed, 57) * 0.08));
  floorGrad.addColorStop(0.48, tinted);
  floorGrad.addColorStop(1, mix(tinted, pal.deep, 0.26 + hash01(seed, 58) * 0.12));
  ctx.fillStyle = floorGrad;
  ctx.fillRect(x, y, s, s);

  // Broad seeded light pool — some tiles catch more surface light.
  glowHalo(ctx, x + s * (0.26 + hash01(seed, 151) * 0.48),
           y + s * (0.22 + hash01(seed, 152) * 0.44),
           s * 0.85, '#aee9ff', 0.13);

  if (withCaustics) drawCausticRibbons(ctx, x, y, s, worldX, worldY);

  // Two seeded caustic arcs for local sparkle variation.
  for (let i = 0; i < 2; i++) {
    ctx.strokeStyle = `rgba(190,240,255,${0.10 + i * 0.04})`;
    ctx.lineWidth = Math.max(1, s * (0.035 - i * 0.012));
    ctx.beginPath();
    const a0 = hash01(seed, 55 + i * 3) * TAU;
    ctx.arc(x + s * (0.3 + hash01(seed, 52 + i * 3) * 0.4),
            y + s * (0.3 + hash01(seed, 53 + i * 3) * 0.4),
            s * (0.15 + hash01(seed, 54 + i * 3) * 0.15),
            a0, a0 + 1.9);
    ctx.stroke();
  }

  // Sand speckles + dark pebbles: two-tone grain.
  for (let i = 0; i < 7; i++) {
    const px = x + (0.08 + hash01(seed, 60 + i) * 0.84) * s;
    const py = y + (0.08 + hash01(seed, 70 + i) * 0.84) * s;
    fillCircle(ctx, px, py, Math.max(0.8, s * (0.012 + hash01(seed, 80 + i) * 0.020)),
               rgba(pal.sand, 0.28 + hash01(seed, 89 + i) * 0.22));
  }
  for (let i = 0; i < 3; i++) {
    const px = x + (0.12 + hash01(seed, 160 + i) * 0.76) * s;
    const py = y + (0.12 + hash01(seed, 164 + i) * 0.76) * s;
    const r = Math.max(1, s * (0.020 + hash01(seed, 168 + i) * 0.024));
    fillCircle(ctx, px, py, r, rgba(pal.deep, 0.38));
    fillCircle(ctx, px - r * 0.3, py - r * 0.3, r * 0.45, 'rgba(255,255,255,0.28)');
  }

  // Reef dressing, seeded per tile: anemone cluster, starfish, kelp
  // silhouette or a little shell — most tiles stay clear for readability.
  const roll = hash01(seed, 90);
  if (roll < 0.22) {
    // Anemone: two rings of tentacle dots around a glowing heart.
    const ax = x + s * (0.2 + hash01(seed, 91) * 0.6);
    const ay = y + s * (0.60 + hash01(seed, 92) * 0.26);
    const cr = s * 0.055;
    glowHalo(ctx, ax, ay, s * 0.18, pal.wall, 0.34);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + hash01(seed, 93) * TAU;
      fillCircle(ctx, ax + Math.cos(a) * cr * 1.9, ay + Math.sin(a) * cr * 1.4,
                 cr * 0.72, rgba(pal.wallGlow, 0.75));
    }
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TAU + hash01(seed, 93) * TAU;
      fillCircle(ctx, ax + Math.cos(a) * cr * 1.35, ay + Math.sin(a) * cr * 1.0,
                 cr, rgba(pal.wall, 0.9));
    }
    fillCircle(ctx, ax, ay, cr * 0.95, rgba(pal.accent, 0.95));
    fillCircle(ctx, ax - cr * 0.3, ay - cr * 0.3, cr * 0.35, 'rgba(255,255,255,0.9)');
  } else if (roll < 0.34) {
    // Tiny starfish: five stubby arms around a pale centre.
    const sx = x + s * (0.25 + hash01(seed, 94) * 0.5);
    const sy = y + s * (0.25 + hash01(seed, 95) * 0.5);
    const r = s * 0.085;
    ctx.fillStyle = rgba(pal.accent, 0.78);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * TAU - Math.PI / 2 + hash01(seed, 96) * TAU;
      const rr = i % 2 === 0 ? r : r * 0.45;
      const px = sx + Math.cos(a) * rr;
      const py = sy + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,248,220,0.55)';
    ctx.lineWidth = Math.max(0.8, s * 0.014);
    ctx.stroke();
    fillCircle(ctx, sx, sy, r * 0.22, 'rgba(255,251,235,0.95)');
  } else if (roll < 0.48) {
    // Kelp silhouette blades rising from the tile's lower edge.
    ctx.strokeStyle = rgba(pal.deep, 0.26);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const bx = x + s * (0.24 + i * 0.26 + (hash01(seed, 170 + i) - 0.5) * 0.12);
      const lean = (hash01(seed, 173 + i) - 0.5) * s * 0.34;
      const top = y + s * (0.18 + hash01(seed, 176 + i) * 0.25);
      ctx.lineWidth = Math.max(1.8, s * 0.048);
      ctx.beginPath();
      ctx.moveTo(bx, y + s + 2);
      ctx.quadraticCurveTo(bx - lean * 0.4, (y + s + top) / 2, bx + lean, top);
      ctx.stroke();
      ctx.fillStyle = rgba(pal.deep, 0.22);
      ctx.beginPath();
      ctx.ellipse(bx + lean * 0.55, (y + s + top) / 2, s * 0.055, s * 0.026,
                  lean > 0 ? -0.7 : 0.7, 0, TAU);
      ctx.fill();
    }
  } else if (roll < 0.56) {
    // Little spiral shell: concentric sand arcs.
    const shx = x + s * (0.28 + hash01(seed, 180) * 0.44);
    const shy = y + s * (0.30 + hash01(seed, 181) * 0.44);
    ctx.strokeStyle = rgba(pal.sand, 0.65);
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      ctx.lineWidth = Math.max(1, s * 0.022);
      ctx.beginPath();
      ctx.arc(shx, shy, s * (0.035 + i * 0.032),
              hash01(seed, 182) * TAU, hash01(seed, 182) * TAU + 4.2);
      ctx.stroke();
    }
    fillCircle(ctx, shx, shy, s * 0.022, rgba(pal.sand, 0.9));
  }

  // Edge feather: centre stays lit, borders deepen — tiles melt into each
  // other and the explored area glows as one pool of light.
  const edge = ctx.createRadialGradient(
    x + s / 2, y + s / 2, s * 0.34, x + s / 2, y + s / 2, s * 0.78);
  edge.addColorStop(0, 'rgba(0,10,25,0)');
  edge.addColorStop(0.74, 'rgba(0,10,25,0)');
  edge.addColorStop(1, rgba(pal.deep, 0.17));
  ctx.fillStyle = edge;
  ctx.fillRect(x, y, s, s);
  // Faint top-left sheen so each tile still catches the surface light.
  ctx.strokeStyle = 'rgba(220,250,255,0.10)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, y + 0.5);
  ctx.lineTo(x + s, y + 0.5);
  ctx.moveTo(x + 0.5, y);
  ctx.lineTo(x + 0.5, y + s);
  ctx.stroke();

  ctx.restore();
}

export function drawFloorTile(ctx, x, y, s, explored, seedN, palette) {
  const pal = palette || PALETTES[0];
  const pad = Math.ceil(s * 0.20); // room for soft discs spilling over edges
  const key = [x, y, s, explored ? 1 : 0, seedN, paletteKey(pal)].join('|');
  const sprite = cachedSprite(TILE_SPRITES, key, s + pad * 2, s + pad * 2,
    (g) => paintFloorTile(g, pad, pad, s, explored, seedN, pal, x, y, false));
  if (!sprite) {
    paintFloorTile(ctx, x, y, s, explored, seedN, pal, x, y, true);
    return;
  }
  ctx.drawImage(sprite, x - pad, y - pad);
  if (explored) drawCausticRibbons(ctx, x, y, s, x, y);
}

// ---------------------------------------------------------------------------
// Wall segment — a rounded coral ridge between two points
// ---------------------------------------------------------------------------

// Paints one wall segment. Fully static, so drawWallSegment below
// sprite-caches it; `seed` comes from the segment's real endpoints so
// polyps/buds are identical whether painted direct or into a sprite.
function paintWallSegment(ctx, x1, y1, x2, y2, s, pal, explored, seed) {
  const thick = Math.max(5.5, s * 0.245); // chunky coral rock, not a tube
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Segment geometry, shared by every shading pass below.
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const lift = (nx - ny) >= 0 ? 1 : -1; // pick the up-left normal
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;

  if (!explored) {
    // Barely-there silhouette inside the fog, with a soft drop shadow and
    // a cold rim so the dark still has depth.
    ctx.strokeStyle = 'rgba(0,6,16,0.40)';
    ctx.lineWidth = thick * 1.30;
    ctx.beginPath();
    ctx.moveTo(x1 + thick * 0.14, y1 + thick * 0.26);
    ctx.lineTo(x2 + thick * 0.14, y2 + thick * 0.26);
    ctx.stroke();
    ctx.strokeStyle = rgba(pal.deep, 0.88);
    ctx.lineWidth = thick * 1.08;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    const ox = nx * lift * thick * 0.26;
    const oy = ny * lift * thick * 0.26 - thick * 0.05;
    ctx.strokeStyle = 'rgba(160,215,250,0.30)';
    ctx.lineWidth = Math.max(1.5, thick * 0.26);
    ctx.beginPath();
    ctx.moveTo(x1 + ox, y1 + oy);
    ctx.lineTo(x2 + ox, y2 + oy);
    ctx.stroke();
    for (let i = 0; i < 2; i++) {
      const f = 0.3 + hash01(seed, 105 + i) * 0.4;
      fillCircle(ctx, x1 + dx * f, y1 + dy * f, thick * 0.09,
                 'rgba(170,225,252,0.35)');
    }
    ctx.restore();
    return;
  }

  // 1) Cast shadow: the ridge lifts off the floor toward bottom-right.
  ctx.strokeStyle = 'rgba(0,8,20,0.36)';
  ctx.lineWidth = thick * 1.20;
  ctx.beginPath();
  ctx.moveTo(x1 + thick * 0.24, y1 + thick * 0.44);
  ctx.lineTo(x2 + thick * 0.24, y2 + thick * 0.44);
  ctx.stroke();

  // 2) Dark reef-rock underlay — the wall's outline against the floor.
  ctx.strokeStyle = mix(pal.deep, '#000000', 0.30);
  ctx.lineWidth = thick * 1.42;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // 3) Coral body with a cylindrical gradient ACROSS the segment:
  //    white-hot toward the surface light, deep shadow underneath.
  const body = ctx.createLinearGradient(
    midX + nx * lift * thick * 0.58, midY + ny * lift * thick * 0.58,
    midX - nx * lift * thick * 0.58, midY - ny * lift * thick * 0.58);
  body.addColorStop(0, mix(pal.wall, '#ffffff', 0.30));
  body.addColorStop(0.30, mix(pal.wall, pal.wallGlow, 0.42));
  body.addColorStop(0.58, pal.wall);
  body.addColorStop(1, mix(pal.wall, pal.deep, 0.52));
  ctx.strokeStyle = body;
  ctx.lineWidth = thick;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  // (The body's gradient already darkens the shadow side; no separate
  // under-shade stripe needed.)
  // 5) Bright rim-light stripe toward the surface light + white core.
  const ox = nx * lift * thick * 0.30;
  const oy = ny * lift * thick * 0.30 - thick * 0.07;
  ctx.strokeStyle = rgba(pal.wallGlow, 0.85);
  ctx.lineWidth = Math.max(1.6, thick * 0.26);
  ctx.beginPath();
  ctx.moveTo(x1 + ox, y1 + oy);
  ctx.lineTo(x2 + ox, y2 + oy);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = Math.max(1, thick * 0.10);
  ctx.beginPath();
  ctx.moveTo(x1 + ox * 1.18, y1 + oy * 1.18);
  ctx.lineTo(x2 + ox * 1.18, y2 + oy * 1.18);
  ctx.stroke();

  // 6) Joint knob at the start point: a rounded rock node with a soft
  //    glow (cheap alpha discs, no gradient). Overlapping segment starts
  //    build up glowing coral joints at every corner and T-junction.
  glowHalo(ctx, x1, y1, thick * 1.20, pal.wallGlow, 0.24);
  fillCircle(ctx, x1, y1, thick * 0.50, mix(pal.wall, pal.wallGlow, 0.38));
  fillCircle(ctx, x1 - thick * 0.14, y1 - thick * 0.20, thick * 0.12,
             'rgba(255,255,255,0.9)');

  // 7) Coral polyps and barnacles along the ridge, seeded by the
  //    endpoints so they are identical every frame.
  const beads = Math.max(3, Math.round(len / (s * 0.32)));
  for (let i = 0; i < beads; i++) {
    const f = (i + 0.5) / beads;
    const jitter = (hash01(seed, 100 + i) - 0.5) * thick * 0.55;
    const px = x1 + dx * f + nx * jitter;
    const py = y1 + dy * f + ny * jitter;
    const r = thick * (0.10 + hash01(seed, 110 + i) * 0.09);
    if (hash01(seed, 115 + i) < 0.30) {
      // Barnacle: pale ring with a dark pore.
      fillCircle(ctx, px, py, r * 1.25, rgba(pal.sand, 0.85));
      fillCircle(ctx, px, py, r * 0.55, rgba(pal.deep, 0.75));
    } else {
      // Polyp bead with a lit crown.
      fillCircle(ctx, px, py, r, rgba(pal.wallGlow, 0.85));
      fillCircle(ctx, px - r * 0.35, py - r * 0.35, r * 0.45, 'rgba(255,255,255,0.92)');
    }
  }

  // 8) Little coral buds sprouting toward the light.
  for (let i = 0; i < 2; i++) {
    if (hash01(seed, 130 + i) >= 0.38) continue;
    const f = 0.28 + hash01(seed, 132 + i) * 0.44;
    const bx = x1 + dx * f + nx * lift * thick * 0.40;
    const by = y1 + dy * f + ny * lift * thick * 0.40;
    const tx = bx + nx * lift * thick * 0.40 + (dx / len) * thick * 0.15;
    const ty = by + ny * lift * thick * 0.40 + (dy / len) * thick * 0.15 - thick * 0.08;
    ctx.strokeStyle = rgba(pal.wall, 0.9);
    ctx.lineWidth = Math.max(1.4, thick * 0.15);
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(bx + nx * lift * thick * 0.3, by + ny * lift * thick * 0.3 - thick * 0.08, tx, ty);
    ctx.stroke();
    fillCircle(ctx, tx, ty, thick * 0.17, rgba(pal.wallGlow, 0.95));
    fillCircle(ctx, tx - thick * 0.05, ty - thick * 0.06, thick * 0.07,
               'rgba(255,255,255,0.95)');
  }

  // 9) Occasional accent gem nestled in the coral, with a real halo.
  if (hash01(seed, 120) < 0.34) {
    const f = 0.25 + hash01(seed, 121) * 0.5;
    const px = x1 + dx * f;
    const py = y1 + dy * f;
    const r = thick * 0.21;
    glowHalo(ctx, px, py, r * 3.4, pal.accent, 0.44);
    fillCircle(ctx, px, py, r, pal.accent);
    fillCircle(ctx, px - r * 0.35, py - r * 0.35, r * 0.4, 'rgba(255,255,255,0.95)');
  }

  ctx.restore();
}

export function drawWallSegment(ctx, x1, y1, x2, y2, s, palette, explored) {
  const pal = palette || PALETTES[0];
  const seed = Math.round(x1 * 3 + y1 * 5 + x2 * 7 + y2 * 11);
  const pad = Math.ceil(Math.max(5.5, s * 0.245) * 1.7);
  const minX = Math.min(x1, x2) - pad;
  const minY = Math.min(y1, y2) - pad;
  const key = [x1, y1, x2, y2, s, explored ? 1 : 0, paletteKey(pal)].join('|');
  const sprite = cachedSprite(WALL_SPRITES, key,
    Math.abs(x2 - x1) + pad * 2, Math.abs(y2 - y1) + pad * 2,
    (g) => paintWallSegment(g, x1 - minX, y1 - minY, x2 - minX, y2 - minY,
                            s, pal, explored, seed));
  if (!sprite) {
    paintWallSegment(ctx, x1, y1, x2, y2, s, pal, explored, seed);
    return;
  }
  ctx.drawImage(sprite, minX, minY);
}

// ---------------------------------------------------------------------------
// Pearl — a glowing pearl resting in an open scallop shell
// ---------------------------------------------------------------------------

export function drawPearl(ctx, cx, cy, s, t) {
  const bob = Math.sin(t * 2.2 + cx * 0.05) * s * 0.035;
  const y = cy + bob;
  const r = s * 0.22; // pearl radius
  ctx.save();

  // Halo + soft shadow pool on the floor.
  layeredGlow(ctx, cx, y, s * 0.62, '#ffd6ec', 0.62);
  glowHalo(ctx, cx, y, s * 0.34, '#a5d8f5', 0.35);
  ctx.fillStyle = 'rgba(0,10,25,0.30)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + s * 0.30, s * 0.30, s * 0.09, 0, 0, TAU);
  ctx.fill();

  // Upper shell, tilted open behind the pearl.
  ctx.save();
  ctx.translate(cx, y + r * 0.55);
  ctx.rotate(-0.5 + Math.sin(t * 2.2 + cx * 0.05) * 0.05);
  const upper = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.9);
  upper.addColorStop(0, '#f9a8d4');
  upper.addColorStop(0.7, '#c0267a');
  upper.addColorStop(1, '#7e1550');
  ctx.fillStyle = upper;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.arc(0, 0, r * 1.85, Math.PI * 1.08, Math.PI * 1.92);
  ctx.closePath();
  ctx.fill();
  // Shell ridges.
  ctx.strokeStyle = 'rgba(255,220,240,0.45)';
  ctx.lineWidth = Math.max(1, s * 0.018);
  for (let i = 0; i < 5; i++) {
    const a = Math.PI * (1.16 + i * 0.17);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * r * 1.8, Math.sin(a) * r * 1.8);
    ctx.stroke();
  }
  ctx.restore();

  // The pearl itself: iridescent sphere.
  const pearl = ctx.createRadialGradient(
    cx - r * 0.38, y - r * 0.42, r * 0.08, cx, y, r * 1.05);
  pearl.addColorStop(0, '#ffffff');
  pearl.addColorStop(0.35, '#fdf2f8');
  pearl.addColorStop(0.68, '#f9c6e0');
  pearl.addColorStop(0.9, '#a5d8f5');
  pearl.addColorStop(1, '#7fb6dd');
  ctx.fillStyle = pearl;
  circle(ctx, cx, y, r);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = Math.max(1, s * 0.016);
  ctx.stroke();
  // Specular dot + crescent bounce-light.
  fillCircle(ctx, cx - r * 0.36, y - r * 0.42, r * 0.20, 'rgba(255,255,255,0.98)');
  ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  ctx.lineWidth = Math.max(1.2, s * 0.026);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, y, r * 0.8, Math.PI * 0.25, Math.PI * 0.72);
  ctx.stroke();

  // Lower shell cupping the pearl, scalloped rim.
  const lower = ctx.createLinearGradient(cx, y, cx, y + r * 1.6);
  lower.addColorStop(0, '#f472b6');
  lower.addColorStop(1, '#9d1c64');
  ctx.fillStyle = lower;
  ctx.beginPath();
  ctx.moveTo(cx - r * 1.7, y + r * 0.35);
  const scallops = 6;
  for (let i = 0; i < scallops; i++) {
    const fx = cx - r * 1.7 + (i + 0.5) * (r * 3.4 / scallops);
    ctx.quadraticCurveTo(fx, y + r * 0.95,
                         cx - r * 1.7 + (i + 1) * (r * 3.4 / scallops), y + r * 0.35);
  }
  ctx.quadraticCurveTo(cx, y + r * 2.1, cx - r * 1.7, y + r * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,214,236,0.6)';
  ctx.lineWidth = Math.max(1, s * 0.016);
  ctx.stroke();

  // Iridescent sheen arcs wrapping the pearl (pink / cyan / gold).
  ctx.lineCap = 'round';
  for (const [style, a0, a1] of [['rgba(249,168,212,0.65)', Math.PI * 1.12, Math.PI * 1.62],
                                 ['rgba(125,211,252,0.60)', Math.PI * 0.08, Math.PI * 0.52],
                                 ['rgba(253,224,171,0.55)', Math.PI * 1.72, Math.PI * 2.02]]) {
    ctx.strokeStyle = style;
    ctx.lineWidth = Math.max(1.2, s * 0.030);
    ctx.beginPath();
    ctx.arc(cx, y, r * 0.92, a0 + Math.sin(t * 1.7 + cx * 0.05) * 0.12,
            a1 + Math.sin(t * 1.7 + cx * 0.05) * 0.12);
    ctx.stroke();
  }
  sparkle(ctx, cx + r * 1.15, y - r * 1.1, s * 0.11, t, cx * 0.1, '#ffffff');
  sparkle(ctx, cx + r * 0.4, y - r * 1.55, s * 0.075, t, cx * 0.1 + 4.4, '#ffffff');
  sparkle(ctx, cx - r * 1.3, y - r * 0.4, s * 0.08, t, cx * 0.1 + 2.4, '#ffe4f1');

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Tide key — ornate golden key with a cyan gem, slowly turning
// ---------------------------------------------------------------------------

export function drawKey(ctx, cx, cy, s, t) {
  const bob = Math.sin(t * 2.6 + cx * 0.04) * s * 0.045;
  const y = cy + bob;
  ctx.save();
  ctx.translate(cx, y);
  ctx.rotate(-0.62 + Math.sin(t * 1.8) * 0.10);

  layeredGlow(ctx, 0, 0, s * 0.64, '#ffd166', 0.66);
  glowHalo(ctx, -s * 0.24, 0, s * 0.30, '#22d3ee', 0.40);

  const gold = ctx.createLinearGradient(-s * 0.3, -s * 0.3, s * 0.35, s * 0.3);
  gold.addColorStop(0, '#fff3c4');
  gold.addColorStop(0.35, '#ffd166');
  gold.addColorStop(0.7, '#f59e0b');
  gold.addColorStop(1, '#b45309');

  // Bow (handle ring) with a gem heart.
  ctx.strokeStyle = gold;
  ctx.lineWidth = s * 0.105;
  circle(ctx, -s * 0.24, 0, s * 0.175);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = Math.max(1, s * 0.022);
  ctx.beginPath();
  ctx.arc(-s * 0.24, 0, s * 0.175, Math.PI * 1.05, Math.PI * 1.55);
  ctx.stroke();
  // Cyan tide-gem set in the bow.
  const gem = ctx.createRadialGradient(
    -s * 0.27, -s * 0.035, 1, -s * 0.24, 0, s * 0.105);
  gem.addColorStop(0, '#ecfeff');
  gem.addColorStop(0.45, '#22d3ee');
  gem.addColorStop(1, '#0369a1');
  ctx.fillStyle = gem;
  ctx.beginPath();
  ctx.moveTo(-s * 0.24, -s * 0.105);
  ctx.lineTo(-s * 0.145, 0);
  ctx.lineTo(-s * 0.24, s * 0.105);
  ctx.lineTo(-s * 0.335, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.8)';
  ctx.lineWidth = Math.max(1, s * 0.014);
  ctx.stroke();

  // Gem facet lines.
  ctx.strokeStyle = 'rgba(255,255,255,0.65)';
  ctx.lineWidth = Math.max(0.8, s * 0.012);
  ctx.beginPath();
  ctx.moveTo(-s * 0.24, -s * 0.105);
  ctx.lineTo(-s * 0.24, s * 0.105);
  ctx.moveTo(-s * 0.335, 0);
  ctx.lineTo(-s * 0.145, 0);
  ctx.stroke();

  // Collar, shaft and teeth.
  ctx.fillStyle = gold;
  roundedRectPath(ctx, -s * 0.085, -s * 0.085, s * 0.07, s * 0.17, s * 0.03);
  ctx.fill();
  roundedRectPath(ctx, -s * 0.05, -s * 0.045, s * 0.42, s * 0.09, s * 0.04);
  ctx.fill();
  roundedRectPath(ctx, s * 0.20, s * 0.02, s * 0.075, s * 0.17, s * 0.03);
  ctx.fill();
  roundedRectPath(ctx, s * 0.325, s * 0.02, s * 0.075, s * 0.23, s * 0.03);
  ctx.fill();
  // Shaft highlight.
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = Math.max(1.2, s * 0.026);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-s * 0.03, -s * 0.022);
  ctx.lineTo(s * 0.34, -s * 0.022);
  ctx.stroke();

  ctx.restore();

  sparkle(ctx, cx + s * 0.30, y - s * 0.30, s * 0.12, t, 1.1, '#fff7d6');
  sparkle(ctx, cx - s * 0.34, y + s * 0.22, s * 0.09, t, 3.6, '#ffe9a8');
}

// ---------------------------------------------------------------------------
// Exit gate — the golden light-door. Deliberately the brightest, warmest
// object on screen so the goal reads instantly in any screenshot.
// (game.js draws the EXIT label; this paints the gate itself.)
// ---------------------------------------------------------------------------

function archPath(ctx, cx, baseY, w, h) {
  const r = w / 2;
  const springY = baseY - h + r; // where the arch curve begins
  ctx.beginPath();
  ctx.moveTo(cx - r, baseY);
  ctx.lineTo(cx - r, springY);
  ctx.arc(cx, springY, r, Math.PI, 0);
  ctx.lineTo(cx + r, baseY);
  ctx.closePath();
}

export function drawExitGate(ctx, cx, cy, s, t, unlocked) {
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.4);
  const gateW = s * 0.78;
  const gateH = s * 0.98;
  const baseY = cy + s * 0.47;
  ctx.save();

  // 1) Big warm halo — nothing else on screen glows gold this wide.
  layeredGlow(ctx, cx, cy, s * (unlocked ? 1.18 + pulse * 0.14 : 0.92),
              '#ffb703', unlocked ? 0.72 : 0.48);
  glowHalo(ctx, cx, cy - s * 0.1, s * 0.55, '#fff3c4', unlocked ? 0.55 : 0.30);

  // 2) Rotating light rays when open (gentle fan when still locked).
  ctx.save();
  ctx.translate(cx, cy - s * 0.05);
  ctx.globalCompositeOperation = 'lighter';
  const rays = 16;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * TAU + t * (unlocked ? 0.35 : 0.08);
    const len = s * (unlocked ? 0.92 + pulse * 0.16 : 0.64);
    const spread = 0.055;
    const rayGrad = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    rayGrad.addColorStop(0, `rgba(255,214,110,${unlocked ? 0.40 : 0.17})`);
    rayGrad.addColorStop(1, 'rgba(255,214,110,0)');
    ctx.fillStyle = rayGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a - spread) * len, Math.sin(a - spread) * len);
    ctx.lineTo(Math.cos(a + spread) * len, Math.sin(a + spread) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // 2b) Warm light spilling across the floor in front of the gate.
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const spill = ctx.createRadialGradient(cx, baseY, s * 0.05, cx, baseY, s * 0.95);
  spill.addColorStop(0, `rgba(255,205,110,${unlocked ? 0.42 : 0.22})`);
  spill.addColorStop(1, 'rgba(255,205,110,0)');
  ctx.fillStyle = spill;
  ctx.beginPath();
  ctx.ellipse(cx, baseY, s * 0.95, s * 0.42, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  // 3) Stone step the gate stands on.
  ctx.fillStyle = 'rgba(6,24,44,0.85)';
  ctx.beginPath();
  ctx.ellipse(cx, baseY + s * 0.035, gateW * 0.72, s * 0.10, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,205,110,0.35)';
  ctx.beginPath();
  ctx.ellipse(cx, baseY + s * 0.01, gateW * 0.62, s * 0.075, 0, 0, TAU);
  ctx.fill();

  // 4) Portal interior, clipped to the arch.
  ctx.save();
  archPath(ctx, cx, baseY, gateW, gateH);
  ctx.clip();
  const portal = ctx.createRadialGradient(
    cx, cy - s * 0.08, s * 0.05, cx, cy, gateH * 0.72);
  if (unlocked) {
    portal.addColorStop(0, '#ffffff');
    portal.addColorStop(0.30, '#fff3c4');
    portal.addColorStop(0.62, '#ffd166');
    portal.addColorStop(0.88, '#f59e0b');
    portal.addColorStop(1, '#b45309');
  } else {
    portal.addColorStop(0, '#bfe9f5');
    portal.addColorStop(0.35, '#3d8fae');
    portal.addColorStop(0.75, '#14506e');
    portal.addColorStop(1, '#082a42');
  }
  ctx.fillStyle = portal;
  ctx.fillRect(cx - gateW / 2, baseY - gateH, gateW, gateH);

  // Swirling current rings inside the portal.
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const rr = gateW * (0.16 + i * 0.13);
    const start = t * (unlocked ? 1.5 : 0.5) * (i % 2 === 0 ? 1 : -1) + i * 2.1;
    ctx.strokeStyle = unlocked
      ? `rgba(255,255,255,${0.75 - i * 0.18})`
      : `rgba(190,240,255,${0.40 - i * 0.09})`;
    ctx.lineWidth = Math.max(1.6, s * (0.045 - i * 0.009));
    ctx.beginPath();
    ctx.arc(cx, cy - s * 0.06, rr, start, start + Math.PI * 1.25);
    ctx.stroke();
  }
  // Rising motes of light.
  for (let i = 0; i < 9; i++) {
    const fx = (hash01(i, 201) - 0.5) * gateW * 0.8;
    const rise = ((hash01(i, 202) + t * (unlocked ? 0.30 : 0.12)) % 1);
    const py = baseY - rise * gateH * 0.92;
    const a = Math.sin(rise * Math.PI) * (unlocked ? 0.95 : 0.5);
    fillCircle(ctx, cx + fx + Math.sin(t * 2 + i * 2.4) * s * 0.02, py,
               Math.max(1.1, s * 0.028), `rgba(255,250,220,${a.toFixed(3)})`);
  }
  // Vertical sheen down the middle of the doorway.
  const sheen = ctx.createLinearGradient(cx - gateW * 0.2, 0, cx + gateW * 0.2, 0);
  sheen.addColorStop(0, 'rgba(255,255,255,0)');
  sheen.addColorStop(0.5, unlocked ? 'rgba(255,255,255,0.38)' : 'rgba(255,255,255,0.14)');
  sheen.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sheen;
  ctx.fillRect(cx - gateW / 2, baseY - gateH, gateW, gateH);
  ctx.restore();

  // 5) Golden frame: outer dark edge, bright body, white-hot rim.
  //    (One of only two shadowBlur users in the file.)
  ctx.save();
  ctx.shadowColor = 'rgba(255,183,3,0.85)';
  ctx.shadowBlur = s * (unlocked ? 0.34 + pulse * 0.10 : 0.20);
  archPath(ctx, cx, baseY, gateW, gateH);
  ctx.strokeStyle = '#8a5200';
  ctx.lineWidth = s * 0.145;
  ctx.stroke();
  const frame = ctx.createLinearGradient(cx, baseY - gateH, cx, baseY);
  frame.addColorStop(0, '#fff3c4');
  frame.addColorStop(0.45, '#ffd166');
  frame.addColorStop(1, '#e08a00');
  ctx.strokeStyle = frame;
  ctx.lineWidth = s * 0.105;
  ctx.stroke();
  ctx.restore();
  archPath(ctx, cx, baseY, gateW, gateH);
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = Math.max(1.2, s * 0.024);
  ctx.stroke();

  // 6) Pillars with capitals and bases.
  for (const side of [-1, 1]) {
    const px = cx + side * gateW * 0.5;
    const pillar = ctx.createLinearGradient(px - s * 0.07, 0, px + s * 0.07, 0);
    pillar.addColorStop(0, '#b45309');
    pillar.addColorStop(0.45, '#ffd166');
    pillar.addColorStop(1, '#92400e');
    ctx.fillStyle = pillar;
    roundedRectPath(ctx, px - s * 0.062, baseY - gateH * 0.62, s * 0.124, gateH * 0.62, s * 0.04);
    ctx.fill();
    // Capital + base blocks.
    ctx.fillStyle = '#f5b93f';
    roundedRectPath(ctx, px - s * 0.095, baseY - gateH * 0.66, s * 0.19, s * 0.085, s * 0.03);
    ctx.fill();
    roundedRectPath(ctx, px - s * 0.095, baseY - s * 0.075, s * 0.19, s * 0.085, s * 0.03);
    ctx.fill();
    // Coral sprig hugging each pillar foot.
    fillCircle(ctx, px + side * s * 0.10, baseY - s * 0.03, s * 0.045, '#ff6b5e');
    fillCircle(ctx, px + side * s * 0.14, baseY - s * 0.075, s * 0.034, '#ffb199');
    fillCircle(ctx, px + side * s * 0.065, baseY - s * 0.085, s * 0.028, '#ffd166');
  }

  // 7) Gems set along the arch, crown gem largest.
  const springY = baseY - gateH + gateW / 2;
  for (let i = 0; i < 5; i++) {
    const a = Math.PI + (i / 4) * Math.PI;
    const gx = cx + Math.cos(a) * gateW * 0.5;
    const gy = springY + Math.sin(a) * gateW * 0.5;
    const gr = s * (i === 2 ? 0.075 : 0.048);
    glowHalo(ctx, gx, gy, gr * 2.6, i === 2 ? '#f472b6' : '#22d3ee', 0.45);
    const gem = ctx.createRadialGradient(gx - gr * 0.3, gy - gr * 0.3, 1, gx, gy, gr);
    gem.addColorStop(0, '#ecfeff');
    gem.addColorStop(0.5, i === 2 ? '#f472b6' : '#22d3ee');
    gem.addColorStop(1, i === 2 ? '#9d174d' : '#0369a1');
    ctx.fillStyle = gem;
    ctx.beginPath();
    ctx.moveTo(gx, gy - gr);
    ctx.lineTo(gx + gr * 0.78, gy);
    ctx.lineTo(gx, gy + gr);
    ctx.lineTo(gx - gr * 0.78, gy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = Math.max(1, s * 0.014);
    ctx.stroke();
  }

  if (!unlocked) {
    // 8a) Locked: crossed chains + a chunky golden padlock.
    ctx.strokeStyle = 'rgba(30,41,59,0.9)';
    ctx.lineWidth = Math.max(2, s * 0.05);
    ctx.lineCap = 'round';
    ctx.setLineDash([s * 0.075, s * 0.05]);
    ctx.beginPath();
    ctx.moveTo(cx - gateW * 0.42, cy - gateH * 0.34);
    ctx.lineTo(cx + gateW * 0.42, cy + gateH * 0.30);
    ctx.moveTo(cx + gateW * 0.42, cy - gateH * 0.34);
    ctx.lineTo(cx - gateW * 0.42, cy + gateH * 0.30);
    ctx.stroke();
    ctx.setLineDash([]);
    // Shackle.
    ctx.strokeStyle = '#e5e7eb';
    ctx.lineWidth = s * 0.055;
    ctx.beginPath();
    ctx.arc(cx, cy - s * 0.045, s * 0.115, Math.PI, 0);
    ctx.stroke();
    // Lock body.
    const lockBody = ctx.createLinearGradient(cx, cy - s * 0.05, cx, cy + s * 0.24);
    lockBody.addColorStop(0, '#ffe9a8');
    lockBody.addColorStop(0.5, '#f5b93f');
    lockBody.addColorStop(1, '#b45309');
    ctx.fillStyle = lockBody;
    roundedRectPath(ctx, cx - s * 0.16, cy - s * 0.05, s * 0.32, s * 0.29, s * 0.055);
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,53,15,0.8)';
    ctx.lineWidth = Math.max(1.2, s * 0.02);
    ctx.stroke();
    // Keyhole.
    fillCircle(ctx, cx, cy + s * 0.055, s * 0.045, '#451a03');
    ctx.fillStyle = '#451a03';
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.026, cy + s * 0.07);
    ctx.lineTo(cx + s * 0.026, cy + s * 0.07);
    ctx.lineTo(cx + s * 0.04, cy + s * 0.16);
    ctx.lineTo(cx - s * 0.04, cy + s * 0.16);
    ctx.closePath();
    ctx.fill();
  } else {
    // 8b) Open: white-hot core + celebratory sparkles.
    glowHalo(ctx, cx, cy - s * 0.06, s * 0.42, '#ffffff', 0.55 + pulse * 0.2);
    sparkle(ctx, cx - gateW * 0.62, cy - gateH * 0.42, s * 0.13, t, 0.4, '#fff7d6');
    sparkle(ctx, cx + gateW * 0.62, cy - gateH * 0.30, s * 0.11, t, 2.2, '#ffe9a8');
    sparkle(ctx, cx + gateW * 0.55, cy + gateH * 0.28, s * 0.09, t, 4.1, '#ffffff');
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Player — a glass diving orb with a glowing core and a little fin
// ---------------------------------------------------------------------------

export function drawPlayer(ctx, cx, cy, s, t, dirX, dirY) {
  const bob = Math.sin(t * 3.0) * s * 0.03;
  const y = cy + bob;
  const r = s * 0.31;
  const dx = clamp(dirX || 0, -1, 1);
  const dy = clamp(dirY || 0, -1, 1);
  ctx.save();

  // Halo + floor shadow.
  layeredGlow(ctx, cx, y, s * 0.84, '#38e1ff', 0.60);
  glowHalo(ctx, cx, y, s * 0.42, '#ffffff', 0.30);
  ctx.fillStyle = 'rgba(0,10,25,0.32)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + s * 0.36, s * 0.27, s * 0.08, 0, 0, TAU);
  ctx.fill();

  // Bubble trail drifting up behind the orb.
  for (let i = 0; i < 7; i++) {
    const rise = ((t * 0.55 + i * 0.155) % 1);
    const bx = cx - dx * r * (0.9 + rise * 0.8) + Math.sin(t * 4 + i * 2.1) * s * 0.03;
    const by = y + r * 0.55 - rise * s * 0.55;
    const br = s * (0.028 + rise * 0.035);
    ctx.strokeStyle = `rgba(205,245,255,${(0.75 * (1 - rise)).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, s * 0.016);
    circle(ctx, bx, by, br);
    ctx.stroke();
    fillCircle(ctx, bx - br * 0.35, by - br * 0.35, br * 0.28,
               `rgba(255,255,255,${(0.9 * (1 - rise)).toFixed(3)})`);
  }

  // Rotating halo arcs around the orb — a diver's light ring.
  ctx.save();
  ctx.strokeStyle = 'rgba(140,240,255,0.55)';
  ctx.lineWidth = Math.max(1.6, s * 0.030);
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const start = t * 1.9 + i * (TAU / 3);
    ctx.beginPath();
    ctx.arc(cx, y, r * 1.24, start, start + 1.15);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,209,102,0.40)';
  ctx.lineWidth = Math.max(1.2, s * 0.020);
  for (let i = 0; i < 2; i++) {
    const start = -t * 1.3 + i * Math.PI + 0.6;
    ctx.beginPath();
    ctx.arc(cx, y, r * 1.38, start, start + 0.8);
    ctx.stroke();
  }
  ctx.restore();

  // Little fin tail opposite the swim direction, wagging.
  const tailAngle = Math.atan2(dy, dx) + Math.PI;
  const wag = Math.sin(t * 9) * 0.28;
  ctx.save();
  ctx.translate(cx + Math.cos(tailAngle) * r * 0.88,
                y + Math.sin(tailAngle) * r * 0.88);
  ctx.rotate(tailAngle + wag);
  const fin = ctx.createLinearGradient(0, 0, r * 0.85, 0);
  fin.addColorStop(0, '#fb923c');
  fin.addColorStop(1, '#f43f5e');
  ctx.fillStyle = fin;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(r * 0.55, -r * 0.52, r * 0.9, -r * 0.42);
  ctx.quadraticCurveTo(r * 0.62, 0, r * 0.9, r * 0.42);
  ctx.quadraticCurveTo(r * 0.55, r * 0.52, 0, 0);
  ctx.fill();
  // Fin rays.
  ctx.strokeStyle = 'rgba(255,237,213,0.65)';
  ctx.lineWidth = Math.max(1, s * 0.018);
  ctx.lineCap = 'round';
  for (const f of [-0.30, 0, 0.30]) {
    ctx.beginPath();
    ctx.moveTo(r * 0.12, 0);
    ctx.quadraticCurveTo(r * 0.55, f * r * 0.8, r * 0.86, f * r * 1.25);
    ctx.stroke();
  }
  ctx.restore();

  // Glass orb body. (Second and last shadowBlur user.)
  ctx.save();
  ctx.shadowColor = 'rgba(56,225,255,0.8)';
  ctx.shadowBlur = s * 0.26;
  const orb = ctx.createRadialGradient(
    cx - r * 0.38, y - r * 0.42, r * 0.1, cx, y, r * 1.08);
  orb.addColorStop(0, '#ffffff');
  orb.addColorStop(0.28, '#c8f6ff');
  orb.addColorStop(0.62, '#38c8e8');
  orb.addColorStop(0.88, '#0e7fb8');
  orb.addColorStop(1, '#075e8c');
  ctx.fillStyle = orb;
  circle(ctx, cx, y, r);
  ctx.fill();
  ctx.restore();

  // Warm glowing core inside the glass (the diver's lamp-heart).
  const corePulse = 0.5 + 0.5 * Math.sin(t * 3.4);
  glowHalo(ctx, cx + dx * r * 0.12, y + r * 0.18, r * (0.62 + corePulse * 0.1),
           '#ffd166', 0.75);
  fillCircle(ctx, cx + dx * r * 0.12, y + r * 0.20, r * 0.20, '#fff3c4');

  // Face: eyes look toward the swim direction, rosy cheeks, small smile.
  const lookX = dx * r * 0.20;
  const lookY = dy * r * 0.14;
  for (const side of [-1, 1]) {
    const ex = cx + side * r * 0.34 + lookX;
    const ey = y - r * 0.10 + lookY;
    fillCircle(ctx, ex, ey, r * 0.155, '#ffffff');
    fillCircle(ctx, ex + dx * r * 0.05, ey + dy * r * 0.04, r * 0.095, '#0b2a44');
    fillCircle(ctx, ex + dx * r * 0.05 - r * 0.03, ey + dy * r * 0.04 - r * 0.035,
               r * 0.035, '#ffffff');
    fillCircle(ctx, cx + side * r * 0.56 + lookX * 0.6, y + r * 0.16 + lookY,
               r * 0.13, 'rgba(251,113,133,0.55)');
  }
  ctx.strokeStyle = '#0b2a44';
  ctx.lineWidth = Math.max(1.4, s * 0.028);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx + lookX, y + r * 0.08 + lookY, r * 0.22, Math.PI * 0.18, Math.PI * 0.82);
  ctx.stroke();

  // Glass rim + big specular highlight + crescent bounce-light.
  ctx.strokeStyle = 'rgba(230,252,255,0.9)';
  ctx.lineWidth = Math.max(1.4, s * 0.03);
  circle(ctx, cx, y, r);
  ctx.stroke();
  ctx.save();
  ctx.translate(cx - r * 0.42, y - r * 0.48);
  ctx.rotate(-0.6);
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.30, r * 0.15, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = Math.max(1.2, s * 0.026);
  ctx.beginPath();
  ctx.arc(cx, y, r * 0.84, Math.PI * 0.30, Math.PI * 0.78);
  ctx.stroke();
  // Bright rim-light along the top of the glass.
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineWidth = Math.max(1.6, s * 0.034);
  ctx.beginPath();
  ctx.arc(cx, y, r * 0.97, Math.PI * 1.12, Math.PI * 1.72);
  ctx.stroke();
  sparkle(ctx, cx + r * 1.05, y - r * 0.85, s * 0.085, t, 0.8, '#d9fbff');

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Jellyfish — translucent pink bell, wavy tentacles, clearly a hazard
// ---------------------------------------------------------------------------

export function drawJelly(ctx, cx, cy, s, t, seedN) {
  // Per-jelly hue family, picked by seed: rose / violet / magenta.
  const families = [
    { light: '#ffd6ec', mid: '#f472b6', deep: '#be185d', glow: '#ff7ac2' },
    { light: '#e9d5ff', mid: '#a78bfa', deep: '#6d28d9', glow: '#b79cff' },
    { light: '#ffe0e6', mid: '#fb7185', deep: '#be123c', glow: '#ff8fa3' },
  ];
  const fam = families[Math.floor(hash01(seedN, 301) * families.length) % families.length];
  const phase = hash01(seedN, 302) * TAU;
  const pulse = Math.sin(t * 2.6 + phase);           // swim pulse -1..1
  const bob = pulse * s * 0.045;
  const y = cy + bob;
  const bellW = s * 0.34 * (1 - pulse * 0.07);       // bell squeezes as it pulses
  const bellH = s * 0.30 * (1 + pulse * 0.10);
  ctx.save();

  layeredGlow(ctx, cx, y, s * 0.74, fam.glow, 0.52);
  glowHalo(ctx, cx, y - bellH * 0.3, s * 0.36, '#ffffff', 0.28);
  ctx.fillStyle = 'rgba(0,10,25,0.26)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + s * 0.40, s * 0.24, s * 0.07, 0, 0, TAU);
  ctx.fill();

  // Tentacles first (behind the bell): five wavy strands + two oral arms.
  ctx.lineCap = 'round';
  for (let i = 0; i < 5; i++) {
    const fx = (i - 2) / 2; // -1..1 across the bell
    const startX = cx + fx * bellW * 0.78;
    const startY = y + bellH * 0.55;
    const len = s * (0.34 + hash01(seedN, 310 + i) * 0.14);
    const wave = Math.sin(t * 3.4 + phase + i * 1.25) * s * 0.055;
    // Glow under-stroke, then the tentacle itself.
    for (const [style, width] of [[rgba(fam.glow, 0.30), s * 0.078],
                                  [rgba(fam.mid, 0.78), s * 0.038]]) {
      ctx.strokeStyle = style;
      ctx.lineWidth = Math.max(1.6, width);
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.bezierCurveTo(startX + wave, startY + len * 0.35,
                        startX - wave, startY + len * 0.7,
                        startX + wave * 1.4, startY + len);
      ctx.stroke();
    }
    // Sting bead at the tip.
    fillCircle(ctx, startX + wave * 1.4, startY + len, s * 0.030, rgba(fam.light, 0.9));
  }
  for (const side of [-1, 1]) {
    const startX = cx + side * bellW * 0.30;
    const startY = y + bellH * 0.6;
    const wave = Math.sin(t * 3.0 + phase + side) * s * 0.04;
    ctx.strokeStyle = rgba(fam.deep, 0.65);
    ctx.lineWidth = Math.max(2.4, s * 0.062);
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(startX + wave, startY + s * 0.20,
                         startX - wave, startY + s * 0.36);
    ctx.stroke();
  }

  // Bell dome with scalloped skirt.
  const bell = ctx.createRadialGradient(
    cx - bellW * 0.35, y - bellH * 0.55, bellW * 0.12, cx, y, bellW * 1.25);
  bell.addColorStop(0, rgba(fam.light, 0.96));
  bell.addColorStop(0.45, rgba(fam.mid, 0.88));
  bell.addColorStop(0.85, rgba(fam.deep, 0.90));
  bell.addColorStop(1, rgba(fam.deep, 0.96));
  ctx.fillStyle = bell;
  ctx.beginPath();
  ctx.moveTo(cx - bellW, y + bellH * 0.55);
  ctx.bezierCurveTo(cx - bellW, y - bellH * 0.85,
                    cx - bellW * 0.45, y - bellH * 1.25,
                    cx, y - bellH * 1.25);
  ctx.bezierCurveTo(cx + bellW * 0.45, y - bellH * 1.25,
                    cx + bellW, y - bellH * 0.85,
                    cx + bellW, y + bellH * 0.55);
  const scallops = 5;
  for (let i = 0; i < scallops; i++) {
    const fx = cx + bellW - (i + 0.5) * (bellW * 2 / scallops);
    ctx.quadraticCurveTo(fx, y + bellH * 0.95,
                         cx + bellW - (i + 1) * (bellW * 2 / scallops), y + bellH * 0.55);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = rgba(fam.light, 0.75);
  ctx.lineWidth = Math.max(1.2, s * 0.022);
  ctx.stroke();

  // Translucent inner bell + radial canals seen through the dome.
  ctx.strokeStyle = rgba(fam.light, 0.38);
  ctx.lineCap = 'round';
  for (let i = 1; i <= 3; i++) {
    ctx.lineWidth = Math.max(1, s * 0.020);
    ctx.beginPath();
    ctx.arc(cx, y + bellH * 0.18, bellW * (0.34 + i * 0.20),
            Math.PI * 1.06, Math.PI * 1.94);
    ctx.stroke();
  }
  ctx.strokeStyle = rgba(fam.light, 0.30);
  for (let i = 0; i < 5; i++) {
    const a = Math.PI * (1.14 + i * 0.18);
    ctx.beginPath();
    ctx.moveTo(cx, y - bellH * 0.30);
    ctx.lineTo(cx + Math.cos(a) * bellW * 0.92,
               y - bellH * 0.30 + Math.sin(a) * bellH * 0.95);
    ctx.stroke();
  }

  // Inner organs: glowing core + ring spots seen through the bell.
  glowHalo(ctx, cx, y - bellH * 0.35, bellW * 0.75, '#ffffff', 0.35);
  fillCircle(ctx, cx, y - bellH * 0.30, bellW * 0.30, rgba(fam.light, 0.85));
  fillCircle(ctx, cx, y - bellH * 0.30, bellW * 0.16, 'rgba(255,255,255,0.9)');
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + phase;
    fillCircle(ctx, cx + Math.cos(a) * bellW * 0.58,
               y - bellH * 0.28 + Math.sin(a) * bellH * 0.42,
               bellW * 0.11, rgba(fam.light, 0.55));
  }

  // Grumpy hazard face: angled brows, dark eyes, wavy mouth.
  for (const side of [-1, 1]) {
    const ex = cx + side * bellW * 0.36;
    const ey = y + bellH * 0.08;
    fillCircle(ctx, ex, ey, bellW * 0.15, '#ffffff');
    fillCircle(ctx, ex, ey + bellW * 0.03, bellW * 0.085, '#2a0a2e');
    fillCircle(ctx, ex - bellW * 0.03, ey - bellW * 0.02, bellW * 0.032, '#ffffff');
    ctx.strokeStyle = rgba(fam.deep, 0.95);
    ctx.lineWidth = Math.max(1.6, s * 0.034);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ex - side * bellW * 0.20, ey - bellW * 0.30);
    ctx.lineTo(ex + side * bellW * 0.16, ey - bellW * 0.14);
    ctx.stroke();
  }
  ctx.strokeStyle = '#2a0a2e';
  ctx.lineWidth = Math.max(1.4, s * 0.028);
  ctx.beginPath();
  const mouthY = y + bellH * 0.42;
  ctx.moveTo(cx - bellW * 0.24, mouthY);
  ctx.quadraticCurveTo(cx - bellW * 0.12, mouthY - bellW * 0.10, cx, mouthY);
  ctx.quadraticCurveTo(cx + bellW * 0.12, mouthY + bellW * 0.10, cx + bellW * 0.24, mouthY);
  ctx.stroke();

  // Glassy highlight on the dome.
  ctx.save();
  ctx.translate(cx - bellW * 0.42, y - bellH * 0.78);
  ctx.rotate(-0.55);
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath();
  ctx.ellipse(0, 0, bellW * 0.30, bellW * 0.14, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Ambient bubbles rising through the whole scene
// ---------------------------------------------------------------------------

export function drawBubbles(ctx, w, h, t) {
  ctx.save();
  const count = 48;
  for (let i = 0; i < count; i++) {
    const speed = 0.035 + hash01(i, 401) * 0.075;      // screen-heights / second
    const rise = ((hash01(i, 402) + t * speed) % 1 + 1) % 1;
    const baseX = hash01(i, 403) * w;
    const wobble = Math.sin(t * (1.6 + hash01(i, 404)) + i * 1.9) * (4 + hash01(i, 405) * 9);
    const bx = baseX + wobble;
    const by = h + 14 - rise * (h + 28);
    const r = 1.8 + hash01(i, 406) * 8.5 + (hash01(i, 407) < 0.12 ? 5 : 0);
    const fade = Math.sin(rise * Math.PI);              // fade in/out at edges

    // Bubble body: faint fill, bright rim, specular dot.
    ctx.fillStyle = `rgba(190,235,255,${(0.07 * fade).toFixed(3)})`;
    circle(ctx, bx, by, r);
    ctx.fill();
    ctx.strokeStyle = `rgba(215,248,255,${(0.55 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, r * 0.16);
    ctx.stroke();
    fillCircle(ctx, bx - r * 0.36, by - r * 0.38, Math.max(0.7, r * 0.24),
               `rgba(255,255,255,${(0.9 * fade).toFixed(3)})`);
    // Small crescent of reflected light along the lower rim.
    ctx.strokeStyle = `rgba(160,225,255,${(0.4 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, r * 0.14);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.78, Math.PI * 0.25, Math.PI * 0.7);
    ctx.stroke();
    // Iridescent pink/cyan sheen on the upper rim.
    ctx.strokeStyle = `rgba(249,168,212,${(0.38 * fade).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, r * 0.12);
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.88, Math.PI * 1.08, Math.PI * 1.52);
    ctx.stroke();
    ctx.strokeStyle = `rgba(125,211,252,${(0.34 * fade).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.88, Math.PI * 1.58, Math.PI * 1.95);
    ctx.stroke();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------
// Road tiles — glowing rewards & dangerous penalties lying in the corridors.
// Shape language, readable in a still screenshot:
//   REWARD  = bright translucent disc, SOLID glowing ring, sparkles.
//   PENALTY = dark disc, rotating DASHED warning ring, no sparkles.
// Icons are hand-drawn paths (no emoji-font reliance). No shadowBlur here:
// tiles can be numerous, so all glow is radial gradients via glowHalo().
// ---------------------------------------------------------------------------

// Shared glowing base disc under a road tile. `warning` switches the solid
// reward ring for a rotating dashed hazard ring on a darker disc.
function drawRoadTileBase(ctx, cx, cy, s, t, glowHex, ringHex, warning) {
  const phase = cx * 0.05 + cy * 0.03; // neighbouring tiles never pulse in sync
  const pulse = 0.5 + 0.5 * Math.sin(t * 2.6 + phase);
  const discR = s * (0.395 + pulse * 0.018);

  // Wide halo so the tile pops against any floor palette.
  layeredGlow(ctx, cx, cy, s * (0.74 + pulse * 0.08), glowHex,
              warning ? 0.52 + pulse * 0.18 : 0.62 + pulse * 0.22);
  glowHalo(ctx, cx, cy, s * 0.40, '#ffffff', warning ? 0.10 : 0.22);

  // Expanding sonar-style pulse ring, fading as it grows.
  const wave = ((t * 0.55 + phase * 0.16) % 1 + 1) % 1;
  ctx.strokeStyle = rgba(ringHex, (1 - wave) * (warning ? 0.45 : 0.55));
  ctx.lineWidth = Math.max(1.4, s * 0.032 * (1 - wave * 0.5));
  circle(ctx, cx, cy, s * (0.40 + wave * 0.20));
  ctx.stroke();
  // Second, slower sonar wave half a cycle behind the first.
  const wave2 = (wave + 0.5) % 1;
  ctx.strokeStyle = rgba(ringHex, (1 - wave2) * (warning ? 0.28 : 0.34));
  ctx.lineWidth = Math.max(1.1, s * 0.024 * (1 - wave2 * 0.5));
  circle(ctx, cx, cy, s * (0.40 + wave2 * 0.20));
  ctx.stroke();

  // Soft shadow pool, then the disc itself.
  ctx.fillStyle = 'rgba(0,10,25,0.30)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + discR * 0.92, discR * 0.82, discR * 0.20, 0, 0, TAU);
  ctx.fill();
  const disc = ctx.createRadialGradient(
    cx - discR * 0.35, cy - discR * 0.4, discR * 0.1, cx, cy, discR);
  if (warning) {
    disc.addColorStop(0, 'rgba(46,16,64,0.88)');
    disc.addColorStop(0.72, 'rgba(24,6,38,0.92)');
    disc.addColorStop(1, 'rgba(10,2,20,0.95)');
  } else {
    disc.addColorStop(0, rgba(glowHex, 0.52));
    disc.addColorStop(0.68, rgba(glowHex, 0.30));
    disc.addColorStop(1, rgba(glowHex, 0.14));
  }
  ctx.fillStyle = disc;
  circle(ctx, cx, cy, discR);
  ctx.fill();
  // Seeded-looking dot texture inside the disc (phase from position).
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + phase;
    fillCircle(ctx, cx + Math.cos(a) * discR * 0.78, cy + Math.sin(a) * discR * 0.78,
               Math.max(0.9, s * 0.020),
               warning ? rgba(ringHex, 0.35) : 'rgba(255,255,255,0.38)');
  }
  // Soft top-light sheen across the disc.
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = Math.max(1.2, s * 0.026);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx, cy, discR * 0.88, Math.PI * 1.12, Math.PI * 1.62);
  ctx.stroke();

  // The ring: solid + white inner hairline for rewards, rotating dashes
  // for penalties — the fastest good/bad tell at a glance.
  ctx.lineCap = 'round';
  // Wide soft under-glow so the ring itself appears to emit light.
  ctx.strokeStyle = rgba(ringHex, 0.30);
  ctx.lineWidth = Math.max(3.5, s * 0.115);
  circle(ctx, cx, cy, discR);
  ctx.stroke();
  if (warning) {
    ctx.strokeStyle = rgba(ringHex, 0.95);
    ctx.lineWidth = Math.max(2.2, s * 0.055);
    ctx.setLineDash([s * 0.11, s * 0.07]);
    ctx.lineDashOffset = -t * s * 0.22;
    circle(ctx, cx, cy, discR);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  } else {
    ctx.strokeStyle = rgba(ringHex, 0.95);
    ctx.lineWidth = Math.max(2.2, s * 0.052);
    circle(ctx, cx, cy, discR);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = Math.max(1, s * 0.018);
    circle(ctx, cx, cy, discR - s * 0.045);
    ctx.stroke();
  }
  // Orbiting accents: sparkle motes circling a reward, a counter-rotating
  // dashed warning halo around a penalty.
  if (warning) {
    ctx.strokeStyle = rgba(ringHex, 0.55);
    ctx.lineWidth = Math.max(1.6, s * 0.034);
    ctx.setLineDash([s * 0.055, s * 0.075]);
    ctx.lineDashOffset = t * s * 0.30;
    circle(ctx, cx, cy, discR + s * 0.065);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  } else {
    for (let i = 0; i < 3; i++) {
      const a = t * 1.7 + phase + i * (TAU / 3);
      const px = cx + Math.cos(a) * (discR + s * 0.075);
      const py = cy + Math.sin(a) * (discR + s * 0.075);
      fillCircle(ctx, px, py, s * 0.062, rgba(ringHex, 0.35));
      fillCircle(ctx, px, py, Math.max(1.3, s * 0.026), '#ffffff');
    }
  }
  return discR;
}

// --- Reward icons -----------------------------------------------------------

// Golden five-arm starfish with cream spots, gently rocking.
function drawStarfishIcon(ctx, cx, cy, s, t) {
  const r = s * 0.30;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.sin(t * 1.6 + cx * 0.05) * 0.12);
  const gold = ctx.createRadialGradient(-r * 0.3, -r * 0.35, r * 0.1, 0, 0, r * 1.1);
  gold.addColorStop(0, '#fff3c4');
  gold.addColorStop(0.45, '#ffd166');
  gold.addColorStop(0.82, '#f59e0b');
  gold.addColorStop(1, '#d97706');
  // Rounded arms: quadratic curves through the inner valleys.
  ctx.fillStyle = gold;
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const tipA = (i / 5) * TAU - Math.PI / 2;
    const valA = tipA + TAU / 10;
    const nextA = tipA + TAU / 5;
    const tipX = Math.cos(tipA) * r;
    const tipY = Math.sin(tipA) * r;
    if (i === 0) ctx.moveTo(tipX, tipY);
    ctx.quadraticCurveTo(Math.cos(valA) * r * 0.52, Math.sin(valA) * r * 0.52,
                         Math.cos(nextA) * r, Math.sin(nextA) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,248,220,0.9)';
  ctx.lineWidth = Math.max(1.2, s * 0.022);
  ctx.stroke();
  // Spots marching down each arm + a bright heart.
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    for (const f of [0.42, 0.68]) {
      fillCircle(ctx, Math.cos(a) * r * f, Math.sin(a) * r * f,
                 r * (0.13 - f * 0.05), 'rgba(255,251,235,0.92)');
    }
  }
  fillCircle(ctx, 0, 0, r * 0.20, '#fff7d6');
  fillCircle(ctx, -r * 0.06, -r * 0.07, r * 0.09, '#ffffff');
  ctx.restore();
}

// Cyan triple chevrons racing rightward, lighting up in sequence.
function drawBoostChevronsIcon(ctx, cx, cy, s, t) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Speed streaks trailing behind.
  for (let i = 0; i < 3; i++) {
    const ly = cy + (i - 1) * s * 0.17;
    const slide = ((t * 1.4 + i * 0.33) % 1);
    ctx.strokeStyle = `rgba(103,232,249,${(0.55 * (1 - slide)).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.6, s * 0.035);
    ctx.beginPath();
    ctx.moveTo(cx - s * 0.34 + slide * s * 0.10, ly);
    ctx.lineTo(cx - s * 0.20 + slide * s * 0.10, ly);
    ctx.stroke();
  }
  for (let i = 0; i < 3; i++) {
    const lit = 0.5 + 0.5 * Math.sin(t * 5.2 - i * 1.15);
    const x = cx + (i - 1) * s * 0.185;
    const hgt = s * 0.21;
    const wid = s * 0.13;
    // Dark under-stroke for contrast, then the bright chevron.
    for (const [style, width] of [['rgba(4,47,70,0.85)', s * 0.105],
                                  [`rgba(34,211,238,${(0.55 + lit * 0.45).toFixed(3)})`, s * 0.072]]) {
      ctx.strokeStyle = style;
      ctx.lineWidth = Math.max(2.4, width);
      ctx.beginPath();
      ctx.moveTo(x - wid, cy - hgt);
      ctx.lineTo(x + wid, cy);
      ctx.lineTo(x - wid, cy + hgt);
      ctx.stroke();
    }
    // White-hot core on the leading chevron.
    if (i === 2) {
      ctx.strokeStyle = `rgba(236,254,255,${(0.45 + lit * 0.5).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.4, s * 0.028);
      ctx.beginPath();
      ctx.moveTo(x - wid, cy - hgt);
      ctx.lineTo(x + wid, cy);
      ctx.lineTo(x - wid, cy + hgt);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// Purple sonar: rings expanding from a bright shell-dot at the centre.
function drawSonarRingsIcon(ctx, cx, cy, s, t) {
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < 3; i++) {
    const wave = ((t * 0.62 + i / 3) % 1 + 1) % 1;
    const r = s * (0.07 + wave * 0.27);
    ctx.strokeStyle = `rgba(192,132,252,${(0.95 * (1 - wave * 0.75)).toFixed(3)})`;
    ctx.lineWidth = Math.max(1.8, s * 0.045 * (1 - wave * 0.4));
    circle(ctx, cx, cy, r);
    ctx.stroke();
    ctx.strokeStyle = `rgba(243,232,255,${(0.7 * (1 - wave)).toFixed(3)})`;
    ctx.lineWidth = Math.max(1, s * 0.016);
    circle(ctx, cx, cy, r - s * 0.028);
    ctx.stroke();
  }
  // Centre shell-dot: violet gem with a white spark.
  const gem = ctx.createRadialGradient(cx - s * 0.025, cy - s * 0.03, 1, cx, cy, s * 0.085);
  gem.addColorStop(0, '#faf5ff');
  gem.addColorStop(0.45, '#c084fc');
  gem.addColorStop(1, '#7e22ce');
  ctx.fillStyle = gem;
  circle(ctx, cx, cy, s * 0.080);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = Math.max(1, s * 0.016);
  ctx.stroke();
  fillCircle(ctx, cx - s * 0.028, cy - s * 0.032, s * 0.024, '#ffffff');
  ctx.restore();
}

// Pink heart coral: a beating heart sprouting little coral branches.
function drawHeartCoralIcon(ctx, cx, cy, s, t) {
  const beat = 1 + Math.max(0, Math.sin(t * 3.4 + cx * 0.05)) ** 3 * 0.07;
  const r = s * 0.27 * beat;
  ctx.save();
  ctx.translate(cx, cy - s * 0.02);
  // Coral branches cradling the heart from below.
  ctx.strokeStyle = '#fb7185';
  ctx.lineCap = 'round';
  for (const side of [-1, 1]) {
    ctx.lineWidth = Math.max(2, s * 0.042);
    ctx.beginPath();
    ctx.moveTo(side * r * 0.35, r * 0.95);
    ctx.quadraticCurveTo(side * r * 1.05, r * 0.75, side * r * 1.15, r * 0.15);
    ctx.stroke();
    ctx.lineWidth = Math.max(1.6, s * 0.030);
    ctx.beginPath();
    ctx.moveTo(side * r * 0.85, r * 0.62);
    ctx.quadraticCurveTo(side * r * 1.25, r * 0.55, side * r * 1.32, r * 0.28);
    ctx.stroke();
    fillCircle(ctx, side * r * 1.15, r * 0.12, s * 0.034, '#fecdd3');
    fillCircle(ctx, side * r * 1.32, r * 0.25, s * 0.027, '#fff1f2');
  }
  // The heart itself.
  const heart = ctx.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.12, 0, 0, r * 1.25);
  heart.addColorStop(0, '#ffe4ec');
  heart.addColorStop(0.38, '#f9a8c9');
  heart.addColorStop(0.75, '#ec4899');
  heart.addColorStop(1, '#be185d');
  ctx.fillStyle = heart;
  ctx.beginPath();
  ctx.moveTo(0, r * 0.95);
  ctx.bezierCurveTo(-r * 1.25, r * 0.18, -r * 0.95, -r * 0.95, -r * 0.42, -r * 0.95);
  ctx.bezierCurveTo(-r * 0.12, -r * 0.95, 0, -r * 0.68, 0, -r * 0.48);
  ctx.bezierCurveTo(0, -r * 0.68, r * 0.12, -r * 0.95, r * 0.42, -r * 0.95);
  ctx.bezierCurveTo(r * 0.95, -r * 0.95, r * 1.25, r * 0.18, 0, r * 0.95);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,240,246,0.9)';
  ctx.lineWidth = Math.max(1.2, s * 0.022);
  ctx.stroke();
  // Glossy highlight on the left lobe.
  ctx.save();
  ctx.translate(-r * 0.42, -r * 0.52);
  ctx.rotate(-0.55);
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.beginPath();
  ctx.ellipse(0, 0, r * 0.30, r * 0.15, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.restore();
}

// Amber hourglass pearl: golden caps, glass bulbs, falling sand stream.
function drawHourglassIcon(ctx, cx, cy, s, t) {
  const w = s * 0.21;   // half-width of the glass
  const h = s * 0.30;   // half-height of the glass
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.sin(t * 1.8 + cx * 0.05) * 0.06);
  // Glass bulbs (two triangles joined at a pinched waist).
  const glass = ctx.createLinearGradient(-w, 0, w, 0);
  glass.addColorStop(0, 'rgba(254,243,199,0.30)');
  glass.addColorStop(0.5, 'rgba(255,255,255,0.55)');
  glass.addColorStop(1, 'rgba(254,243,199,0.30)');
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.moveTo(-w, -h);
  ctx.quadraticCurveTo(-w * 0.55, -h * 0.28, 0, 0);
  ctx.quadraticCurveTo(w * 0.55, -h * 0.28, w, -h);
  ctx.closePath();
  ctx.moveTo(-w, h);
  ctx.quadraticCurveTo(-w * 0.55, h * 0.28, 0, 0);
  ctx.quadraticCurveTo(w * 0.55, h * 0.28, w, h);
  ctx.closePath();
  ctx.fill();
  // Sand: draining cone on top, growing pile below, thin falling stream.
  const drain = 0.5 + 0.5 * Math.sin(t * 0.9 + cx * 0.05);
  ctx.fillStyle = '#f59e0b';
  ctx.beginPath();
  ctx.moveTo(-w * 0.82, -h * 0.94);
  ctx.lineTo(w * 0.82, -h * 0.94);
  ctx.lineTo(0, -h * (0.12 + drain * 0.30));
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.moveTo(-w * 0.78, h * 0.94);
  ctx.quadraticCurveTo(0, h * (0.94 - (0.35 + (1 - drain) * 0.35)), w * 0.78, h * 0.94);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(251,191,36,0.95)';
  ctx.lineWidth = Math.max(1.4, s * 0.024);
  ctx.lineCap = 'round';
  ctx.setLineDash([s * 0.035, s * 0.045]);
  ctx.lineDashOffset = -t * s * 0.35;
  ctx.beginPath();
  ctx.moveTo(0, -h * 0.10);
  ctx.lineTo(0, h * 0.62);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  // Glass outline + golden caps and side pillars.
  ctx.strokeStyle = 'rgba(255,251,235,0.95)';
  ctx.lineWidth = Math.max(1.4, s * 0.026);
  ctx.beginPath();
  ctx.moveTo(-w, -h);
  ctx.quadraticCurveTo(-w * 0.55, -h * 0.28, 0, 0);
  ctx.quadraticCurveTo(w * 0.55, -h * 0.28, w, -h);
  ctx.moveTo(-w, h);
  ctx.quadraticCurveTo(-w * 0.55, h * 0.28, 0, 0);
  ctx.quadraticCurveTo(w * 0.55, h * 0.28, w, h);
  ctx.stroke();
  const cap = ctx.createLinearGradient(0, -h - s * 0.07, 0, h + s * 0.07);
  cap.addColorStop(0, '#fff3c4');
  cap.addColorStop(0.5, '#f5b93f');
  cap.addColorStop(1, '#b45309');
  ctx.fillStyle = cap;
  roundedRectPath(ctx, -w * 1.28, -h - s * 0.075, w * 2.56, s * 0.085, s * 0.035);
  ctx.fill();
  roundedRectPath(ctx, -w * 1.28, h - s * 0.01, w * 2.56, s * 0.085, s * 0.035);
  ctx.fill();
  for (const side of [-1, 1]) {
    roundedRectPath(ctx, side * w * 1.16 - s * 0.026, -h, s * 0.052, h * 2, s * 0.024);
    ctx.fill();
  }
  ctx.restore();
}

// --- Penalty icons ----------------------------------------------------------

// Dark spiky urchin with red-tipped spines and angry red eyes.
function drawUrchinIcon(ctx, cx, cy, s, t) {
  const bodyR = s * 0.205;
  ctx.save();
  ctx.translate(cx, cy);
  // Spines first, breathing in and out, each tipped with a red bead.
  ctx.lineCap = 'round';
  const spines = 16;
  for (let i = 0; i < spines; i++) {
    const a = (i / spines) * TAU + Math.sin(t * 2.2 + cx * 0.05) * 0.05;
    const len = s * (0.30 + 0.045 * Math.sin(t * 3.1 + i * 1.7));
    const x1 = Math.cos(a) * bodyR * 0.72;
    const y1 = Math.sin(a) * bodyR * 0.72;
    const x2 = Math.cos(a) * len;
    const y2 = Math.sin(a) * len;
    ctx.strokeStyle = '#1e1033';
    ctx.lineWidth = Math.max(2.4, s * 0.052);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.strokeStyle = '#4c1d95';
    ctx.lineWidth = Math.max(1.4, s * 0.026);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    fillCircle(ctx, x2, y2, s * 0.030, '#ef4444');
    fillCircle(ctx, x2 - s * 0.009, y2 - s * 0.009, s * 0.011, '#fecaca');
  }
  // Body: near-black violet sphere.
  const body = ctx.createRadialGradient(
    -bodyR * 0.35, -bodyR * 0.4, bodyR * 0.1, 0, 0, bodyR * 1.1);
  body.addColorStop(0, '#5b21b6');
  body.addColorStop(0.55, '#2e1065');
  body.addColorStop(1, '#12041f');
  ctx.fillStyle = body;
  circle(ctx, 0, 0, bodyR);
  ctx.fill();
  ctx.strokeStyle = 'rgba(196,181,253,0.55)';
  ctx.lineWidth = Math.max(1.2, s * 0.02);
  ctx.stroke();
  // Angry red eyes + jagged mouth: unmistakably hostile.
  for (const side of [-1, 1]) {
    const ex = side * bodyR * 0.38;
    const ey = -bodyR * 0.18;
    glowHalo(ctx, ex, ey, bodyR * 0.42, '#ef4444', 0.65);
    fillCircle(ctx, ex, ey, bodyR * 0.17, '#fca5a5');
    fillCircle(ctx, ex, ey, bodyR * 0.10, '#dc2626');
    ctx.strokeStyle = '#0b0214';
    ctx.lineWidth = Math.max(1.8, s * 0.04);
    ctx.beginPath();
    ctx.moveTo(ex - side * bodyR * 0.30, ey - bodyR * 0.42);
    ctx.lineTo(ex + side * bodyR * 0.24, ey - bodyR * 0.20);
    ctx.stroke();
  }
  ctx.strokeStyle = '#fca5a5';
  ctx.lineWidth = Math.max(1.6, s * 0.032);
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(-bodyR * 0.42, bodyR * 0.42);
  ctx.lineTo(-bodyR * 0.21, bodyR * 0.24);
  ctx.lineTo(0, bodyR * 0.42);
  ctx.lineTo(bodyR * 0.21, bodyR * 0.24);
  ctx.lineTo(bodyR * 0.42, bodyR * 0.42);
  ctx.stroke();
  ctx.restore();
}

// Violet whirlpool: a two-armed spiral spinning into a dark heart.
function drawWhirlpoolIcon(ctx, cx, cy, s, t) {
  ctx.save();
  ctx.lineCap = 'round';
  // Outer foam arcs sweeping around the funnel.
  for (let i = 0; i < 3; i++) {
    const start = t * 2.4 + i * (TAU / 3);
    ctx.strokeStyle = `rgba(167,139,250,${0.85 - i * 0.18})`;
    ctx.lineWidth = Math.max(2, s * 0.045);
    ctx.beginPath();
    ctx.arc(cx, cy, s * 0.335, start, start + Math.PI * 0.72);
    ctx.stroke();
  }
  // Two spiral arms, drawn in segments so the stroke tapers to the centre.
  for (let arm = 0; arm < 2; arm++) {
    const steps = 26;
    for (let i = 0; i < steps; i++) {
      const f0 = i / steps;
      const f1 = (i + 1) / steps;
      const a0 = arm * Math.PI + f0 * Math.PI * 3.4 - t * 3.0;
      const a1 = arm * Math.PI + f1 * Math.PI * 3.4 - t * 3.0;
      const r0 = s * (0.045 + f0 * 0.27);
      const r1 = s * (0.045 + f1 * 0.27);
      ctx.strokeStyle = arm === 0
        ? `rgba(196,181,253,${(0.35 + f0 * 0.65).toFixed(3)})`
        : `rgba(139,92,246,${(0.35 + f0 * 0.65).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.2, s * (0.018 + f0 * 0.052));
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0);
      ctx.lineTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1);
      ctx.stroke();
    }
  }
  // Dark sucking heart + foam flecks caught in the spin.
  const heart = ctx.createRadialGradient(cx, cy, 1, cx, cy, s * 0.10);
  heart.addColorStop(0, '#0b0218');
  heart.addColorStop(0.75, '#2e1065');
  heart.addColorStop(1, 'rgba(76,29,149,0)');
  ctx.fillStyle = heart;
  circle(ctx, cx, cy, s * 0.10);
  ctx.fill();
  for (let i = 0; i < 5; i++) {
    const a = t * 3.0 + i * 1.9;
    const r = s * (0.16 + (i % 3) * 0.075);
    fillCircle(ctx, cx + Math.cos(a) * r, cy + Math.sin(a) * r,
               s * 0.022, 'rgba(237,233,255,0.9)');
  }
  ctx.restore();
}

// Green kelp snare: wavy strands rising from a tangled loop, ready to grab.
function drawKelpSnareIcon(ctx, cx, cy, s, t) {
  ctx.save();
  ctx.lineCap = 'round';
  const baseY = cy + s * 0.30;
  const greens = ['#16a34a', '#22c55e', '#4ade80', '#15803d'];
  for (let i = 0; i < 4; i++) {
    const fx = (i - 1.5) / 1.5;                    // -1..1 across the tile
    const bx = cx + fx * s * 0.20;
    const len = s * (0.52 + (1 - Math.abs(fx)) * 0.14);
    const sway = Math.sin(t * 2.4 + i * 1.4 + cx * 0.05) * s * 0.075;
    // Dark under-stroke, then the bright blade.
    for (const [style, width] of [['rgba(5,46,22,0.9)', s * 0.085],
                                  [greens[i], s * 0.056]]) {
      ctx.strokeStyle = style;
      ctx.lineWidth = Math.max(2.4, width);
      ctx.beginPath();
      ctx.moveTo(bx, baseY);
      ctx.bezierCurveTo(bx - sway, baseY - len * 0.38,
                        bx + sway, baseY - len * 0.72,
                        bx + sway * 1.5, baseY - len);
      ctx.stroke();
    }
    // Leaf blades alternating up the strand.
    for (let j = 1; j <= 3; j++) {
      const f = j / 3.6;
      const lx = bx + sway * f * 1.2;
      const ly = baseY - len * f;
      const dir = (i + j) % 2 === 0 ? 1 : -1;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(dir * (0.7 + Math.sin(t * 2.4 + i + j) * 0.12));
      ctx.fillStyle = j % 2 === 0 ? '#86efac' : '#4ade80';
      ctx.beginPath();
      ctx.ellipse(dir * s * 0.055, 0, s * 0.062, s * 0.026, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    fillCircle(ctx, bx + sway * 1.5, baseY - len, s * 0.026, '#bbf7d0');
  }
  // The snare loop itself, cinched around the strand bases.
  ctx.strokeStyle = '#14532d';
  ctx.lineWidth = Math.max(2.6, s * 0.06);
  ctx.beginPath();
  ctx.ellipse(cx, baseY + s * 0.015, s * 0.27, s * 0.085, 0, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = '#22c55e';
  ctx.lineWidth = Math.max(1.8, s * 0.036);
  ctx.setLineDash([s * 0.07, s * 0.05]);
  ctx.lineDashOffset = t * s * 0.12;
  ctx.beginPath();
  ctx.ellipse(cx, baseY + s * 0.015, s * 0.27, s * 0.085, 0, 0, TAU);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineDashOffset = 0;
  ctx.restore();
}

// Black-purple ink cloud: a billowing blob with wisps and peeking eyes.
function drawInkCloudIcon(ctx, cx, cy, s, t) {
  const breathe = 1 + Math.sin(t * 2.0 + cx * 0.05) * 0.045;
  ctx.save();
  ctx.translate(cx, cy - s * 0.03);
  ctx.scale(breathe, breathe);
  // Billowing lobes, darkest at the core, violet at the rim.
  const lobes = [
    [0, 0, 0.24], [-0.20, 0.06, 0.17], [0.20, 0.06, 0.17],
    [-0.11, -0.15, 0.16], [0.12, -0.14, 0.15], [0, 0.13, 0.18],
  ];
  for (const [fx, fy, fr] of lobes) {
    const g = ctx.createRadialGradient(
      fx * s - fr * s * 0.3, fy * s - fr * s * 0.35, fr * s * 0.1,
      fx * s, fy * s, fr * s);
    g.addColorStop(0, '#3b1470');
    g.addColorStop(0.6, '#1c0738');
    g.addColorStop(1, '#0a0218');
    ctx.fillStyle = g;
    circle(ctx, fx * s, fy * s, fr * s);
    ctx.fill();
  }
  // Violet rim-light arcs so the blob separates from the dark disc.
  ctx.strokeStyle = 'rgba(167,139,250,0.8)';
  ctx.lineWidth = Math.max(1.6, s * 0.032);
  ctx.lineCap = 'round';
  for (const [fx, fy, fr, a0] of [[-0.11, -0.15, 0.16, Math.PI * 0.95],
                                  [0.12, -0.14, 0.15, Math.PI * 1.25],
                                  [-0.20, 0.06, 0.17, Math.PI * 0.75]]) {
    ctx.beginPath();
    ctx.arc(fx * s, fy * s, fr * s, a0, a0 + Math.PI * 0.62);
    ctx.stroke();
  }
  // Ink wisps dripping and curling below the cloud.
  for (let i = 0; i < 4; i++) {
    const fx = (i - 1.5) * 0.13;
    const sway = Math.sin(t * 2.6 + i * 1.6) * s * 0.035;
    ctx.strokeStyle = 'rgba(46,16,101,0.92)';
    ctx.lineWidth = Math.max(2.2, s * 0.05);
    ctx.beginPath();
    ctx.moveTo(fx * s, s * 0.20);
    ctx.quadraticCurveTo(fx * s + sway, s * 0.30, fx * s - sway, s * 0.38);
    ctx.stroke();
    fillCircle(ctx, fx * s - sway, s * 0.40, s * 0.026, '#2e1065');
  }
  // Two pale eyes peeking out of the murk — something lives in there.
  for (const side of [-1, 1]) {
    const ex = side * s * 0.105;
    const ey = -s * 0.02 + Math.sin(t * 2.0 + side) * s * 0.008;
    glowHalo(ctx, ex, ey, s * 0.075, '#c4b5fd', 0.7);
    fillCircle(ctx, ex, ey, s * 0.040, '#ede9fe');
    fillCircle(ctx, ex + side * s * 0.010, ey + s * 0.008, s * 0.020, '#1c0738');
    fillCircle(ctx, ex - s * 0.012, ey - s * 0.014, s * 0.009, '#ffffff');
  }
  ctx.restore();
}

// --- Public entry points ----------------------------------------------------

// Reward tile: warm/cyan glow, solid ring, sparkles, bobbing icon.
// kind: 'star' | 'boost' | 'sonar' | 'heart' | 'time'
export function drawRewardTile(ctx, cx, cy, s, t, kind) {
  const themes = {
    star:  { glow: '#ffd166', ring: '#f5b93f' },
    boost: { glow: '#22d3ee', ring: '#38e1ff' },
    sonar: { glow: '#a855f7', ring: '#c084fc' },
    heart: { glow: '#f472b6', ring: '#fb8fc0' },
    time:  { glow: '#fbbf24', ring: '#f59e0b' },
  };
  const theme = themes[kind] || themes.star;
  const bob = Math.sin(t * 2.4 + cx * 0.05 + cy * 0.03) * s * 0.028;
  ctx.save();
  drawRoadTileBase(ctx, cx, cy, s, t, theme.glow, theme.ring, false);
  const iy = cy + bob;
  if (kind === 'boost') drawBoostChevronsIcon(ctx, cx, iy, s, t);
  else if (kind === 'sonar') drawSonarRingsIcon(ctx, cx, iy, s, t);
  else if (kind === 'heart') drawHeartCoralIcon(ctx, cx, iy, s, t);
  else if (kind === 'time') drawHourglassIcon(ctx, cx, iy, s, t);
  else drawStarfishIcon(ctx, cx, iy, s, t);
  sparkle(ctx, cx + s * 0.34, cy - s * 0.36, s * 0.10, t, cx * 0.1, '#ffffff');
  sparkle(ctx, cx - s * 0.36, cy + s * 0.30, s * 0.075, t, cx * 0.1 + 2.6, rgba(theme.glow, 1));
  ctx.restore();
}

// Penalty tile: dark disc, rotating dashed warning ring, menacing icon.
// kind: 'urchin' | 'whirlpool' | 'kelp' | 'ink'
export function drawPenaltyTile(ctx, cx, cy, s, t, kind) {
  const themes = {
    urchin:    { glow: '#ef4444', ring: '#f87171' },
    whirlpool: { glow: '#8b5cf6', ring: '#a78bfa' },
    kelp:      { glow: '#f97316', ring: '#fb923c' },
    ink:       { glow: '#7c3aed', ring: '#c084fc' },
  };
  const theme = themes[kind] || themes.urchin;
  const bob = Math.sin(t * 2.1 + cx * 0.05 + cy * 0.03) * s * 0.020;
  ctx.save();
  drawRoadTileBase(ctx, cx, cy, s, t, theme.glow, theme.ring, true);
  const iy = cy + bob;
  if (kind === 'whirlpool') drawWhirlpoolIcon(ctx, cx, iy, s, t);
  else if (kind === 'kelp') drawKelpSnareIcon(ctx, cx, iy, s, t);
  else if (kind === 'ink') drawInkCloudIcon(ctx, cx, iy, s, t);
  else drawUrchinIcon(ctx, cx, iy, s, t);
  ctx.restore();
}
