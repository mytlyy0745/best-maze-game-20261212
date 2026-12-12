[![make.fun · best-maze-game-20261212-1200](https://make.fun/badge/best-maze-game-20261212-1200.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![rank](https://make.fun/badge/best-maze-game-20261212-1200/mytlyy0745/best-maze-game-20261212/rank.svg)](https://make.fun/bounty/best-maze-game-20261212-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)
[![reward](https://make.fun/badge/best-maze-game-20261212-1200/mytlyy0745/best-maze-game-20261212/reward.svg)](https://make.fun/bounty/best-maze-game-20261212-1200?utm_source=github&utm_medium=readme&utm_campaign=best-maze-game-20261212-1200)

# Tideglass Reef 🪸

A deep-sea maze game in plain static files — no build step, no network.
Open `game/index.html` in desktop Chrome (or serve `game/` with any static
server) and play.

## How to play
- **Goal:** swim the coral maze, collect every 🗝 tide key to open the
  golden **EXIT gate**, then swim out.
- **Controls:** WASD / arrow keys to swim; click any cell to swim there
  (pathfinding); P pause, R restart.
- **Map:** fog covers unexplored reef; the side **map fills in as you
  explore**, marking keys, jellyfish and the exit once seen.
- **Run:** every run is **timed and step-counted** against a par time.
  Pearls score +100; jellyfish stings cost a heart and +5 seconds.
- **Road bonuses & traps:** the corridors themselves pay and bite.
  Grab glowing **⭐ golden starfish** (+250), ride **🌀 tailwind currents**
  (speed x1.8), pop **🔮 sonar shells** to light up the reef, collect
  **💗 heart coral** and **⏳ hourglass pearls** (-6s) — but route around
  **🦔 sea urchins** (+4s), **🌪 whirlpools** (swept back toward the
  start), **🌿 kelp snares** (slowed) and **🦑 ink clouds** (vision
  shrinks). Every detour is a risk-vs-reward call against the par clock.
- **Levels:** 5 reefs from Shallow Reef (13×9) to Tideglass Heart (25×17),
  with more keys, pearls and jellyfish; star rating and best times saved.

## Screenshots
`screenshots/` holds real browser renders of the game (1280×720):
1. `01-explore.jpg` — mid-run: maze, HUD timer/steps, filling map (cover)
2. `02-title.jpg` — title screen with level select
3. `03-deep.jpg` — a deeper reef, gate open
4. `04-win.jpg` — level-clear settlement with stars and score

## Source layout
- `game/index.html` — page shell and HUD markup
- `game/style.css` — glassy deep-sea UI
- `game/src/maze.js` — level table and seeded maze generation
- `game/src/render.js` — canvas art: reef, pearls, keys, gate, jellyfish, road bonus/trap tiles
- `game/src/audio.js` — WebAudio-synthesized music and sound effects
- `game/src/game.js` — state machine, input, fog, jellyfish AI, road rewards & penalties, scoring
- `main.ts` — hand-in program: copies `game/` + `screenshots/` to the
  output directory and writes `dossier.json` via `vendor/makefun-game.ts`

MIT licensed. All art, names, music and code are original.

Entered on [make.fun](https://make.fun/?ref=89k0z65b)
