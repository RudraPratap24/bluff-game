const RANKS = ['K', 'Q', 'J', '10', '9', '8', '7', '6', '5', '4', '3', '2', 'A'];
const SUITS = ['♠', '♥', '♦', '♣'];

function createDeck() {
  return SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit, id: `${rank}${suit}` })));
}

function shuffle(cards, random = Math.random) {
  const result = [...cards];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function distribute(deck, playerIds) {
  const hands = Object.fromEntries(playerIds.map((id) => [id, []]));
  deck.forEach((card, index) => hands[playerIds[index % playerIds.length]].push(card));
  return hands;
}

function createGame(players) {
  const ids = players.map((player) => player.id);
  const deck = shuffle(createDeck());
  return {
    phase: 'choosing-rank',
    players: players.map((player) => ({ id: player.id, name: player.name, online: true })),
    hands: distribute(deck, ids),
    currentTurn: ids[0],
    declaredRank: null,
    pile: [],
    lastMove: null,
    challenge: null,
    reveal: null,
    consecutiveSkipCount: 0,
    lastSkipPlayerId: null,
    lastCardAdditionTimestamp: null,
    skipPlayers: new Set(),
    discardedCards: [],
    announcement: null,
    history: ['Choose the first declared rank.'],
    winner: null,
    actionIds: new Set()
  };
}

function player(game, id) {
  return game.players.find((item) => item.id === id);
}

function assertPlayer(game, id) {
  if (!player(game, id)) throw new Error('Player is not in this game.');
}

function useAction(game, actionId) {
  if (!actionId || game.actionIds.has(actionId)) throw new Error('Duplicate or missing action.');
  game.actionIds.add(actionId);
}

function selectRank(game, id, rank, actionId) {
  useAction(game, actionId);
  assertPlayer(game, id);
  if (game.phase !== 'choosing-rank' || game.currentTurn !== id) throw new Error('It is not your turn to choose a rank.');
  if (!RANKS.includes(rank)) throw new Error('Invalid declared rank.');
  game.declaredRank = rank;
  game.reveal = null;
  game.announcement = null;
  game.phase = 'playing';
  game.history.unshift(`${player(game, id).name} declared ${rank}.`);
}

function playCards(game, id, cardIds, actionId) {
  useAction(game, actionId);
  assertPlayer(game, id);
  if (game.phase !== 'playing' || game.currentTurn !== id) throw new Error('It is not your turn.');
  if (!Array.isArray(cardIds) || cardIds.length === 0) throw new Error('Play at least one card.');
  const hand = game.hands[id];
  if (new Set(cardIds).size !== cardIds.length) throw new Error('Duplicate cards selected.');
  const cards = cardIds.map((cardId) => hand.find((card) => card.id === cardId));
  if (cards.some((card) => !card)) throw new Error('You can only play cards in your hand.');
  game.hands[id] = hand.filter((card) => !cardIds.includes(card.id));
  game.pile.push(...cards);
  game.consecutiveSkipCount = 0;
  game.lastSkipPlayerId = null;
  game.lastCardAdditionTimestamp = Date.now();
  game.skipPlayers.clear();
  game.announcement = null;
  game.lastMove = { playerId: id, cards, count: cards.length, rank: game.declaredRank };
  const active = activePlayers(game);
  const moverIndex = active.findIndex((item) => item.id === id);
  const challenger = active[(moverIndex + 1) % active.length];
  game.challenge = {
    playerId: id,
    challengerId: challenger?.id,
    expiresAt: Date.now() + 12000,
    resolved: false
  };
  game.phase = 'challenging';
  game.history.unshift(`${player(game, id).name} played ${cards.length} card${cards.length === 1 ? '' : 's'}.`);
}

function resolveChallenge(game, challengerId, actionId) {
  useAction(game, actionId);
  if (game.phase !== 'challenging' || !game.challenge || game.challenge.resolved) throw new Error('No challenge is available.');
  assertPlayer(game, challengerId);
  if (challengerId !== game.challenge.challengerId) throw new Error('Only the next player can respond to this play.');
  game.challenge.resolved = true;
  const move = game.lastMove;
  const liar = move.cards.some((card) => card.rank !== game.declaredRank);
  const loserId = liar ? move.playerId : challengerId;
  game.hands[loserId].push(...game.pile);
  const loser = player(game, loserId);
  game.history.unshift(`${player(game, challengerId).name} called bluff. ${liar ? `${loser.name} picked up the pile.` : `Wrong call: ${loser.name} picked up the pile.`}`);
  game.pile = [];
  game.consecutiveSkipCount = 0;
  game.lastSkipPlayerId = null;
  game.skipPlayers.clear();
  game.lastMove = null;
  game.challenge = null;
  game.declaredRank = null;
  game.phase = 'choosing-rank';
  const nextTurnId = liar ? challengerId : move.playerId;
  game.currentTurn = nextTurnId;
  game.reveal = { cards: move.cards, liar, loserId };
  // A truthful last play that survives the challenge wins.
  if (!liar && game.hands[move.playerId].length === 0) { game.phase = 'won'; game.winner = move.playerId; }
  return { liar, loserId, cards: move.cards, nextTurnId };
}

function continueChallenge(game, id, actionId) {
  useAction(game, actionId);
  if (game.phase !== 'challenging' || !game.challenge || game.challenge.resolved) throw new Error('Challenge window is closed.');
  if (id !== game.challenge.challengerId) throw new Error('Only the next player can respond to this play.');
  game.challenge.expiresAt = 0;
  return advanceAfterChallenge(game);
}

function activePlayers(game) {
  return game.players.filter((item) => item.online !== false && game.hands[item.id]);
}

function skipTurn(game, id, actionId) {
  useAction(game, actionId);
  assertPlayer(game, id);
  if (game.phase !== 'playing' || game.currentTurn !== id) throw new Error('You cannot skip right now.');
  if (game.skipPlayers.has(id)) throw new Error('You have already skipped in this cycle.');
  return applySkip(game, id);
}

// Next online player clockwise after `id` (works even when `id` itself is offline).
function nextActiveAfter(game, id) {
  const index = game.players.findIndex((item) => item.id === id);
  for (let k = 1; k < game.players.length; k += 1) {
    const candidate = game.players[(index + k) % game.players.length];
    if (candidate.online !== false) return candidate;
  }
  return null;
}

// Pass the turn of a player who has been offline too long. Returns null if nothing changed.
function skipOfflineTurn(game, id) {
  if (game.currentTurn !== id || !['playing', 'choosing-rank'].includes(game.phase)) return null;
  const next = nextActiveAfter(game, id);
  if (!next) return null;
  game.history.unshift(`${player(game, id).name} is offline — turn skipped.`);
  if (game.phase === 'playing') return applySkip(game, id);
  game.currentTurn = next.id;
  return { cycleComplete: false, discardedCount: 0, nextTurnId: next.id };
}

function applySkip(game, id) {
  game.skipPlayers.add(id);
  game.consecutiveSkipCount = game.skipPlayers.size;
  game.lastSkipPlayerId = id;
  game.announcement = null;

  const active = activePlayers(game);
  if (active.length === 1 && active[0].id === id) {
    game.phase = 'won';
    game.winner = id;
    game.consecutiveSkipCount = 0;
    game.lastSkipPlayerId = null;
    game.skipPlayers.clear();
    return { cycleComplete: false, discardedCount: 0, nextTurnId: id };
  }
  const nextPlayer = nextActiveAfter(game, id);
  const cycleComplete = active.length > 1 && active.every((item) => game.skipPlayers.has(item.id));

  if (cycleComplete) {
    // The player who started the skip cycle (first skipper still at the table) declares the next rank.
    const starterId = [...game.skipPlayers].find((pid) => active.some((item) => item.id === pid)) || nextPlayer.id;
    const starterName = player(game, starterId).name;
    const discardedCount = game.pile.length;
    if (discardedCount > 0) {
      game.discardedCards.push(...game.pile);
      game.pile = [];
    }
    game.announcement = {
      title: 'ROUND CLEARED!',
      message: `Everyone skipped.${discardedCount ? ' The center pile has been discarded.' : ''} ${starterName} declares the next rank.`
    };
    game.history.unshift(`Round cleared. ${starterName} declares the next rank.`);
    game.consecutiveSkipCount = 0;
    game.lastSkipPlayerId = null;
    game.skipPlayers.clear();
    game.declaredRank = null;
    game.lastMove = null;
    game.phase = 'choosing-rank';
    game.currentTurn = starterId;
    return { cycleComplete: true, discardedCount, nextTurnId: starterId };
  }

  game.currentTurn = nextPlayer.id;
  return { cycleComplete: false, discardedCount: 0, nextTurnId: nextPlayer.id };
}

// Remove a player mid-game (left or kicked). Their cards are discarded; the last player standing wins.
function removePlayer(game, id) {
  const index = game.players.findIndex((item) => item.id === id);
  if (index === -1) return;
  const leaving = game.players[index];
  const next = game.players[(index + 1) % game.players.length];
  game.discardedCards.push(...game.hands[id]);
  delete game.hands[id];
  game.players.splice(index, 1);
  game.skipPlayers.delete(id);
  game.history.unshift(`${leaving.name} left the game.`);
  if (game.phase === 'won') return;
  if (game.players.length <= 1) {
    game.phase = 'won';
    game.winner = game.players[0]?.id || null;
    game.challenge = null;
    if (game.winner) game.history.unshift(`${game.players[0].name} is the last player standing and wins!`);
    return;
  }
  if (game.phase === 'challenging' && game.challenge) {
    if (game.challenge.playerId === id) {
      // Their play stays in the pile; the next player continues with the same declared rank.
      game.challenge = null;
      game.lastMove = null;
      game.phase = 'playing';
      game.currentTurn = next.id;
    } else if (game.challenge.challengerId === id) {
      game.challenge.challengerId = next.id;
    }
  } else if (game.currentTurn === id) {
    game.currentTurn = next.id;
  }
}

function advanceAfterChallenge(game) {
  if (game.phase !== 'challenging' || !game.challenge || Date.now() < game.challenge.expiresAt) return false;
  const active = activePlayers(game);
  const moverIndex = active.findIndex((item) => item.id === game.challenge.playerId);
  const next = active[(moverIndex + 1) % active.length];
  const moverId = game.challenge.playerId;
  game.currentTurn = next.id;
  game.challenge = null;
  game.lastMove = null;
  // The player who just emptied their hand wins, not the next player.
  game.phase = game.hands[moverId].length === 0 ? 'won' : 'playing';
  if (game.phase === 'won') game.winner = moverId;
  else game.history.unshift(`${next.name}'s turn.`);
  game.announcement = null;
  return true;
}

function publicState(game, viewerId) {
  return {
    phase: game.phase,
    players: game.players.map((item) => ({
      ...item,
      cards: game.hands[item.id].length,
      isTurn: item.id === game.currentTurn
    })),
    hand: game.hands[viewerId] || [],
    currentTurn: game.currentTurn,
    declaredRank: game.declaredRank,
    pileCount: game.pile.length,
    discardedCount: game.discardedCards.length,
    consecutiveSkipCount: game.consecutiveSkipCount,
    announcement: game.announcement,
    lastMove: game.lastMove && {
      playerId: game.lastMove.playerId,
      playerName: player(game, game.lastMove.playerId).name,
      count: game.lastMove.count,
      rank: game.lastMove.rank
    },
    challenge: game.challenge && {
      playerId: game.challenge.playerId,
      challengerId: game.challenge.challengerId,
      expiresAt: game.challenge.expiresAt,
      remainingMs: Math.max(0, game.challenge.expiresAt - Date.now()),
      canChallenge: viewerId === game.challenge.challengerId
    },
    reveal: game.reveal,
    history: game.history.slice(0, 12),
    winner: game.winner
  };
}

module.exports = { RANKS, createDeck, shuffle, distribute, createGame, selectRank, playCards, resolveChallenge, continueChallenge, skipTurn, skipOfflineTurn, removePlayer, advanceAfterChallenge, publicState, useAction };
