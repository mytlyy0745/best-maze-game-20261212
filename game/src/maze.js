// Tideglass Reef — maze generation, level table, and placement design.
//
// Pure logic: no DOM, no network, no libraries. Everything is driven by a
// seeded RNG, so the same (levelIndex, seed) pair always builds the exact
// same reef — that is what makes screenshot states and replays stable.
// Corridors also carry road tiles: glowing rewards to chase and penalty
// traps to route around, so every path choice is risk versus reward.
//
// Wall encoding (one integer per cell, row-major):
//   N = 1, E = 2, S = 4, W = 8   (bit set = wall present on that side)

export const WALL_N = 1;
export const WALL_E = 2;
export const WALL_S = 4;
export const WALL_W = 8;

// Five dives, shallow to abyssal. `par` is the target clear time in
// seconds used by the star rating; it grows with maze area, key count,
// and jellyfish pressure rather than raw size alone. `rewards` and
// `penalties` count the road tiles scattered through the corridors:
// both climb by one per dive, so deeper reefs offer more to chase and
// more to dodge in roughly equal measure.
export const LEVELS = [
  { name: 'Shallow Reef',    cols: 13, rows: 9,  keys: 1, pearls: 8,  jellies: 1, rewards: 4, penalties: 3, par: 45 },
  { name: 'Coral Gardens',   cols: 17, rows: 11, keys: 2, pearls: 12, jellies: 2, rewards: 5, penalties: 4, par: 75 },
  { name: 'Kelp Hollow',     cols: 19, rows: 13, keys: 2, pearls: 16, jellies: 3, rewards: 6, penalties: 5, par: 105 },
  { name: 'Abyssal Trench',  cols: 21, rows: 15, keys: 3, pearls: 20, jellies: 4, rewards: 7, penalties: 6, par: 140 },
  { name: 'Tideglass Heart', cols: 25, rows: 17, keys: 3, pearls: 26, jellies: 5, rewards: 8, penalties: 7, par: 180 },
];

// Fraction of cells' worth of extra internal walls knocked down after the
// perfect maze is carved. ~8% turns dead-end corridors into loops, so a
// jellyfish can be dodged and a wrong turn is rarely a full backtrack,
// while the maze still reads as a maze instead of an open room.
const LOOP_WALL_FRACTION = 0.08;

const DIRECTIONS = [
  { dx: 0, dy: -1, wall: WALL_N, opposite: WALL_S },
  { dx: 1, dy: 0, wall: WALL_E, opposite: WALL_W },
  { dx: 0, dy: 1, wall: WALL_S, opposite: WALL_N },
  { dx: -1, dy: 0, wall: WALL_W, opposite: WALL_E },
];

// ---------------------------------------------------------------------------
// Seeded RNG
// ---------------------------------------------------------------------------

// Folds any seed (number or string) plus the level index into a 32-bit
// state, so different levels never share a layout for the same seed.
function hashSeed(levelIndex, seed) {
  const text = `${levelIndex}:${seed === undefined ? 1 : seed}`;
  let h = 2166136261; // FNV-1a offset basis
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // Final avalanche so nearby seeds diverge immediately.
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return h >>> 0;
}

// mulberry32: tiny, fast, and good enough for level generation.
function createRng(levelIndex, seed) {
  let state = hashSeed(levelIndex, seed);
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(items, rng) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

// ---------------------------------------------------------------------------
// Grid helpers
// ---------------------------------------------------------------------------

function cellIndex(cols, x, y) {
  return y * cols + x;
}

function cellCoords(cols, index) {
  return { x: index % cols, y: Math.floor(index / cols) };
}

function inBounds(cols, rows, x, y) {
  return x >= 0 && x < cols && y >= 0 && y < rows;
}

// Removes the shared wall between two adjacent cells, on both sides, so
// wall data is always symmetric: A's east wall is B's west wall.
function knockDownWall(walls, cols, x, y, dir) {
  walls[cellIndex(cols, x, y)] &= ~dir.wall;
  walls[cellIndex(cols, x + dir.dx, y + dir.dy)] &= ~dir.opposite;
}

// Number of open passages out of a cell (1 = dead end).
function openDegree(walls, index) {
  let degree = 0;
  for (const dir of DIRECTIONS) {
    if (!(walls[index] & dir.wall)) degree++;
  }
  return degree;
}

// Breadth-first distances (in steps) from one cell to every cell,
// following open passages only. Unreached cells stay -1.
function bfsDistances(walls, cols, rows, fromIndex) {
  const dist = new Array(cols * rows).fill(-1);
  const queue = [fromIndex];
  dist[fromIndex] = 0;
  for (let head = 0; head < queue.length; head++) {
    const index = queue[head];
    const { x, y } = cellCoords(cols, index);
    for (const dir of DIRECTIONS) {
      if (walls[index] & dir.wall) continue;
      const nx = x + dir.dx;
      const ny = y + dir.dy;
      if (!inBounds(cols, rows, nx, ny)) continue;
      const next = cellIndex(cols, nx, ny);
      if (dist[next] !== -1) continue;
      dist[next] = dist[index] + 1;
      queue.push(next);
    }
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Maze carving
// ---------------------------------------------------------------------------

// Iterative recursive-backtracker: carves a perfect maze (exactly one
// path between any two cells) starting from the top-left corner.
function carvePerfectMaze(cols, rows, rng) {
  const walls = new Array(cols * rows).fill(WALL_N | WALL_E | WALL_S | WALL_W);
  const visited = new Array(cols * rows).fill(false);
  const stack = [{ x: 0, y: 0 }];
  visited[0] = true;

  while (stack.length > 0) {
    const current = stack[stack.length - 1];
    const options = DIRECTIONS.filter((dir) => {
      const nx = current.x + dir.dx;
      const ny = current.y + dir.dy;
      return inBounds(cols, rows, nx, ny) && !visited[cellIndex(cols, nx, ny)];
    });
    if (options.length === 0) {
      stack.pop();
      continue;
    }
    const dir = options[Math.floor(rng() * options.length)];
    const nx = current.x + dir.dx;
    const ny = current.y + dir.dy;
    knockDownWall(walls, cols, current.x, current.y, dir);
    visited[cellIndex(cols, nx, ny)] = true;
    stack.push({ x: nx, y: ny });
  }
  return walls;
}

// Knocks down ~8% extra internal walls (never border walls) to create
// loops. Each candidate wall is considered once, from its west/north cell.
function knockDownLoopWalls(walls, cols, rows, rng) {
  const candidates = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const index = cellIndex(cols, x, y);
      if (x + 1 < cols && (walls[index] & WALL_E)) {
        candidates.push({ x, y, dir: DIRECTIONS[1] }); // east wall
      }
      if (y + 1 < rows && (walls[index] & WALL_S)) {
        candidates.push({ x, y, dir: DIRECTIONS[2] }); // south wall
      }
    }
  }
  shuffleInPlace(candidates, rng);
  const toRemove = Math.min(
    candidates.length,
    Math.round(cols * rows * LOOP_WALL_FRACTION),
  );
  for (let i = 0; i < toRemove; i++) {
    const { x, y, dir } = candidates[i];
    knockDownWall(walls, cols, x, y, dir);
  }
}

// ---------------------------------------------------------------------------
// Placement: exit, keys, pearls, jellyfish
// ---------------------------------------------------------------------------

// The exit is the cell farthest (by swim distance) from the start, so the
// gate always sits at the deep end of the reef. Ties break by RNG.
function pickExitIndex(distFromStart, rng) {
  let best = 0;
  let ties = [0];
  for (let i = 1; i < distFromStart.length; i++) {
    if (distFromStart[i] > best) {
      best = distFromStart[i];
      ties = [i];
    } else if (distFromStart[i] === best) {
      ties.push(i);
    }
  }
  return ties[Math.floor(rng() * ties.length)];
}

// Greedy maximin spread: repeatedly take the candidate whose score —
// base desirability plus distance to everything already chosen — is
// highest. `minDistToChosen` is maintained with one BFS per pick, so
// spacing is measured in real swim steps, not straight-line distance.
// Optional `anchors` are cells chosen by an earlier pass (e.g. the
// early road tiles): new picks also spread away from them, without
// the anchors themselves being returned.
function greedySpread({ walls, cols, rows, count, candidates, baseScore, rng, anchors = [] }) {
  const jitter = new Map(candidates.map((i) => [i, rng() * 0.08]));
  const minDistToChosen = new Array(cols * rows).fill(Infinity);
  const chosen = [];
  const pool = new Set(candidates);

  for (const anchor of anchors) {
    const dist = bfsDistances(walls, cols, rows, anchor);
    for (let i = 0; i < dist.length; i++) {
      if (dist[i] >= 0 && dist[i] < minDistToChosen[i]) {
        minDistToChosen[i] = dist[i];
      }
    }
  }

  while (chosen.length < count && pool.size > 0) {
    let bestIndex = -1;
    let bestScore = -Infinity;
    for (const index of pool) {
      const spread = chosen.length === 0 && anchors.length === 0
        ? 0
        : Math.min(minDistToChosen[index], 40) / 40;
      const score = baseScore(index) + spread * 0.9 + jitter.get(index);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    chosen.push(bestIndex);
    pool.delete(bestIndex);
    const dist = bfsDistances(walls, cols, rows, bestIndex);
    for (let i = 0; i < dist.length; i++) {
      if (dist[i] >= 0 && dist[i] < minDistToChosen[i]) {
        minDistToChosen[i] = dist[i];
      }
    }
  }
  return chosen;
}

// Keys hide in dead ends far from the start: a detour you must commit to,
// not a pickup on the main path. If a small maze runs out of dead ends,
// far cells fill in (the dead-end bonus simply stops applying).
function pickKeyCells(ctx, count) {
  const { walls, cols, rows, distFromStart, maxDist, occupied, rng } = ctx;
  const candidates = [];
  for (let i = 0; i < cols * rows; i++) {
    if (!occupied.has(i) && distFromStart[i] > 0) candidates.push(i);
  }
  const baseScore = (index) =>
    (distFromStart[index] / maxDist) * 1.2 +
    (openDegree(walls, index) === 1 ? 0.55 : 0);
  return greedySpread({ walls, cols, rows, count, candidates, baseScore, rng });
}

// Pearls reward exploring the whole reef: spread as evenly as possible
// over every cell, but never in the first couple of steps from spawn.
function pickPearlCells(ctx, count) {
  const { walls, cols, rows, distFromStart, occupied, rng } = ctx;
  let candidates = [];
  for (let i = 0; i < cols * rows; i++) {
    if (!occupied.has(i) && distFromStart[i] >= 3) candidates.push(i);
  }
  if (candidates.length < count) {
    candidates = [];
    for (let i = 0; i < cols * rows; i++) {
      if (!occupied.has(i) && distFromStart[i] > 0) candidates.push(i);
    }
  }
  // A slight pull toward deeper water keeps early pearls from clustering
  // around the entrance while the maximin term does the spreading.
  const baseScore = (index) => Math.min(distFromStart[index], 30) / 30 * 0.25;
  return greedySpread({ walls, cols, rows, count, candidates, baseScore, rng });
}

// Jellyfish patrol the deep half: far from the start so the opening is
// safe, a few steps clear of the exit so the gate is never camped, and
// spread apart so they guard different corridors. The distance floor
// relaxes only if a layout somehow cannot fit them all.
function pickJellyCells(ctx, count, exitIndex, solutionLength) {
  const { walls, cols, rows, distFromStart, occupied, rng } = ctx;
  const distFromExit = bfsDistances(walls, cols, rows, exitIndex);
  let floor = Math.max(8, Math.floor(solutionLength * 0.35));
  let candidates = [];
  while (floor > 0) {
    candidates = [];
    for (let i = 0; i < cols * rows; i++) {
      if (occupied.has(i)) continue;
      if (distFromStart[i] >= floor && distFromExit[i] >= 3) candidates.push(i);
    }
    if (candidates.length >= count) break;
    floor = Math.floor(floor / 2);
  }
  const baseScore = (index) => Math.min(distFromStart[index], 40) / 40 * 0.3;
  return greedySpread({ walls, cols, rows, count, candidates, baseScore, rng });
}

// ---------------------------------------------------------------------------
// Placement: road rewards & penalties
// ---------------------------------------------------------------------------

// Road tiles turn corridors into decisions: rewards are worth a detour,
// penalties are worth routing around. Every level guarantees one star,
// one boost, one urchin, and one whirlpool; the remaining kinds are
// drawn from these weighted pools (seeded shuffle, so the mix varies
// per run). Weights keep the strongest effects rare: extra boosts and
// whirlpools appear half as often as the everyday tiles, and heart
// coral only joins from the second dive, once jellyfish pressure makes
// a spare heart meaningful.
const REWARD_FILL_POOL = ['sonar', 'time', 'star', 'sonar', 'heart', 'boost', 'time', 'star'];
const PENALTY_FILL_POOL = ['kelp', 'ink', 'urchin', 'kelp', 'ink', 'whirlpool', 'urchin'];

// The opening band: close enough that the first route choice already
// involves a tile (and a screenshot of the spawn area shows them), far
// enough that nothing triggers in the first few steps.
const ROAD_TILE_MIN_DIST = 4;
const ROAD_TILE_EARLY_MAX_DIST = 14;

// Draws `count` kinds from a weighted pool by shuffling copies of it,
// so proportions hold over a level while order stays seed-dependent.
function drawFillKinds(pool, count, rng) {
  const kinds = [];
  while (kinds.length < count) {
    kinds.push(...shuffleInPlace([...pool], rng));
  }
  return kinds.slice(0, count);
}

// Picks road-tile cells inside one swim-distance band. Corridor cells
// (open degree >= 2) are strongly preferred — a tile in a dead end is
// no decision at all, since you only enter it on purpose — so the
// degree floor relaxes only when a band cannot fit the tiles, and the
// band itself widens only as a last resort. In practice the first
// stage always fits; the ladder exists so counts can never break.
function pickRoadTileCells(ctx, count, { minDist, maxDist, anchors, baseScore }) {
  const { walls, cols, rows, distFromStart, occupied, rng } = ctx;
  const stages = [
    { minDegree: 2, lo: minDist, hi: maxDist },
    { minDegree: 1, lo: minDist, hi: maxDist },
    { minDegree: 2, lo: ROAD_TILE_MIN_DIST, hi: Infinity },
    { minDegree: 1, lo: ROAD_TILE_MIN_DIST, hi: Infinity },
  ];
  let candidates = [];
  for (const stage of stages) {
    candidates = [];
    for (let i = 0; i < cols * rows; i++) {
      if (occupied.has(i)) continue;
      if (distFromStart[i] < stage.lo || distFromStart[i] > stage.hi) continue;
      if (openDegree(walls, i) < stage.minDegree) continue;
      candidates.push(i);
    }
    if (candidates.length >= count) break;
  }
  return greedySpread({ walls, cols, rows, count, candidates, baseScore, rng, anchors });
}

// Places all reward and penalty tiles for one level. Two rewards and
// one penalty land in the early band, pinned to star / boost / urchin
// so the opening minutes teach the core loop: chase the glow, dodge
// the spikes. The rest spread through the deep water (whirlpool
// guaranteed among them), anchored on the early tiles so the whole
// set stays evenly distributed instead of clustering. Runs after
// keys, pearls, and jellyfish, so their placement — and the RNG
// stream they consumed — is exactly what it was before road tiles.
function placeRoadTiles(ctx, levelIndex, rewardCount, penaltyCount) {
  const { walls, cols, distFromStart, occupied, rng } = ctx;

  // Junctions (degree 3-4) read best and force a real route choice,
  // so they earn a small bonus in both bands.
  const junctionBonus = (index) => Math.max(0, openDegree(walls, index) - 2) * 0.15;
  // Early tiles favour the middle of the band: visible soon, but not
  // stepped on before the player has seen the first fork.
  const earlyScore = (index) =>
    0.35 * (1 - Math.abs(distFromStart[index] - 9) / 10) + junctionBonus(index);
  // Deep tiles pull toward deeper water, where the bigger risks and
  // the exit run live.
  const deepScore = (index) =>
    Math.min(distFromStart[index], 45) / 45 * 0.45 + junctionBonus(index);

  const earlyIndexes = pickRoadTileCells(ctx, 3, {
    minDist: ROAD_TILE_MIN_DIST,
    maxDist: ROAD_TILE_EARLY_MAX_DIST,
    anchors: [],
    baseScore: earlyScore,
  });
  earlyIndexes.forEach((i) => occupied.add(i));

  const deepCount = rewardCount + penaltyCount - 3;
  const deepIndexes = pickRoadTileCells(ctx, deepCount, {
    minDist: ROAD_TILE_EARLY_MAX_DIST + 1,
    maxDist: Infinity,
    anchors: earlyIndexes,
    baseScore: deepScore,
  });
  deepIndexes.forEach((i) => occupied.add(i));

  // Which specific cell is a reward versus a penalty is shuffled, so
  // the greedy pick order never biases one kind toward better spots.
  shuffleInPlace(earlyIndexes, rng);
  shuffleInPlace(deepIndexes, rng);
  const rewardIndexes = [...earlyIndexes.slice(0, 2), ...deepIndexes.slice(0, rewardCount - 2)];
  const penaltyIndexes = [earlyIndexes[2], ...deepIndexes.slice(rewardCount - 2)];

  const rewardPool = levelIndex === 0
    ? REWARD_FILL_POOL.filter((kind) => kind !== 'heart')
    : REWARD_FILL_POOL;
  const rewardKinds = ['star', 'boost', ...drawFillKinds(rewardPool, rewardCount - 2, rng)];
  const penaltyKinds = ['urchin', 'whirlpool', ...drawFillKinds(PENALTY_FILL_POOL, penaltyCount - 2, rng)];

  const toTiles = (indexes, kinds) =>
    indexes.map((index, i) => ({ ...cellCoords(cols, index), kind: kinds[i] }));
  return {
    rewardCells: toTiles(rewardIndexes, rewardKinds),
    penaltyCells: toTiles(penaltyIndexes, penaltyKinds),
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

// Builds one deterministic level. `levelIndex` is clamped into range so a
// stray UI value can never crash a run; `seed` may be a number or string.
export function generateMaze(levelIndex, seed) {
  const level = Math.max(0, Math.min(LEVELS.length - 1, Math.floor(levelIndex) || 0));
  const { cols, rows, keys, pearls, jellies, rewards, penalties } = LEVELS[level];
  const rng = createRng(level, seed);

  const walls = carvePerfectMaze(cols, rows, rng);
  knockDownLoopWalls(walls, cols, rows, rng);

  const start = { x: 0, y: 0 };
  const startIndex = cellIndex(cols, start.x, start.y);
  const distFromStart = bfsDistances(walls, cols, rows, startIndex);
  const maxDist = Math.max(...distFromStart);

  const exitIndex = pickExitIndex(distFromStart, rng);
  const exit = cellCoords(cols, exitIndex);
  const solutionLength = distFromStart[exitIndex];

  const occupied = new Set([startIndex, exitIndex]);
  const ctx = { walls, cols, rows, distFromStart, maxDist, occupied, rng };

  const keyIndexes = pickKeyCells(ctx, keys);
  keyIndexes.forEach((i) => occupied.add(i));

  const pearlIndexes = pickPearlCells(ctx, pearls);
  pearlIndexes.forEach((i) => occupied.add(i));

  const jellyIndexes = pickJellyCells(ctx, jellies, exitIndex, solutionLength);
  jellyIndexes.forEach((i) => occupied.add(i));

  // Road tiles go last: they fill the corridors the older placements
  // left free, never displacing a key, pearl, or jellyfish.
  const { rewardCells, penaltyCells } = placeRoadTiles(ctx, level, rewards, penalties);

  const toCells = (indexes) => indexes.map((i) => cellCoords(cols, i));
  return {
    cols,
    rows,
    walls,
    start,
    exit,
    keyCells: toCells(keyIndexes),
    pearlCells: toCells(pearlIndexes),
    jellyCells: toCells(jellyIndexes),
    rewardCells,
    penaltyCells,
    solutionLength,
  };
}
