# Finnish multiplayer worker

Authoritative Cloudflare Worker + SQLite-backed Durable Object (`InisRoom`) for online 2–4 player Finnish games (with optional AI Leaders).

## Architecture

- **One Durable Object per room code** (`ROOMS` binding, SQLite storage, free Workers plan compatible).
- **Authoritative rules & anti-cheat:** the full `GameState` lives exclusively inside the Durable Object. Every connected WebSocket receives its own strictly redacted `PlayerView` (`getPlayerView`) and redacted event list (`redactEvents`). Opponents' Village cards, Rune Songs, draft packs, set-aside cards, and deck order are never sent over the wire.
- **Hibernation:** rooms use the WebSocket Hibernation API and edge auto-response for keep-alive pings (`{"type":"ping"}` -> `{"type":"pong"}`), so idle rooms sleep at zero CPU cost.
- **Server-side AI bots:** mixed human + bot rooms schedule bot turns using Durable Object Alarms.
- **Reconnect & spectator support:** each claimed human seat receives a secret token stored in `localStorage` so page reloads or dropped mobile connections reclaim the exact seat mid-game. Extra visitors join as spectators with all hands hidden; anyone can also choose to just watch (`join` with `spectate: true`) and take an open lobby seat later. Spectator names are listed to everyone.
- **Leaving and absent hosts:** leaving mid-game hands the seat to the AI at once (the token still reclaims it). If the host drops out, the lowest connected human seat gets host controls until they return.
- **Rematch votes:** `rematch` marks a player ready; the new game starts when every connected player is ready. The host can send `force: true` to start without waiting.
- **Quick reactions:** players can send one of a fixed set of emoji (`emote`), rate-limited per connection. There is no free-text chat.
- **Bots pause when the room is empty** and resume when someone reconnects.

## Local development

```bash
cd worker
npm install
npm run dev
```

Then open the Finnish web app with `?server=http://localhost:8787` (e.g. `http://localhost:8000/?server=http://localhost:8787`).

## Deploy to Cloudflare

```bash
cd worker
npx wrangler login
npm run deploy
```

Wrangler prints your live worker URL (default expected by the client: `https://inis-mp.jimmyorr.workers.dev`, configured in `../src/mp/client.js`).

## Security notes

- `ALLOWED_ORIGINS` (in `wrangler.toml`) limits which sites may call the worker; localhost is always allowed.
- Game seeds are never sent to clients, and client-supplied seeds are ignored unless the worker runs with `ALLOW_FIXED_SEEDS = "true"` (local testing only). The engine is deterministic, so a known seed reveals every deal.
- Bump `PROTOCOL_VERSION` in `src/mp/protocol.js` whenever the engine or wire format changes; clients on a different version are asked to reload.
