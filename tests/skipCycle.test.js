const test = require('node:test');
const assert = require('node:assert/strict');
const { createGame, selectRank, playCards, skipTurn, advanceAfterChallenge } = require('../server/gameEngine');

function game() {
  return createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }, { id: 'd', name: 'D' }]);
}
function closeChallenge(state) {
  state.challenge.expiresAt = 0;
  advanceAfterChallenge(state);
}

test('a complete skip cycle discards the pile and preserves cards', () => {
  const state = game();
  selectRank(state, 'a', 'A', 'rank');
  const card = state.hands.a[0];
  playCards(state, 'a', [card.id], 'play');
  closeChallenge(state);
  const totalBefore = state.pile.length + state.discardedCards.length + Object.values(state.hands).flat().length;
  assert.equal(skipTurn(state, 'b', 'skip-b').cycleComplete, false);
  assert.equal(skipTurn(state, 'c', 'skip-c').cycleComplete, false);
  assert.equal(skipTurn(state, 'd', 'skip-d').cycleComplete, false);
  const result = skipTurn(state, 'a', 'skip-a');
  assert.equal(result.cycleComplete, true);
  assert.equal(state.pile.length, 0);
  assert.equal(state.discardedCards.length, 1);
  assert.equal(state.announcement.title, 'ROUND CLEARED!');
  assert.equal(state.currentTurn, 'b');
  assert.equal(state.pile.length + state.discardedCards.length + Object.values(state.hands).flat().length, totalBefore);
});

test('a card addition resets an incomplete skip cycle', () => {
  const state = game();
  selectRank(state, 'a', 'A', 'rank');
  playCards(state, 'a', [state.hands.a[0].id], 'play-a');
  closeChallenge(state);
  skipTurn(state, 'b', 'skip-b');
  skipTurn(state, 'c', 'skip-c');
  state.currentTurn = 'd';
  playCards(state, 'd', [state.hands.d[0].id], 'play-d');
  assert.equal(state.consecutiveSkipCount, 0);
  assert.equal(state.skipPlayers.size, 0);
});

test('duplicate skips do not count twice', () => {
  const state = game();
  selectRank(state, 'a', 'A', 'rank');
  playCards(state, 'a', [state.hands.a[0].id], 'play');
  closeChallenge(state);
  skipTurn(state, 'b', 'skip-b');
  state.currentTurn = 'b';
  assert.throws(() => skipTurn(state, 'b', 'skip-b-again'), /already skipped/);
});

test('a complete skip cycle with an empty pile resets without a discard', () => {
  const state = game();
  selectRank(state, 'a', 'A', 'rank');
  skipTurn(state, 'a', 'skip-a');
  skipTurn(state, 'b', 'skip-b');
  skipTurn(state, 'c', 'skip-c');
  const result = skipTurn(state, 'd', 'skip-d');
  assert.equal(result.cycleComplete, true);
  assert.equal(result.discardedCount, 0);
  assert.equal(state.discardedCards.length, 0);
  assert.equal(state.pile.length, 0);
});
