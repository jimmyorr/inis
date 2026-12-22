<p align="center">
  <img src="./icons/icon-192.png" alt="Finnish" width="88" height="88" />
</p>

# Finnish

A browser-based strategy board game for 2–4 players of settlers, songs, and the Foxfire — playable solo against AI or online with friends.

**Play live:** https://inis.cowneck.com

## Highlights

- **Zero-build static web app:** pure HTML, CSS, and ES modules with no bundler or runtime dependencies.
- **Solo & online multiplayer:** play locally against heuristic AI bots (with adjustable bot speed and deterministic seeds) or host/join 2–4 player rooms over WebSockets with mixed humans, AI seats, spectators, rematch voting, quick reactions, and mid-game reconnection.
- **Authoritative rules engine:** complete 63-card set (17 Village cards, 16 Homestead cards, 30 Rune Songs) and 16 hex territories, with strict `PlayerView` redaction so hidden hands and deck order never leak to opponents or spectators.
- **Mobile-first PWA:** installable on iOS and Android, offline-capable via service worker (`sw.js`), screen wake lock during active games, and universal long-press contextual rules help on every card, territory, and HUD control.

## Rules overview

Each round alternates between **Winter** (assigning the Elder, checking victory, claiming territory Homestead cards, flipping the Cranes turn direction, and drafting Village cards) and **Summer** (playing cards, moving settlers, building Hillforts and Sacred Groves, resolving Feuds, or claiming a Foxfire Seeker token).

To win, hold a **Foxfire Seeker token** at step 2 of Winter while meeting at least one victory condition (each **Verse** counts as a wild +1 toward a single condition):

- **Reach (`T`):** settlers in **6** different territories.
- **Rule (`S`):** territory Leader (strictly most settlers) over **6** total opposing settlers.
- **Reverence (`G`):** settlers present in territories containing **6** total Sacred Groves.

Ties are broken by most conditions met, then by the current **Elder** (Leader of the First Hearth).

## Running locally

No build step is required. Serve the repository root with any static HTTP server:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

To run the online multiplayer backend locally, see [worker/README.md](./worker/README.md):

```bash
cd worker
npm install
npm run dev
```

Then open `http://localhost:8000/?server=http://localhost:8787`.

## Testing

Node.js (v22+) unit, multiplayer, and soak tests require zero external packages:

```bash
# Rules engine & multiplayer room/Durable Object tests
node --test tests/engine.test.js tests/mp.test.js

# 60 full headless AI-vs-AI games across 2, 3, and 4 players
node tests/soak.test.js
```

Browser end-to-end tests use Python Playwright:

```bash
python3 tests/e2e.py      # Desktop & mobile solo gameplay, draft, feud, long-press help
python3 tests/e2e_pwa.py  # Manifest, icons, service worker precache, offline play
python3 tests/e2e_mp.py   # Live 2-player online game against local Wrangler dev worker
```

## Project structure

```text
index.html                  App shell & PWA metadata
styles.css                  Responsive desktop/mobile styling
manifest.webmanifest        PWA manifest
sw.js                       Network-first offline service worker
icons/                      App icons & foxfire emblem
src/
  data/                     Card (63) and territory (16) definitions
  engine/                   Pure, deterministic rules engine & view redaction
  ai/                       Heuristic AI bot & turn runner
  controller/               LocalSession (solo + localStorage) & OnlineSession
  mp/                       Shared protocol helpers, room state, WebSocket client
  ui/                       SVG hex board, HUD, hand dock, prompts, modals, help, PWA
worker/                     Cloudflare Worker + SQLite Durable Object (InisRoom)
tests/                      Node unit/soak tests & Playwright E2E suites
```

## Deployment

- **Frontend:** static site hosted via GitHub Pages (`CNAME` → `inis.cowneck.com`). Pushing to `main` publishes automatically.
- **Multiplayer worker:** Cloudflare Worker with SQLite-backed Durable Objects (`worker/wrangler.toml`). Deploy with `cd worker && npm run deploy` whenever engine or multiplayer protocol code changes.
