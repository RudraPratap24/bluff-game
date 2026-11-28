# Bluff

Premium real-time multiplayer Bluff (Cheat / I Doubt It) built with Express, Socket.IO, vanilla JavaScript, and an authoritative server-side game engine.

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in three or more browser tabs. Create a room in one tab, share its six-character code, and join from the others. The host can start once at least three players are ready.

## Test

```bash
npm test
```

Players only receive their own hand. Other hands, the deck, and face-down pile cards remain server-side until a challenge is resolved.

Players can skip a turn. If every active player skips once without adding a card, the center pile is discarded into the server-side discard collection and a new round starts in clockwise order.

Room names are unique (case-insensitive); players join with the six-character room code. Refreshing the tab or a dropped connection rejoins your seat automatically (the session lives in `sessionStorage`; seats are held for 30 seconds).
