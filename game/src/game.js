// Tideglass Reef — client game logic: state machine, input, fog-of-war
// exploration, jellyfish AI, timer/steps/score, overlays, screenshot presets.
import { LEVELS, generateMaze } from './maze.js';
import { TideAudio } from './audio.js';
import {
  PALETTES, drawBackground, drawFloorTile, drawWallSegment, drawPearl,
  drawKey, drawExitGate, drawPlayer, drawJelly, drawBubbles,
  drawRewardTile, drawPenaltyTile,
} from './render.js';

const WALL = { N: 1, E: 2, S: 4, W: 8 };
const DIRS = [
  { dx: 0, dy: -1, wall: WALL.N, name: 'north' },
  { dx: 1, dy: 0, wall: WALL.E, name: 'east' },
  { dx: 0, dy: 1, wall: WALL.S, name: 'south' },
  { dx: -1, dy: 0, wall: WALL.W, name: 'west' },
];
const STEP_MS = 115;
const JELLY_MS = 680;

const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');
const minimap = document.getElementById('minimap');
const mctx = minimap.getContext('2d');
const overlay = document.getElementById('overlay');
const toastEl = document.getElementById('toast');
const audio = new TideAudio();

const state = {
  screen: 'title', // title | playing | paused | win
  level: 0,
  seed: 20261212,
  maze: null,
  player: { x: 0, y: 0, px: 0, py: 0, dirX: 1, dirY: 0 },
  moveFrom: null, moveTo: null, moveT: 1,
  queue: [], heldDir: null,
  explored: new Set(),
  pearlsLeft: new Set(), pearlsGot: 0,
  keysLeft: new Set(), keysGot: 0,
  rewardsLeft: new Map(), penaltiesLeft: new Map(), bonusScore: 0,
  boostUntil: 0, slowUntil: 0, inkUntil: 0, popups: [],
  jellies: [], jellyTimer: 0,
  hearts: 3, steps: 0, elapsed: 0, penalty: 0,
  invulnUntil: 0, particles: [], toastUntil: 0,
  best: loadBestTimes(),
};

function loadBestTimes() {
  try {
    const parsed = JSON.parse(localStorage.getItem('tideglass-best') || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function saveBestTimes() {
  try { localStorage.setItem('tideglass-best', JSON.stringify(state.best)); } catch { /* storage unavailable */ }
}

const cellKey = (x, y) => x + ',' + y;
const idx = (x, y) => y * state.maze.cols + x;
const palette = () => PALETTES[state.level % PALETTES.length];
const totalKeys = () => state.maze.keyCells.length;
const gateOpen = () => state.keysGot >= totalKeys();

function formatTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

function showToast(text, ms = 2200) {
  toastEl.textContent = text;
  toastEl.classList.add('is-visible');
  state.toastUntil = performance.now() + ms;
}

function revealAround(x, y, radius = 2) {
  // Flood through open passages so the map fills along swum corridors.
  const seen = new Set([cellKey(x, y)]);
  let frontier = [{ x, y, d: 0 }];
  while (frontier.length) {
    const next = [];
    for (const c of frontier) {
      state.explored.add(cellKey(c.x, c.y));
      if (c.d >= radius) continue;
      for (const dir of DIRS) {
        if (state.maze.walls[idx(c.x, c.y)] & dir.wall) continue;
        const nx = c.x + dir.dx, ny = c.y + dir.dy, k = cellKey(nx, ny);
        if (!seen.has(k)) { seen.add(k); next.push({ x: nx, y: ny, d: c.d + 1 }); }
      }
    }
    frontier = next;
  }
}

function startLevel(level, seed) {
  state.level = Math.max(0, Math.min(LEVELS.length - 1, level));
  state.seed = seed ?? (20261212 + state.level * 7919 + Math.floor(Math.random() * 100000));
  state.maze = generateMaze(state.level, state.seed);
  const m = state.maze;
  state.player = { x: m.start.x, y: m.start.y, px: m.start.x, py: m.start.y, dirX: 1, dirY: 0 };
  state.moveFrom = state.moveTo = null; state.moveT = 1;
  state.queue = []; state.heldDir = null;
  state.explored = new Set();
  state.pearlsLeft = new Set(m.pearlCells.map((c) => cellKey(c.x, c.y)));
  state.keysLeft = new Set(m.keyCells.map((c) => cellKey(c.x, c.y)));
  state.pearlsGot = 0; state.keysGot = 0;
  state.rewardsLeft = new Map((m.rewardCells || []).map((c) => [cellKey(c.x, c.y), c.kind]));
  state.penaltiesLeft = new Map((m.penaltyCells || []).map((c) => [cellKey(c.x, c.y), c.kind]));
  state.bonusScore = 0; state.boostUntil = 0; state.slowUntil = 0; state.inkUntil = 0;
  state.popups = [];
  state.jellies = m.jellyCells.map((c, i) => ({
    x: c.x, y: c.y, px: c.x, py: c.y, fromX: c.x, fromY: c.y, t: 1, seed: i * 1.7 + 0.6,
  }));
  state.hearts = 3; state.steps = 0; state.elapsed = 0; state.penalty = 0; state.jellyTimer = 0;
  state.particles = []; state.invulnUntil = 0;
  revealAround(m.start.x, m.start.y, 2);
  updateHud();
}

function findPath(sx, sy, tx, ty) {
  const m = state.maze;
  const prev = new Map([[cellKey(sx, sy), null]]);
  const queue = [{ x: sx, y: sy }];
  while (queue.length) {
    const c = queue.shift();
    if (c.x === tx && c.y === ty) break;
    for (const dir of DIRS) {
      if (m.walls[idx(c.x, c.y)] & dir.wall) continue;
      const nx = c.x + dir.dx, ny = c.y + dir.dy, k = cellKey(nx, ny);
      if (!prev.has(k)) { prev.set(k, { x: c.x, y: c.y, dir }); queue.push({ x: nx, y: ny }); }
    }
  }
  if (!prev.has(cellKey(tx, ty))) return [];
  const dirs = [];
  let cur = { x: tx, y: ty };
  while (prev.get(cellKey(cur.x, cur.y))) {
    const p = prev.get(cellKey(cur.x, cur.y));
    dirs.unshift(p.dir);
    cur = { x: p.x, y: p.y };
  }
  return dirs;
}

function burst(cx, cy, color, n = 16) {
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + Math.random() * 0.4;
    state.particles.push({
      x: cx, y: cy, vx: Math.cos(a) * (0.6 + Math.random()),
      vy: Math.sin(a) * (0.6 + Math.random()) - 0.4,
      life: 1, color, r: 2 + Math.random() * 3,
    });
  }
}

function tryStep(dir) {
  const p = state.player, m = state.maze;
  p.dirX = dir.dx; p.dirY = dir.dy;
  if (m.walls[idx(p.x, p.y)] & dir.wall) { audio.bump(); return false; }
  const nx = p.x + dir.dx, ny = p.y + dir.dy;
  if (nx === m.exit.x && ny === m.exit.y && !gateOpen()) {
    showToast('🔒 The EXIT gate is locked — find ' + (totalKeys() - state.keysGot) + ' more tide key' + (totalKeys() - state.keysGot > 1 ? 's' : '') + '!');
    audio.bump();
    return false;
  }
  state.moveFrom = { x: p.x, y: p.y };
  state.moveTo = { x: nx, y: ny };
  state.moveT = 0;
  p.x = nx; p.y = ny;
  state.steps++;
  audio.step();
  return true;
}

// ---------- road rewards & penalties ----------
const effectActive = (until) => performance.now() < until;
function speedFactor() {
  return (effectActive(state.boostUntil) ? 1.8 : 1) * (effectActive(state.slowUntil) ? 0.55 : 1);
}
function visionRadius() { return effectActive(state.inkUntil) ? 1 : 2; }
function popup(x, y, text, color) {
  state.popups.push({ x: x + 0.5, y: y + 0.2, text, color, life: 1.6 });
}
const REWARD_INFO = {
  star:   { toast: '⭐ Golden Starfish! +250 bonus points!', color: '#ffd76a' },
  boost:  { toast: '🌀 Tailwind Current! Swim speed x1.8 for 6s!', color: '#6ef3ff' },
  sonar:  { toast: '🔮 Sonar Shell! The reef lights up around you!', color: '#c99aff' },
  heart:  { toast: '💗 Heart Coral! +1 heart!', color: '#ff9ec4' },
  time:   { toast: '⏳ Hourglass Pearl! -6s on the clock!', color: '#ffca7a' },
};
const PENALTY_INFO = {
  urchin:    { toast: '🦔 Sea Urchin! +4s on the clock!', color: '#ff6b6b' },
  whirlpool: { toast: '🌪 Whirlpool! Swept back toward the start, +2s!', color: '#b18cff' },
  kelp:      { toast: '🌿 Kelp Snare! Slowed for 6s!', color: '#8fe388' },
  ink:       { toast: '🦑 Ink Cloud! Vision shrinks for 7s!', color: '#d7c8ff' },
};
function applyReward(kind) {
  const p = state.player, now = performance.now();
  if (kind === 'star') { state.bonusScore += 250; popup(p.x, p.y, '+250', '#ffd76a'); audio.reward(); }
  else if (kind === 'boost') { state.boostUntil = now + 6000; popup(p.x, p.y, 'BOOST x1.8', '#6ef3ff'); audio.boost(); }
  else if (kind === 'sonar') { revealAround(p.x, p.y, 7); popup(p.x, p.y, 'SONAR!', '#c99aff'); audio.reward(); }
  else if (kind === 'heart') {
    if (state.hearts < 5) { state.hearts++; popup(p.x, p.y, '+1 ♥', '#ff9ec4'); }
    else { state.bonusScore += 100; popup(p.x, p.y, '+100', '#ff9ec4'); }
    audio.reward();
  }
  else if (kind === 'time') { state.penalty -= 6; popup(p.x, p.y, '-6s', '#ffca7a'); audio.reward(); }
  burst(p.x + 0.5, p.y + 0.5, REWARD_INFO[kind].color, 24);
  showToast(REWARD_INFO[kind].toast, 2400);
}
function applyPenalty(kind) {
  const p = state.player, m = state.maze, now = performance.now();
  if (kind === 'urchin') { state.penalty += 4; popup(p.x, p.y, '+4s', '#ff6b6b'); audio.penalty(); }
  else if (kind === 'kelp') { state.slowUntil = now + 6000; popup(p.x, p.y, 'SNARED!', '#8fe388'); audio.penalty(); }
  else if (kind === 'ink') { state.inkUntil = now + 7000; popup(p.x, p.y, 'INKED!', '#d7c8ff'); audio.penalty(); }
  else if (kind === 'whirlpool') {
    state.penalty += 2;
    const path = findPath(m.start.x, m.start.y, p.x, p.y);
    if (path.length >= 5) {
      let wx = m.start.x, wy = m.start.y;
      const back = Math.floor(path.length * 0.4);
      for (let i = 0; i < back; i++) { wx += path[i].dx; wy += path[i].dy; }
      popup(p.x, p.y, 'WARPED!', '#b18cff');
      p.x = p.px = wx; p.y = p.py = wy;
      state.queue = []; state.moveFrom = state.moveTo = null; state.moveT = 1;
      revealAround(p.x, p.y, visionRadius());
    } else popup(p.x, p.y, '+2s', '#b18cff');
    audio.warp();
  }
  burst(p.x + 0.5, p.y + 0.5, PENALTY_INFO[kind].color, 20);
  showToast(PENALTY_INFO[kind].toast, 2400);
}

function onArrive() {
  const p = state.player, m = state.maze, k = cellKey(p.x, p.y);
  revealAround(p.x, p.y, visionRadius());
  if (state.rewardsLeft.has(k)) { const kind = state.rewardsLeft.get(k); state.rewardsLeft.delete(k); applyReward(kind); }
  if (state.penaltiesLeft.has(k)) { const kind = state.penaltiesLeft.get(k); state.penaltiesLeft.delete(k); applyPenalty(kind); }
  if (state.pearlsLeft.delete(k)) {
    state.pearlsGot++;
    burst(p.x + 0.5, p.y + 0.5, '#ffe9a8');
    audio.pearl();
    showToast('🦪 Pearl! ' + state.pearlsGot + '/' + m.pearlCells.length, 1200);
  }
  if (state.keysLeft.delete(k)) {
    state.keysGot++;
    burst(p.x + 0.5, p.y + 0.5, '#7df9ff', 26);
    if (gateOpen()) { audio.unlock(); showToast('🗝 All tide keys found — the EXIT gate is OPEN! Swim to the golden gate!', 3400); }
    else { audio.key(); showToast('🗝 Tide key! ' + state.keysGot + '/' + totalKeys() + ' — the gate still needs ' + (totalKeys() - state.keysGot) + ' more.', 2600); }
  }
  if (p.x === m.exit.x && p.y === m.exit.y && gateOpen()) winLevel();
  checkSting();
  updateHud();
}

function checkSting() {
  const now = performance.now();
  if (now < state.invulnUntil || state.screen !== 'playing') return;
  const p = state.player;
  if (state.jellies.some((j) => j.x === p.x && j.y === p.y)) {
    state.hearts--;
    state.penalty += 5;
    state.invulnUntil = now + 2200;
    burst(p.x + 0.5, p.y + 0.5, '#ff7d9c', 22);
    audio.hurt();
    if (state.hearts <= 0) {
      showToast('💔 Stung out! The reef sends you back to the start…', 3200);
      startLevel(state.level, state.seed);
    } else {
      showToast('🪼 Jellyfish sting! −1 heart, +5s. ' + state.hearts + ' hearts left.', 2400);
    }
    updateHud();
  }
}

function moveJellies() {
  const m = state.maze;
  for (const j of state.jellies) {
    const options = DIRS.filter((d) => !(m.walls[idx(j.x, j.y)] & d.wall));
    if (!options.length) continue;
    // Drift, but lean toward the player when close — wrong turns cost.
    const p = state.player;
    options.sort((a, b) =>
      (Math.abs(j.x + a.dx - p.x) + Math.abs(j.y + a.dy - p.y)) -
      (Math.abs(j.x + b.dx - p.x) + Math.abs(j.y + b.dy - p.y)));
    const pick = Math.random() < 0.55 ? options[0] : options[Math.floor(Math.random() * options.length)];
    j.fromX = j.x; j.fromY = j.y;
    j.x += pick.dx; j.y += pick.dy; j.t = 0;
  }
  checkSting();
}

function scoreNow() {
  const par = LEVELS[state.level].par;
  const timeBonus = Math.max(0, Math.round(par - (state.elapsed + state.penalty))) * 10;
  return state.pearlsGot * 100 + state.keysGot * 150 + state.hearts * 150 + state.bonusScore + (state.screen === 'win' ? timeBonus : 0);
}

function winLevel() {
  state.screen = 'win';
  const m = state.maze, par = LEVELS[state.level].par;
  const total = state.elapsed + state.penalty;
  const stars = 1 + (total <= par ? 1 : 0) + (state.pearlsGot >= m.pearlCells.length ? 1 : 0);
  const prevBest = state.best[state.level];
  if (!prevBest || total < prevBest) {
    state.best[state.level] = Math.round(total);
    saveBestTimes();
  }
  burst(m.exit.x + 0.5, m.exit.y + 0.5, '#ffd76a', 60);
  audio.win();
  showWinOverlay(stars, total);
  updateHud();
}

function updateHud() {
  const lv = LEVELS[state.level], m = state.maze;
  if (!m) return;
  document.getElementById('hudLevel').textContent = 'Level ' + (state.level + 1) + ' · ' + lv.name;
  document.getElementById('hudTime').textContent = formatTime(state.elapsed + state.penalty);
  document.getElementById('hudPar').textContent = 'par ' + formatTime(lv.par);
  document.getElementById('hudSteps').textContent = state.steps;
  document.getElementById('hudBest').textContent = state.best[state.level] ? 'best ' + formatTime(state.best[state.level]) : 'best —';
  document.getElementById('hudPearls').textContent = state.pearlsGot + '/' + m.pearlCells.length;
  document.getElementById('hudKeys').textContent = state.keysGot + '/' + totalKeys();
  document.getElementById('hudGate').textContent = gateOpen() ? 'gate OPEN!' : 'gate locked';
  document.getElementById('hudGate').classList.toggle('gate-open', gateOpen());
  document.getElementById('hudHearts').textContent = '♥'.repeat(Math.max(0, state.hearts)) + '♡'.repeat(Math.max(0, 3 - state.hearts));
  document.getElementById('hudScore').textContent = scoreNow();
  const fx = document.getElementById('hudEffects');
  if (fx) {
    const now = performance.now(), chips = [];
    const secs = (until) => Math.ceil((until - now) / 1000) + 's';
    if (now < state.boostUntil) chips.push('<span class="effect-chip is-good">🌀 Current boost ' + secs(state.boostUntil) + '</span>');
    if (now < state.slowUntil) chips.push('<span class="effect-chip is-bad">🌿 Kelp snare ' + secs(state.slowUntil) + '</span>');
    if (now < state.inkUntil) chips.push('<span class="effect-chip is-bad">🦑 Ink cloud ' + secs(state.inkUntil) + '</span>');
    if (state.bonusScore > 0) chips.push('<span class="effect-chip is-good">⭐ Bonus +' + state.bonusScore + '</span>');
    fx.innerHTML = chips.join('');
  }
}

// ---------- rendering ----------
function mazeGeometry() {
  const m = state.maze;
  const s = Math.min((canvas.width - 48) / m.cols, (canvas.height - 48) / m.rows);
  return { s, ox: (canvas.width - s * m.cols) / 2, oy: (canvas.height - s * m.rows) / 2 };
}

function drawMaze(t) {
  const m = state.maze, pal = palette(), { s, ox, oy } = mazeGeometry();
  drawBackground(ctx, canvas.width, canvas.height, t, pal);
  for (let y = 0; y < m.rows; y++) {
    for (let x = 0; x < m.cols; x++) {
      const explored = state.explored.has(cellKey(x, y));
      drawFloorTile(ctx, ox + x * s, oy + y * s, s, explored, (x * 31 + y * 17) % 13, pal);
    }
  }
  // Exit gate (always beaconed so the goal is worth finding)
  const ex = ox + (m.exit.x + 0.5) * s, ey = oy + (m.exit.y + 0.5) * s;
  drawExitGate(ctx, ex, ey, s, t, gateOpen());
  for (const k of state.keysLeft) {
    const [x, y] = k.split(',').map(Number);
    if (state.explored.has(k)) drawKey(ctx, ox + (x + 0.5) * s, oy + (y + 0.5) * s, s, t);
  }
  for (const k of state.pearlsLeft) {
    const [x, y] = k.split(',').map(Number);
    if (state.explored.has(k)) drawPearl(ctx, ox + (x + 0.5) * s, oy + (y + 0.5) * s, s, t);
  }
  for (const [k, kind] of state.rewardsLeft) {
    const [x, y] = k.split(',').map(Number);
    if (state.explored.has(k)) drawRewardTile(ctx, ox + (x + 0.5) * s, oy + (y + 0.5) * s, s, t, kind);
  }
  for (const [k, kind] of state.penaltiesLeft) {
    const [x, y] = k.split(',').map(Number);
    if (state.explored.has(k)) drawPenaltyTile(ctx, ox + (x + 0.5) * s, oy + (y + 0.5) * s, s, t, kind);
  }
  for (const j of state.jellies) {
    if (state.explored.has(cellKey(j.x, j.y)) || state.explored.has(cellKey(Math.round(j.px), Math.round(j.py))))
      drawJelly(ctx, ox + (j.px + 0.5) * s, oy + (j.py + 0.5) * s, s, t, j.seed);
  }
  // Walls on top so corridors read instantly
  for (let y = 0; y < m.rows; y++) {
    for (let x = 0; x < m.cols; x++) {
      const w = m.walls[idx(x, y)], explored = state.explored.has(cellKey(x, y));
      const x0 = ox + x * s, y0 = oy + y * s, x1 = x0 + s, y1 = y0 + s;
      if (w & WALL.N) drawWallSegment(ctx, x0, y0, x1, y0, s, pal, explored);
      if (w & WALL.W) drawWallSegment(ctx, x0, y0, x0, y1, s, pal, explored);
      if (x === m.cols - 1 && (w & WALL.E)) drawWallSegment(ctx, x1, y0, x1, y1, s, pal, explored);
      if (y === m.rows - 1 && (w & WALL.S)) drawWallSegment(ctx, x0, y1, x1, y1, s, pal, explored);
    }
  }
  // EXIT label pill, drawn over the walls so it is never clipped.
  ctx.save();
  const label = gateOpen() ? 'EXIT →' : '🔒 EXIT';
  ctx.font = '800 ' + Math.max(12, s * 0.36) + 'px system-ui, sans-serif';
  const tw = ctx.measureText(label).width + 18;
  const lx = Math.min(Math.max(ex, ox + tw / 2), ox + m.cols * s - tw / 2);
  const ly = Math.max(ey - s * 0.78, oy + 14);
  ctx.fillStyle = 'rgba(46,30,4,.88)';
  ctx.strokeStyle = '#ffd76a'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect(lx - tw / 2, ly - 13, tw, 24, 12); ctx.fill(); ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffe27a';
  ctx.fillText(label, lx, ly);
  ctx.restore();
  const p = state.player;
  const blink = performance.now() < state.invulnUntil && Math.floor(t * 8) % 2 === 0;
  if (!blink) drawPlayer(ctx, ox + (p.px + 0.5) * s, oy + (p.py + 0.5) * s, s, t, p.dirX, p.dirY);
  for (const pt of state.particles) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, pt.life);
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(ox + pt.x * s, oy + pt.y * s, pt.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  // Floating score popups: the road's rewards and traps, in writing.
  for (const pp of state.popups) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, pp.life);
    ctx.font = '900 ' + Math.max(15, s * 0.52) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(2,16,28,.9)';
    const rise = (1.6 - pp.life) * s * 0.55;
    ctx.strokeText(pp.text, ox + pp.x * s, oy + pp.y * s - rise);
    ctx.fillStyle = pp.color;
    ctx.fillText(pp.text, ox + pp.x * s, oy + pp.y * s - rise);
    ctx.restore();
  }
  if (effectActive(state.inkUntil)) {
    const g = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, canvas.height * 0.18,
      canvas.width / 2, canvas.height / 2, canvas.height * 0.72);
    g.addColorStop(0, 'rgba(10,4,24,0)');
    g.addColorStop(1, 'rgba(10,4,24,.78)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  drawBubbles(ctx, canvas.width, canvas.height, t);
}

function drawMinimap() {
  const m = state.maze, pal = palette();
  const s = Math.min(minimap.width / m.cols, minimap.height / m.rows);
  const ox = (minimap.width - s * m.cols) / 2, oy = (minimap.height - s * m.rows) / 2;
  mctx.clearRect(0, 0, minimap.width, minimap.height);
  mctx.fillStyle = 'rgba(4,18,32,.92)';
  mctx.fillRect(0, 0, minimap.width, minimap.height);
  for (let y = 0; y < m.rows; y++) {
    for (let x = 0; x < m.cols; x++) {
      if (!state.explored.has(cellKey(x, y))) continue;
      mctx.fillStyle = (x + y) % 2 ? pal.floor : pal.floorAlt;
      mctx.fillRect(ox + x * s, oy + y * s, s, s);
      const w = m.walls[idx(x, y)];
      mctx.strokeStyle = pal.wallGlow; mctx.lineWidth = Math.max(1, s * 0.16);
      mctx.beginPath();
      if (w & WALL.N) { mctx.moveTo(ox + x * s, oy + y * s); mctx.lineTo(ox + (x + 1) * s, oy + y * s); }
      if (w & WALL.W) { mctx.moveTo(ox + x * s, oy + y * s); mctx.lineTo(ox + x * s, oy + (y + 1) * s); }
      if (x === m.cols - 1 && (w & WALL.E)) { mctx.moveTo(ox + (x + 1) * s, oy + y * s); mctx.lineTo(ox + (x + 1) * s, oy + (y + 1) * s); }
      if (y === m.rows - 1 && (w & WALL.S)) { mctx.moveTo(ox + x * s, oy + (y + 1) * s); mctx.lineTo(ox + (x + 1) * s, oy + (y + 1) * s); }
      mctx.stroke();
    }
  }
  const dot = (x, y, color, r) => {
    mctx.fillStyle = color;
    mctx.beginPath(); mctx.arc(ox + (x + 0.5) * s, oy + (y + 0.5) * s, r, 0, Math.PI * 2); mctx.fill();
  };
  if (state.explored.has(cellKey(m.exit.x, m.exit.y))) dot(m.exit.x, m.exit.y, '#ffd76a', s * 0.42);
  for (const k of state.keysLeft) { const [x, y] = k.split(',').map(Number); if (state.explored.has(k)) dot(x, y, '#7df9ff', s * 0.34); }
  for (const k of state.rewardsLeft.keys()) { const [x, y] = k.split(',').map(Number); if (state.explored.has(k)) dot(x, y, '#ffd76a', s * 0.3); }
  for (const k of state.penaltiesLeft.keys()) { const [x, y] = k.split(',').map(Number); if (state.explored.has(k)) dot(x, y, '#ff5252', s * 0.3); }
  for (const j of state.jellies) if (state.explored.has(cellKey(j.x, j.y))) dot(j.x, j.y, '#ff7d9c', s * 0.3);
  dot(state.player.x, state.player.y, '#ffffff', s * 0.4);
  mctx.strokeStyle = '#123'; mctx.lineWidth = 1;
  mctx.beginPath(); mctx.arc(ox + (state.player.x + 0.5) * s, oy + (state.player.y + 0.5) * s, s * 0.4, 0, Math.PI * 2); mctx.stroke();
}

// ---------- overlays ----------
function levelButtons() {
  return LEVELS.map((lv, i) =>
    '<button class="btn level-btn" data-level="' + i + '" title="' + lv.name + '">' + (i + 1) + '</button>').join('');
}

function showTitleOverlay() {
  state.screen = 'title';
  overlay.innerHTML =
    '<div class="overlay-card">' +
    '<div class="title-eyebrow">🪸 A DEEP-SEA MAZE 🪸</div>' +
    '<h1 class="title-name">TIDEGLASS<br>REEF</h1>' +
    '<p class="how-to">Swim the coral maze. Collect every <b>🗝 tide key</b> to open the ' +
    '<b>golden EXIT gate</b>, gather <b>🦪 pearls</b>, dodge <b>🪼 jellyfish</b>.<br>' +
    'The road itself pays and bites: grab <b>⭐ bonus stars</b>, ride <b>🌀 tailwind currents</b>, ' +
    'but mind the <b>🦔 urchins</b> and <b>🌪 whirlpools</b>!<br>' +
    'Your <b>🗺 map fills in</b> as you explore — beat the par time!</p>' +
    '<button class="btn btn-primary" id="btnPlay">▶ &nbsp;Play Level 1</button>' +
    '<div class="level-select">' + levelButtons() + '</div>' +
    '<p class="controls-hint">⌨ WASD / Arrow keys &nbsp;·&nbsp; 🖱 Click a cell to swim there &nbsp;·&nbsp; P pause · R restart</p>' +
    '</div>';
  overlay.classList.remove('hidden');
  document.getElementById('btnPlay').onclick = () => beginPlay(0);
  overlay.querySelectorAll('.level-btn').forEach((b) => { b.onclick = () => beginPlay(Number(b.dataset.level)); });
}

function showPauseOverlay() {
  overlay.innerHTML =
    '<div class="overlay-card"><h2 class="overlay-title">⏸ Paused</h2>' +
    '<p class="how-to">The tide holds its breath…</p>' +
    '<button class="btn btn-primary" id="btnResume">▶ Resume</button> ' +
    '<button class="btn" id="btnQuitTitle">Title</button></div>';
  overlay.classList.remove('hidden');
  document.getElementById('btnResume').onclick = togglePause;
  document.getElementById('btnQuitTitle').onclick = () => { startLevel(state.level, state.seed); showTitleOverlay(); };
}

function showWinOverlay(stars, total) {
  const m = state.maze, last = state.level >= LEVELS.length - 1;
  overlay.innerHTML =
    '<div class="overlay-card">' +
    '<div class="title-eyebrow">✨ GATE OPEN — YOU ESCAPED THE REEF ✨</div>' +
    '<h2 class="overlay-title">Level ' + (state.level + 1) + ' Clear!</h2>' +
    '<div class="stars">' + '<span class="star is-lit">★</span>'.repeat(stars) + '<span class="star">★</span>'.repeat(3 - stars) + '</div>' +
    '<div class="stat-grid">' +
    '<div class=\"stat\"><span class=\"stat-label\">⏱ TIME</span><span class=\"stat-value\">' + formatTime(total) + '</span><small>par ' + formatTime(LEVELS[state.level].par) + '</small></div>' +
    '<div class=\"stat\"><span class=\"stat-label\">👣 STEPS</span><span class=\"stat-value\">' + state.steps + '</span><small>shortest ' + m.solutionLength + '</small></div>' +
    '<div class=\"stat\"><span class=\"stat-label\">🦪 PEARLS</span><span class=\"stat-value\">' + state.pearlsGot + '/' + m.pearlCells.length + '</span><small>hearts ' + state.hearts + ' left</small></div>' +
    '<div class=\"stat\"><span class=\"stat-label\">🏆 SCORE</span><span class=\"stat-value\">' + scoreNow() + '</span><small>road bonus +' + state.bonusScore + ' · best ' + formatTime(state.best[state.level] || total) + '</small></div>' +
    '</div>' +
    (last
      ? '<button class="btn btn-primary" id="btnNext">🪸 Play Again — Level 1</button>'
      : '<button class="btn btn-primary" id="btnNext">▶ Next: Level ' + (state.level + 2) + ' · ' + LEVELS[state.level + 1].name + '</button>') +
    ' <button class="btn" id="btnReplay">↻ Replay</button>' +
    '</div>';
  overlay.classList.remove('hidden');
  document.getElementById('btnNext').onclick = () => beginPlay(last ? 0 : state.level + 1);
  document.getElementById('btnReplay').onclick = () => beginPlay(state.level);
}

function hideOverlay() { overlay.classList.add('hidden'); overlay.innerHTML = ''; }

function beginPlay(level) {
  audio.ensure(); audio.click(); audio.startMusic();
  startLevel(level);
  state.screen = 'playing';
  hideOverlay();
  showToast('🗝 Find ' + totalKeys() + ' tide key' + (totalKeys() > 1 ? 's' : '') + ', then swim to the golden EXIT!', 3000);
}

function togglePause() {
  if (state.screen === 'playing') { state.screen = 'paused'; showPauseOverlay(); }
  else if (state.screen === 'paused') { state.screen = 'playing'; hideOverlay(); }
}

// ---------- input ----------
const KEY_DIRS = {
  ArrowUp: DIRS[0], KeyW: DIRS[0], ArrowRight: DIRS[1], KeyD: DIRS[1],
  ArrowDown: DIRS[2], KeyS: DIRS[2], ArrowLeft: DIRS[3], KeyA: DIRS[3],
};
window.addEventListener('keydown', (e) => {
  if (KEY_DIRS[e.code]) {
    e.preventDefault();
    if (state.screen === 'title') return;
    state.heldDir = KEY_DIRS[e.code];
    state.queue = [];
  } else if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  else if (e.code === 'KeyR' && state.screen === 'playing') { startLevel(state.level, state.seed); showToast('↻ Restarted — same reef, fresh swim.'); }
  else if (e.code === 'Enter' && state.screen === 'title') beginPlay(0);
});
window.addEventListener('blur', () => { state.heldDir = null; state.queue = []; });
window.addEventListener('keyup', (e) => {
  if (KEY_DIRS[e.code] && state.heldDir === KEY_DIRS[e.code]) state.heldDir = null;
});
canvas.addEventListener('click', (e) => {
  if (state.screen !== 'playing') return;
  audio.ensure();
  const rect = canvas.getBoundingClientRect();
  const { s, ox, oy } = mazeGeometry();
  const x = Math.floor(((e.clientX - rect.left) * (canvas.width / rect.width) - ox) / s);
  const y = Math.floor(((e.clientY - rect.top) * (canvas.height / rect.height) - oy) / s);
  if (x < 0 || y < 0 || x >= state.maze.cols || y >= state.maze.rows) return;
  state.queue = findPath(state.player.x, state.player.y, x, y);
  state.heldDir = null;
});
document.getElementById('btnPause').onclick = () => { audio.ensure(); togglePause(); };
document.getElementById('btnRestart').onclick = () => {
  audio.ensure(); audio.click();
  if (state.screen === 'playing' || state.screen === 'paused') {
    startLevel(state.level, state.seed); state.screen = 'playing'; hideOverlay();
    showToast('↻ Restarted — same reef, fresh swim.');
  }
};
document.getElementById('btnSound').onclick = (e) => {
  audio.ensure();
  const muted = audio.toggleMute();
  e.currentTarget.textContent = muted ? '🔇 Muted' : '🔊 Sound';
  if (!muted) audio.startMusic();
};

// ---------- screenshot presets (?shot=title|explore|deep|win) ----------
function presetProgress(level, seed, floodDist, elapsed, steps) {
  startLevel(level, seed);
  const m = state.maze;
  // Explore everything within floodDist swum steps of the start.
  const dist = new Map([[cellKey(m.start.x, m.start.y), 0]]);
  const queue = [{ ...m.start, d: 0 }];
  while (queue.length) {
    const c = queue.shift();
    if (c.d >= floodDist) continue;
    for (const dir of DIRS) {
      if (m.walls[idx(c.x, c.y)] & dir.wall) continue;
      const nx = c.x + dir.dx, ny = c.y + dir.dy, k = cellKey(nx, ny);
      if (!dist.has(k)) { dist.set(k, c.d + 1); queue.push({ x: nx, y: ny, d: c.d + 1 }); }
    }
  }
  state.explored = new Set(dist.keys());
  // Player stands on the solution path, most of the way through the flood.
  const path = findPath(m.start.x, m.start.y, m.exit.x, m.exit.y);
  let px = m.start.x, py = m.start.y;
  const walk = Math.min(path.length, Math.floor(floodDist * 0.92));
  for (let i = 0; i < walk; i++) { px += path[i].dx; py += path[i].dy; }
  state.player.x = state.player.px = px;
  state.player.y = state.player.py = py;
  const seenPearls = [...state.pearlsLeft].filter((k) => state.explored.has(k));
  seenPearls.slice(0, Math.ceil(seenPearls.length / 2)).forEach((k) => { state.pearlsLeft.delete(k); state.pearlsGot++; });
  const seenKeys = [...state.keysLeft].filter((k) => state.explored.has(k));
  seenKeys.slice(0, Math.max(0, seenKeys.length - 1)).forEach((k) => { state.keysLeft.delete(k); state.keysGot++; });
  state.elapsed = elapsed; state.steps = steps;
  state.screen = 'playing';
  updateHud();
}

function applyShotPreset() {
  const shot = new URLSearchParams(location.search).get('shot');
  if (!shot) return false;
  if (shot === 'title') { startLevel(1, 424242); presetReveal(26); showTitleOverlay(); }
  else if (shot === 'explore') { presetProgress(1, 424242, 38, 38, 47); if (state.keysGot === 0 && state.keysLeft.size > 1) { state.keysLeft.delete([...state.keysLeft][0]); state.keysGot = 1; } revealAround(state.player.x, state.player.y, 2); state.bonusScore = 250; state.boostUntil = performance.now() + 5200; popup(state.player.x, state.player.y, '+250', '#ffd76a'); state.popups[0].life = 4; updateHud(); showToast('⭐ Golden Starfish! +250 — ride the 🌀 current, dodge the 🦔 urchins!', 60000); }
  else if (shot === 'deep') { presetProgress(3, 987654, 62, 96, 118); state.keysGot = totalKeys(); state.keysLeft.clear(); state.bonusScore = 500; state.boostUntil = performance.now() + 4100; popup(state.player.x, state.player.y, 'BOOST x1.8', '#6ef3ff'); state.popups[0].life = 4; showToast('✨ All tide keys found — the EXIT gate is OPEN!', 60000); updateHud(); }
  else if (shot === 'win') {
    presetProgress(2, 13579, 999, 71, 84); state.bonusScore = 500;
    state.pearlsGot = state.maze.pearlCells.length; state.pearlsLeft.clear();
    state.keysGot = totalKeys(); state.keysLeft.clear();
    state.player.x = state.player.px = state.maze.exit.x;
    state.player.y = state.player.py = state.maze.exit.y;
    winLevel();
  }
  return true;
}
function presetReveal(d) {
  const m = state.maze;
  const dist = new Map([[cellKey(m.start.x, m.start.y), 0]]);
  const queue = [{ ...m.start, d: 0 }];
  while (queue.length) {
    const c = queue.shift();
    if (c.d >= d) continue;
    for (const dir of DIRS) {
      if (m.walls[idx(c.x, c.y)] & dir.wall) continue;
      const nx = c.x + dir.dx, ny = c.y + dir.dy, k = cellKey(nx, ny);
      if (!dist.has(k)) { dist.set(k, c.d + 1); queue.push({ x: nx, y: ny, d: c.d + 1 }); }
    }
  }
  state.explored = new Set(dist.keys());
  updateHud();
}

// ---------- main loop ----------
let lastTs = performance.now();
function frame(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;
  const t = ts / 1000;
  if (state.screen === 'playing') {
    state.elapsed += dt;
    if (state.moveT < 1) {
      state.moveT = Math.min(1, state.moveT + dt * 1000 * speedFactor() / STEP_MS);
      const a = state.moveFrom, b = state.moveTo, e = state.moveT;
      state.player.px = a.x + (b.x - a.x) * e;
      state.player.py = a.y + (b.y - a.y) * e;
      if (state.moveT >= 1) onArrive();
    } else if (state.queue.length) {
      if (!tryStep(state.queue.shift())) state.queue = [];
    } else if (state.heldDir) {
      tryStep(state.heldDir);
    }
    state.jellyTimer += dt * 1000;
    if (state.jellyTimer >= JELLY_MS) { state.jellyTimer = 0; moveJellies(); }
    for (const j of state.jellies) {
      if (j.t < 1) {
        j.t = Math.min(1, j.t + dt * 1000 / 420);
        j.px = j.fromX + (j.x - j.fromX) * j.t;
        j.py = j.fromY + (j.y - j.fromY) * j.t;
      }
    }
    if (Math.floor(t * 4) !== Math.floor((t - dt) * 4)) updateHud();
  }
  state.particles = state.particles.filter((pt) => (pt.life -= dt * 1.4) > 0);
  state.popups = state.popups.filter((pp) => (pp.life -= dt) > 0);
  for (const pt of state.particles) { pt.x += pt.vx * dt; pt.y += pt.vy * dt - dt * 0.3; }
  if (ts > state.toastUntil) toastEl.classList.remove('is-visible');
  if (state.maze) { drawMaze(t); drawMinimap(); }
  requestAnimationFrame(frame);
}

if (!applyShotPreset()) {
  startLevel(0, 20261212);
  presetReveal(20);
  showTitleOverlay();
}
requestAnimationFrame(frame);
