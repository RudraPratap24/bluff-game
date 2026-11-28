const test = require('node:test');
const assert = require('node:assert/strict');
const { createDeck, distribute, createGame, selectRank, playCards, resolveChallenge, continueChallenge, publicState } = require('../server/gameEngine');

test('creates and distributes a complete deck without duplicates', () => {
  const deck = createDeck();
  assert.equal(deck.length, 52);
  const hands = distribute(deck, ['a', 'b', 'c']);
  assert.equal(Object.values(hands).flat().length, 52);
  assert.equal(new Set(Object.values(hands).flat().map((card) => card.id)).size, 52);
});

test('truthful challenge gives the pile to the challenger', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  selectRank(game, 'a', game.hands.a[0].rank, '1');
  const card = game.hands.a.find((item) => item.rank === game.declaredRank);
  const before = game.hands.b.length;
  playCards(game, 'a', [card.id], '2');
  const result = resolveChallenge(game, 'b', '3');
  assert.equal(result.liar, false);
  assert.equal(game.reveal.liar, false);
  assert.equal(game.reveal.loserId, 'b');
  assert.equal(game.currentTurn, 'a');
  assert.equal(result.nextTurnId, 'a');
  assert.equal(game.hands.b.length, before + 1);
  assert.equal(game.pile.length, 0);
});

test('a lie gives the pile to the player who played it', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  selectRank(game, 'a', 'A', '1');
  const card = game.hands.a.find((item) => item.rank !== 'A');
  const before = game.hands.a.length;
  playCards(game, 'a', [card.id], '2');
  const result = resolveChallenge(game, 'b', '3');
  assert.equal(result.liar, true);
  assert.equal(game.reveal.liar, true);
  assert.equal(game.reveal.loserId, 'a');
  assert.equal(game.currentTurn, 'b');
  assert.equal(result.nextTurnId, 'b');
  assert.equal(game.hands.a.length, before);
});

test('only the clockwise next player can respond to a challenge', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  selectRank(game, 'a', 'A', '1');
  playCards(game, 'a', [game.hands.a[0].id], '2');
  assert.equal(publicState(game, 'b').challenge.canChallenge, true);
  assert.equal(publicState(game, 'c').challenge.canChallenge, false);
  assert.throws(() => continueChallenge(game, 'c', '3'), /Only the next player/);
  continueChallenge(game, 'b', '4');
  assert.equal(game.currentTurn, 'b');
});

test('a caught bluff gives the next turn to the challenger', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  selectRank(game, 'a', 'A', '1');
  const card = game.hands.a.find((item) => item.rank !== 'A');
  playCards(game, 'a', [card.id], '2');
  resolveChallenge(game, 'b', '3');
  assert.equal(game.currentTurn, 'b');
});

test('a wrong call gives the next turn to the player who played truthfully', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  selectRank(game, 'a', game.hands.a[0].rank, '1');
  const card = game.hands.a.find((item) => item.rank === game.declaredRank);
  playCards(game, 'a', [card.id], '2');
  resolveChallenge(game, 'b', '3');
  assert.equal(game.currentTurn, 'a');
});

test('emptying your hand wins when nobody calls bluff', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  game.hands.a = game.hands.a.slice(0, 1);
  selectRank(game, 'a', game.hands.a[0].rank, '1');
  playCards(game, 'a', [game.hands.a[0].id], '2');
  continueChallenge(game, 'b', '3');
  assert.equal(game.phase, 'won');
  assert.equal(game.winner, 'a');
});

test('emptying your hand truthfully wins a wrong bluff call', () => {
  const game = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]);
  game.hands.a = game.hands.a.slice(0, 1);
  selectRank(game, 'a', game.hands.a[0].rank, '1');
  playCards(game, 'a', [game.hands.a[0].id], '2');
  resolveChallenge(game, 'b', '3');
  assert.equal(game.phase, 'won');
  assert.equal(game.winner, 'a');
});
