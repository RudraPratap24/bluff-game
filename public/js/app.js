const socket = io();
const $ = (id) => document.getElementById(id);
const RANKS = ['K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2', 'A'];
const HAND_ORDER = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const CHALLENGE_MS = 12000; // matches the server's challenge window
const DEAL_GAP = 38; // ms between dealt cards
const FLIGHT_MS = 480;
const PICKUP_DELAY = 700; // pile flies to the loser after the reveal pops
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const TOKEN_KEY = 'bluff-session';
let room; let state; let myId; let selected = new Set();
let challengeAnimation = null; let throwAnimation = null; let toastTimer;
let handKey = '';
const arrivals = new Map(); // cardId -> performance.now() time the card lands in your hand

function show(view) {
  if ($(view).classList.contains('active')) return;
  document.querySelectorAll('.screen').forEach((section) => section.classList.remove('active'));
  $(view).classList.add('active');
  document.body.classList.toggle('game-started', view === 'game');
}
function toast(message) {
  $('toast').textContent = message; $('toast').classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2600);
}
function actionId() { return crypto.randomUUID(); }
function myTurn(phase) { return state && state.phase === phase && state.currentTurn === myId; }
function nameOf(id) { return state?.players.find((p) => p.id === id)?.name || 'Player'; }
function seatEl(id) { return id === myId ? $('hand') : document.querySelector(`.opponent[data-id="${CSS.escape(id)}"]`); }
function pileEl() { return document.querySelector('#game .pile'); }
function sortedHand() { return [...state.hand].sort((a, b) => HAND_ORDER.indexOf(a.rank) - HAND_ORDER.indexOf(b.rank) || a.suit.localeCompare(b.suit)); }

document.querySelectorAll('[data-view]').forEach((button) => button.onclick = () => show(button.dataset.view));
function submit(form, event, eventName) {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  socket.emit(eventName, data, (result) => {
    if (result?.error) return toast(result.error);
    room = result.room; myId = result.playerId;
    try { sessionStorage.setItem(TOKEN_KEY, result.token); } catch {}
    renderRoom(); show('lobby');
  });
}
$('create-form').onsubmit = (e) => submit($('create-form'), e, 'create-room');
$('join-form').onsubmit = (e) => submit($('join-form'), e, 'join-room');
$('copy-code').onclick = () => navigator.clipboard?.writeText(room.code).then(() => toast('Room code copied.'));
$('ready-button').onclick = () => socket.emit('player-ready', !room.players.find((p) => p.id === myId)?.ready);
$('start-button').onclick = () => socket.emit('start-game');
function leaveRoom() {
  socket.emit('leave-room');
  room = null; state = null; myId = null; selected.clear(); arrivals.clear(); handKey = '';
  try { sessionStorage.removeItem(TOKEN_KEY); } catch {}
  show('landing');
}
$('leave-button').onclick = leaveRoom;
$('exit-button').onclick = () => {
  if (state?.phase === 'won' || confirm('Leave this game? Your cards will be discarded and you cannot rejoin.')) leaveRoom();
};
// Host-only kick buttons live in the lobby list and on opponent seats.
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-kick]');
  if (!button) return;
  const name = room?.players.find((p) => p.id === button.dataset.kick)?.name || 'this player';
  if (confirm(`Remove ${name} from the room?`)) socket.emit('kick-player', button.dataset.kick);
});
socket.on('kicked', (roomName) => { leaveRoom(); toast(`You were removed from ${roomName} by the host.`); });

// Rejoin your seat after a refresh or a dropped connection.
socket.on('connect', () => {
  let token; try { token = sessionStorage.getItem(TOKEN_KEY); } catch {}
  if (!token) return;
  socket.emit('resume', token, (result) => {
    if (result?.error) { try { sessionStorage.removeItem(TOKEN_KEY); } catch {} return; }
    room = result.room; myId = result.playerId;
    if (room.phase === 'lobby') { renderRoom(); show('lobby'); }
  });
});

function kickButton(id, label = 'Kick') {
  return room?.hostId === myId && id !== myId ? `<button class="kick" data-kick="${escapeHtml(id)}" title="Remove player" aria-label="Remove player">${label}</button>` : '';
}
function renderRoom() {
  const me = room.players.find((p) => p.id === myId);
  $('room-code').textContent = room.code; $('room-name').textContent = room.name;
  $('players').innerHTML = room.players.map((p) => `<div class="player-row"><span>${escapeHtml(p.name)} ${p.id === room.hostId ? '✦' : ''}${p.id === myId ? ' <em>(you)</em>' : ''}</span><span class="row-right"><small class="${p.ready ? 'ready' : ''}">${p.ready ? 'READY' : 'NOT READY'} · ${p.online ? 'ONLINE' : 'OFFLINE'}</small>${kickButton(p.id)}</span></div>`).join('');
  $('lobby-message').textContent = room.players.length < 3 ? 'Waiting for at least 3 players to start.' : 'Ready up, then let the host deal.';
  $('ready-button').textContent = me?.ready ? 'I’m ready ✓' : 'Mark ready';
  $('start-button').style.display = room.hostId === myId ? '' : 'none';
}
socket.on('room-state', (next) => {
  room = next;
  if (next.phase === 'lobby') {
    state = null; selected.clear(); arrivals.clear(); handKey = '';
    renderRoom(); show('lobby');
  }
});
socket.on('game-state', (next) => {
  const fresh = !state && next.history.length === 1;
  const before = state ? new Set(state.hand.map((c) => c.id)) : null;
  state = next;
  show('game');
  const now = performance.now();
  if (fresh) {
    const seat = state.players.findIndex((p) => p.id === myId);
    const n = state.players.length;
    sortedHand().forEach((card, k) => arrivals.set(card.id, now + (k * n + seat) * DEAL_GAP + FLIGHT_MS));
  } else if (before) {
    sortedHand().filter((c) => !before.has(c.id)).forEach((card, i) => arrivals.set(card.id, now + PICKUP_DELAY + FLIGHT_MS + i * 35));
  }
  renderGame();
  if (fresh) dealAnimation();
});
socket.on('error-message', toast);
socket.on('round-cleared', (result) => toast(`ROUND CLEARED! The pile was discarded. ${nameOf(result.nextTurnId)} declares the next rank.`));
socket.on('cards-thrown', (move) => {
  fly(seatEl(move.playerId), pileEl(), move.count, { gap: 70 });
  throwAnimation = move;
  renderGame();
  setTimeout(() => { if (throwAnimation === move) { throwAnimation = null; renderGame(); } }, 1100);
});
socket.on('challenge-result', (result) => {
  fly(pileEl(), seatEl(result.loserId), Math.min(state?.pileCount || result.cards.length, 12), { gap: 35, delay: PICKUP_DELAY });
  const revealed = result.cards?.map((card) => `${card.rank}${card.suit}`).join(', ');
  challengeAnimation = result;
  renderGame();
  toast(`${result.liar ? 'BLUFF CAUGHT — challenger gets the turn' : 'WRONG CALL — original player gets the turn'} (${revealed || 'cards'})`);
  setTimeout(() => { if (challengeAnimation === result) { challengeAnimation = null; renderGame(); } }, 4500);
});

// Animate `count` card backs flying between two elements' centres.
function fly(fromEl, toEl, count, { gap = 60, delay = 0, deck = false } = {}) {
  if (calm || !fromEl || !toEl || !count) return;
  const a = fromEl.getBoundingClientRect(); const b = toEl.getBoundingClientRect();
  const x0 = a.left + a.width / 2; const y0 = a.top + a.height / 2;
  const dx = b.left + b.width / 2 - x0; const dy = b.top + b.height / 2 - y0;
  for (let i = 0; i < count; i += 1) {
    const el = document.createElement('div');
    el.className = 'fly-card'; el.style.left = `${x0}px`; el.style.top = `${y0}px`;
    document.body.append(el);
    const spin = Math.round((Math.random() - 0.5) * 50);
    el.animate([
      { transform: 'translate(-50%,-50%) scale(.75)', opacity: deck ? 1 : 0 },
      { transform: 'translate(-50%,-50%) scale(.9)', opacity: 1, offset: 0.12 },
      { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${spin}deg) scale(.7)`, opacity: 0.9 }
    ], { duration: FLIGHT_MS, delay: delay + i * gap, easing: 'cubic-bezier(.25,.8,.25,1)', fill: 'both' }).onfinish = () => el.remove();
  }
}
// Deal round-robin from the centre: seat s gets cards s, s+n, s+2n, ...
function dealAnimation() {
  const n = state.players.length;
  state.players.forEach((p, seat) => fly(pileEl(), seatEl(p.id), p.cards, { gap: DEAL_GAP * n, delay: seat * DEAL_GAP, deck: true }));
}

function renderGame() {
  $('game-room-name').textContent = room?.name || 'Bluff table';
  const self = state.players.find((p) => p.id === myId);
  $('self-player').innerHTML = self ? `<b>${escapeHtml(self.name)}</b><small>${self.cards} cards ${self.isTurn ? '· YOUR TURN' : ''}</small>` : '';
  $('self-player').classList.toggle('turn', Boolean(self?.isTurn));
  $('pile-count').textContent = state.pileCount; $('declared').textContent = state.declaredRank ? `Declared: ${state.declaredRank}` : 'Choose a rank';
  const stack = Math.min(state.pileCount, 8);
  if ($('pile-stack').childElementCount !== stack) $('pile-stack').innerHTML = Array.from({ length: stack }, (_, i) => `<i style="--r:${(i * 37) % 30 - 15}deg;--x:${(i * 13) % 9 - 4}px"></i>`).join('');
  $('turn-label').textContent = state.phase === 'won' ? `${state.winner === myId ? 'You win!' : 'Game over'}` : state.currentTurn === myId ? 'Your turn' : `${nameOf(state.currentTurn)}'s turn`;
  const opponents = state.players.filter((p) => p.id !== myId);
  $('opponents').innerHTML = opponents.map((p, index) => `<div class="opponent ${p.isTurn ? 'turn' : ''} ${p.online === false ? 'offline' : ''}" data-id="${escapeHtml(p.id)}" style="${seatStyle(index, opponents.length)}">${kickButton(p.id, '✕')}<b>${escapeHtml(p.name)}</b><small>${p.cards} cards ${p.isTurn ? '· TURN' : ''}${p.online === false ? ' · OFFLINE' : ''}</small></div>`).join('');
  renderHand();
  const picker = $('rank-picker'); picker.innerHTML = myTurn('choosing-rank') ? RANKS.map((r) => `<button data-rank="${r}">${r}</button>`).join('') : '';
  picker.querySelectorAll('[data-rank]').forEach((button) => button.onclick = () => socket.emit('select-rank', { rank: button.dataset.rank, actionId: actionId() }));
  updatePlayControls();
  $('play-button').onclick = () => { socket.emit('play-cards', { cardIds: [...selected], actionId: actionId() }); selected.clear(); };
  $('skip-button').disabled = !myTurn('playing');
  $('skip-button').onclick = () => { socket.emit('skip-turn', { actionId: actionId() }); selected.clear(); };
  $('challenge-box').innerHTML = challengeBox();
  if ($('call')) $('call').onclick = () => socket.emit('call-bluff', { actionId: actionId() });
  if ($('continue')) $('continue').onclick = () => socket.emit('continue-play', { actionId: actionId() });
  if ($('rematch')) $('rematch').onclick = () => socket.emit('rematch');
  const reveal = challengeAnimation || state.reveal;
  $('reveal-overlay').innerHTML = reveal ? `<div class="reveal-title">${reveal.liar ? 'BLUFF CAUGHT' : 'WRONG CALL'}</div><div class="reveal-cards">${reveal.cards.map((card, i) => `<span class="reveal-card ${card.suit === '♥' || card.suit === '♦' ? 'red' : ''}" style="animation-delay:${i * 90}ms">${card.rank}${card.suit}</span>`).join('')}</div><div class="reveal-result">${escapeHtml(nameOf(reveal.loserId))} takes the pile</div><div class="transfer-arrow">↘ PILE TRANSFERRED</div>` : '';
  $('throw-animation').innerHTML = throwAnimation ? `<b>${escapeHtml(throwAnimation.playerName)} played ${throwAnimation.count} card${throwAnimation.count === 1 ? '' : 's'}</b>` : '';
  $('round-announcement').innerHTML = state.announcement ? `<b>${state.announcement.title}</b><span>${state.announcement.message}</span><div class="discard-flight">✦ ✦ ✦</div>` : '';
  $('history').innerHTML = state.history.map((item) => `<div>• ${escapeHtml(item)}</div>`).join('');
}
// Spread opponents clockwise from your left, over the top, to your right (200° → -20°).
function seatStyle(index, count) {
  const angle = (200 - 220 * ((index + 0.5) / count)) * Math.PI / 180;
  return `--cx:${Math.cos(angle).toFixed(3)};--cy:${Math.sin(angle).toFixed(3)}`;
}
function challengeBox() {
  if (state.phase === 'won') {
    const host = room?.hostId === myId;
    return `<div class="challenge-heading">🏆 ${state.winner === myId ? 'You win!' : `${escapeHtml(nameOf(state.winner))} wins!`}</div>${host ? '<div class="challenge-actions"><button id="rematch">Play again</button></div>' : '<div class="challenge-note">Waiting for the host to start a rematch…</div>'}`;
  }
  if (state.phase !== 'challenging' || !state.challenge) return '';
  const elapsed = CHALLENGE_MS - (state.challenge.remainingMs ?? CHALLENGE_MS);
  const timer = `<div class="challenge-timer"><i style="animation-duration:${CHALLENGE_MS}ms;animation-delay:-${elapsed}ms"></i></div>`;
  if (!state.challenge.canChallenge) return `<div class="challenge-note">${escapeHtml(nameOf(state.challenge.challengerId))} is deciding whether to call bluff…</div>${timer}`;
  return `<div class="challenge-heading">Did ${escapeHtml(state.lastMove.playerName)} tell the truth?</div><div class="challenge-actions"><button id="call">CALL BLUFF</button><button id="continue">ACCEPT / CONTINUE</button></div>${timer}`;
}
// Rebuild the hand only when its cards change; selection just toggles classes so CSS transitions stay smooth.
function renderHand() {
  const ids = new Set(state.hand.map((c) => c.id));
  selected.forEach((id) => { if (!ids.has(id)) selected.delete(id); });
  const hand = sortedHand();
  const key = hand.map((c) => c.id).join();
  if (key !== handKey) {
    handKey = key;
    const now = performance.now();
    $('hand').innerHTML = hand.map((card) => {
      const wait = arrivals.has(card.id) ? Math.round(arrivals.get(card.id) - now) : null;
      if (wait !== null && wait < -400) arrivals.delete(card.id);
      const arrive = wait !== null && wait >= -400 && !calm ? ` arrive" style="animation-delay:${wait}ms` : '';
      return `<button class="card ${card.suit === '♥' || card.suit === '♦' ? 'red' : ''}${arrive}" data-card="${card.id}"><span>${card.rank}</span><small>${card.suit}</small></button>`;
    }).join('');
  }
  $('hand').classList.toggle('can-pick', myTurn('playing'));
  $('hand').querySelectorAll('[data-card]').forEach((el) => el.classList.toggle('selected', selected.has(el.dataset.card)));
}
$('hand').onclick = (event) => {
  const el = event.target.closest('[data-card]');
  if (!el || !myTurn('playing')) return;
  const id = el.dataset.card;
  if (selected.has(id)) selected.delete(id); else selected.add(id);
  el.classList.toggle('selected', selected.has(id));
  updatePlayControls();
};
function updatePlayControls() {
  const offline = state.players.find((p) => p.id === state.currentTurn && p.online === false);
  $('status').textContent = offline && ['playing', 'choosing-rank'].includes(state.phase) ? `${offline.name} is offline — their turn is skipped after 1 minute.`
    : myTurn('playing') ? `YOUR TURN · Declared: ${state.declaredRank} | Selected: ${selected.size} card${selected.size === 1 ? '' : 's'}`
    : state.phase === 'challenging' ? `CHALLENGE WINDOW · ${state.lastMove.playerName} played ${state.lastMove.count} card${state.lastMove.count === 1 ? '' : 's'}.`
      : state.phase === 'won' ? 'The table has a winner.'
        : state.phase === 'playing' ? `Declared: ${state.declaredRank}` : myTurn('choosing-rank') ? 'Choose a rank to begin.' : `${nameOf(state.currentTurn)} is choosing a rank.`;
  $('play-button').disabled = !(myTurn('playing') && selected.size);
  $('play-button').textContent = `Play ${selected.size || ''} selected`;
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[char])); }
