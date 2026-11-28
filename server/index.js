const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { Server } = require('socket.io');
const engine = require('./gameEngine');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();
const sessions = new Map(); // token -> { playerId, roomCode }
app.use(express.static(path.join(__dirname, '..', 'public')));

function code() {
  let value;
  do value = crypto.randomBytes(3).toString('hex').toUpperCase(); while (rooms.has(value));
  return value;
}
function roomState(room) {
  return { code: room.code, name: room.name, hostId: room.hostId, phase: room.game?.phase || 'lobby', players: room.players.map(({ id, name, ready, online }) => ({ id, name, ready, online })) };
}
function emitRoom(room) {
  if (room.game) room.game.players.forEach((gamePlayer) => {
    const roomPlayer = room.players.find((item) => item.id === gamePlayer.id);
    gamePlayer.online = Boolean(roomPlayer?.online);
  });
  io.to(room.code).emit('room-state', roomState(room));
  // Each socket joins a channel named after its stable player id, so this survives reconnects.
  if (room.game) room.players.forEach((p) => io.to(p.id).emit('game-state', engine.publicState(room.game, p.id)));
}
function fail(socket, message) { socket.emit('error-message', message); }
function getRoom(socket) { return rooms.get(socket.data.roomCode); }
function enter(socket, room, player) {
  player.socketId = socket.id; player.online = true;
  socket.data.playerId = player.id; socket.data.roomCode = room.code;
  socket.join(room.code); socket.join(player.id);
}
function newSession(room, player) {
  const token = crypto.randomUUID();
  sessions.set(token, { playerId: player.id, roomCode: room.code });
  return token;
}
function act(socket, fn) {
  const room = getRoom(socket);
  if (!room?.game) return fail(socket, 'No game in progress.');
  try { fn(room, socket.data.playerId); } catch (e) { fail(socket, e.message); }
}

io.on('connection', (socket) => {
  socket.on('create-room', ({ name, roomName, maxPlayers = 6, privacy = 'public' } = {}, done = () => {}) => {
    const playerName = String(name || '').trim().slice(0, 20);
    if (!playerName) return done({ error: 'Enter a nickname.' });
    const roomCode = code();
    const tableName = String(roomName || '').trim().slice(0, 32) || `Table ${roomCode}`;
    if ([...rooms.values()].some((r) => r.name.toLowerCase() === tableName.toLowerCase())) return done({ error: 'That room name is taken. Pick another.' });
    const room = { code: roomCode, name: tableName, maxPlayers: Math.min(8, Math.max(3, Number(maxPlayers) || 6)), privacy, hostId: socket.id, players: [], game: null };
    const player = { id: socket.id, name: playerName, ready: true };
    room.players.push(player);
    rooms.set(room.code, room); enter(socket, room, player);
    done({ room: roomState(room), playerId: player.id, token: newSession(room, player) }); emitRoom(room);
  });
  socket.on('join-room', ({ name, roomCode } = {}, done = () => {}) => {
    const room = rooms.get(String(roomCode || '').trim().toUpperCase());
    const playerName = String(name || '').trim().slice(0, 20);
    if (!room) return done({ error: 'Room not found.' });
    if (!playerName) return done({ error: 'Enter a nickname.' });
    if (room.game) return done({ error: 'This game has already started.' });
    if (room.players.length >= room.maxPlayers) return done({ error: 'Room is full.' });
    if (room.players.some((p) => p.name.toLowerCase() === playerName.toLowerCase())) return done({ error: 'That nickname is already in use.' });
    const player = { id: socket.id, name: playerName, ready: false };
    room.players.push(player); enter(socket, room, player);
    done({ room: roomState(room), playerId: player.id, token: newSession(room, player) }); emitRoom(room);
  });
  socket.on('resume', (token, done = () => {}) => {
    const session = sessions.get(token);
    const room = session && rooms.get(session.roomCode);
    const player = room?.players.find((p) => p.id === session.playerId);
    if (!player) { sessions.delete(token); return done({ error: 'Session expired.' }); }
    enter(socket, room, player);
    done({ room: roomState(room), playerId: player.id }); emitRoom(room);
  });
  socket.on('player-ready', (ready) => { const room = getRoom(socket); const p = room?.players.find((x) => x.id === socket.data.playerId); if (p && !room.game) { p.ready = Boolean(ready); emitRoom(room); } });
  socket.on('start-game', () => {
    const room = getRoom(socket);
    if (!room || room.hostId !== socket.data.playerId) return fail(socket, 'Only the host can start the game.');
    if (room.game) return fail(socket, 'The game has already started.');
    if (room.players.length < 3) return fail(socket, 'Waiting for at least 3 players to start.');
    if (room.players.some((p) => !p.ready)) return fail(socket, 'Everyone must be ready.');
    room.game = engine.createGame(room.players); emitRoom(room);
  });
  socket.on('select-rank', ({ rank, actionId } = {}) => act(socket, (room, me) => { engine.selectRank(room.game, me, rank, actionId); emitRoom(room); }));
  socket.on('play-cards', ({ cardIds, actionId } = {}) => act(socket, (room, me) => {
    engine.playCards(room.game, me, cardIds, actionId);
    io.to(room.code).emit('cards-thrown', { playerId: me, playerName: room.game.players.find((p) => p.id === me).name, count: room.game.lastMove.count });
    emitRoom(room);
  }));
  socket.on('skip-turn', ({ actionId } = {}) => act(socket, (room, me) => {
    const result = engine.skipTurn(room.game, me, actionId);
    if (result.cycleComplete && result.discardedCount > 0) io.to(room.code).emit('round-cleared', result);
    emitRoom(room);
  }));
  socket.on('call-bluff', ({ actionId } = {}) => act(socket, (room, me) => {
    const result = engine.resolveChallenge(room.game, me, actionId);
    io.to(room.code).emit('challenge-result', { ...result, nextTurnName: room.game.players.find((p) => p.id === result.nextTurnId)?.name });
    emitRoom(room);
    setTimeout(() => {
      if (room.game?.reveal?.loserId === result.loserId) { room.game.reveal = null; emitRoom(room); }
    }, 4500);
  }));
  socket.on('continue-play', ({ actionId } = {}) => act(socket, (room, me) => { engine.continueChallenge(room.game, me, actionId); emitRoom(room); }));
  socket.on('rematch', () => { const room = getRoom(socket); if (room?.game?.phase === 'won' && room.hostId === socket.data.playerId) { room.players.forEach((p) => { p.ready = p.id === room.hostId; }); room.game = null; emitRoom(room); } });
  socket.on('disconnect', () => {
    const room = getRoom(socket); if (!room) return;
    const p = room.players.find((item) => item.id === socket.data.playerId);
    if (!p || p.socketId !== socket.id) return; // already resumed on a newer socket
    p.online = false;
    setTimeout(() => {
      const current = rooms.get(room.code); if (!current) return;
      const same = current.players.find((item) => item.id === p.id);
      if (same && !same.online) {
        current.players = current.players.filter((item) => item.id !== p.id);
        if (current.hostId === p.id) current.hostId = current.players[0]?.id;
        if (!current.players.length) rooms.delete(current.code); else emitRoom(current);
      }
    }, 30000);
    emitRoom(room);
  });
});
setInterval(() => rooms.forEach((room) => { if (room.game && engine.advanceAfterChallenge(room.game)) emitRoom(room); }), 500);
const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`Bluff is running at http://localhost:${port}`));
