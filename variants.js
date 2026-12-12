// Poker variants as data.
// A variant ("spec") says how many cards people get, what happens on each street,
// and how the winner is decided. The game server reads a spec and deals it.

const { newDeck, bestHand, compare, combos, HAND_NAMES, cardText } = require('./poker');

const RED = c => c[1] === 'h' || c[1] === 'd';

// ---------- built-in variants ----------
const HOLDEM = {
  name: "No Limit Hold'em",
  holeCards: 2, hands: 1, arrange: 'dealt', forced: 'blinds', ante: 0, betting: 'no-limit',
  preflop: ['bet'],
  streets: [{ name: 'Flop', reveal: 3, steps: ['bet'] }, { name: 'Turn', reveal: 1, steps: ['bet'] }, { name: 'River', reveal: 1, steps: ['bet'] }],
  loop: null, after: [], showdown: { use: 'any', count: 0 },
};
const BUILTINS = [
  { id: 'holdem', spec: HOLDEM },
  {
    id: 'plo',
    spec: { ...HOLDEM, name: 'Pot Limit Omaha', holeCards: 4, betting: 'pot-limit', showdown: { use: 'exactly', count: 2 } },
  },
  {
    id: 'pineapple',
    spec: { ...HOLDEM, name: 'Pineapple', holeCards: 3, preflop: ['bet', { discard: 'card', count: 1 }] },
  },
  {
    id: 'bomb',
    spec: { ...HOLDEM, name: "Bomb Pot Hold'em", forced: 'ante', ante: 2, preflop: [] },
  },
  {
    id: 'redriver',
    prompt: "I want to play a poker game called 2-2-2 Red River where all players get 6 cards each and they make 3 hands of regular Texas Hold'em. After that the flop is opened, the players discard one hand and a round of betting starts. The same thing repeats on the turn and river, and by the end everyone has one hand. Now if the river is red, a round of betting takes place and another river is dealt, and the cycle continues till the river is black.",
    spec: {
      name: '2-2-2 Red River',
      holeCards: 6, hands: 3, arrange: 'player', forced: 'blinds', ante: 0, betting: 'no-limit',
      preflop: [],
      streets: [
        { name: 'Flop', reveal: 3, steps: [{ discard: 'hand' }, 'bet'] },
        { name: 'Turn', reveal: 1, steps: [{ discard: 'hand' }, 'bet'] },
        { name: 'River', reveal: 1, steps: ['bet'] },
      ],
      loop: { while: 'red', steps: ['bet'], board: 'add', max: 10 },
      after: ['bet'],
      showdown: { use: 'any', count: 0 },
    },
  },
];

// ---------- checking a spec ----------
// Returns { spec } with defaults filled in, or { errors: [...] } in plain words.
function validate(input, seats = 9) {
  const e = [];
  if (!input || typeof input !== 'object') return { errors: ['No rules were given.'] };
  const int = (v, lo, hi, what) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) { e.push(`${what} must be a whole number from ${lo} to ${hi}.`); return lo; }
    return n;
  };
  const step = (s, where) => {
    // Steps can also be short strings: "bet", "discard-hand", "discard-cards:2".
    if (typeof s === 'string') {
      const t = s.trim().toLowerCase();
      if (t === 'discard-hand') s = { discard: 'hand' };
      else if (t.startsWith('discard-card')) s = { discard: 'card', count: Number(t.split(':')[1] || 1) };
      else s = t;
    }
    if (s === 'bet') return 'bet';
    if (s && s.discard === 'hand') return { discard: 'hand' };
    if (s && s.discard === 'card') return { discard: 'card', count: int(s.count ?? 1, 1, 3, `Cards to discard (${where})`) };
    e.push(`Unknown step in ${where}. Steps can be "bet", discard a hand, or discard cards.`);
    return 'bet';
  };
  const steps = (arr, where) => (Array.isArray(arr) ? arr.slice(0, 6).map(s => step(s, where)) : []);
  const spec = {
    name: String(input.name || 'Custom variant').replace(/\s+/g, ' ').trim().slice(0, 40),
    holeCards: int(input.holeCards ?? 2, 1, 8, 'Hole cards'),
    hands: int(input.hands ?? 1, 1, 4, 'Number of hands'),
    arrange: input.arrange === 'player' ? 'player' : 'dealt',
    forced: input.forced === 'ante' ? 'ante' : 'blinds',
    ante: 0,
    betting: input.betting === 'pot-limit' ? 'pot-limit' : 'no-limit',
    preflop: steps(input.preflop ?? ['bet'], 'pre-flop'),
    streets: [],
    loop: null,
    after: steps(input.after, 'after the loop'),
    showdown: { use: input.showdown?.use === 'exactly' ? 'exactly' : 'any', count: 0 },
  };
  if (spec.forced === 'ante') spec.ante = int(input.ante ?? 1, 1, 10, 'Ante (in big blinds)');
  if (!Array.isArray(input.streets) || !input.streets.length || input.streets.length > 6) e.push('There must be between 1 and 6 streets.');
  else spec.streets = input.streets.map((s, i) => ({
    name: String(s.name || `Street ${i + 1}`).slice(0, 20),
    reveal: int(s.reveal ?? 1, 1, 5, `Cards revealed on ${s.name || 'a street'}`),
    steps: steps(s.steps, s.name || 'a street'),
  }));
  if (input.loop) {
    const L = input.loop;
    spec.loop = {
      while: L.while === 'black' ? 'black' : 'red',
      steps: steps(L.steps ?? ['bet'], 'the repeat'),
      board: L.board === 'replace' ? 'replace' : 'add',
      max: int(L.max ?? 10, 1, 15, 'Most repeats'),
    };
  }
  if (spec.hands > 1 && spec.holeCards % spec.hands) e.push(`${spec.holeCards} cards can't be split evenly into ${spec.hands} hands.`);
  const all = [...spec.preflop, ...spec.streets.flatMap(s => s.steps), ...(spec.loop ? spec.loop.steps : []), ...spec.after];
  if (spec.hands > 1 && all.some(s => s.discard === 'card')) e.push('Discarding single cards only works when each player has one hand.');
  if (spec.hands > 1 && all.filter(s => s.discard === 'hand').length > spec.hands - 1 && !spec.loop)
    e.push(`Players start with ${spec.hands} hands, so there can be at most ${spec.hands - 1} hand discards.`);
  if (spec.showdown.use === 'exactly') spec.showdown.count = int(input.showdown.count ?? 2, 1, 5, 'Cards that must be used from your hand');
  // Card counts.
  const handSize = spec.holeCards / spec.hands;
  const cardDiscards = all.filter(s => s.discard === 'card').reduce((t, s) => t + s.count, 0);
  const finalHand = spec.hands > 1 ? handSize : spec.holeCards - cardDiscards;
  const board = spec.streets.reduce((t, s) => t + s.reveal, 0);
  if (spec.hands === 1 && cardDiscards >= spec.holeCards) e.push('Players would discard all their cards.');
  if (spec.showdown.use === 'exactly' && (finalHand < spec.showdown.count || board < 5 - spec.showdown.count))
    e.push('The showdown rule needs more cards than players will have.');
  if (finalHand + board < 5) e.push('Players need at least 5 cards between their hand and the board to make a poker hand.');
  if (board > 10) e.push('The board can have at most 10 cards before any repeats.');
  if (seats * spec.holeCards + board > 52) e.push(`With ${seats} players and ${spec.holeCards} cards each, the deck runs out. Use fewer seats or fewer cards.`);
  return e.length ? { errors: e } : { spec };
}

// ---------- plain-English rules ----------
function describe(spec) {
  const st = s => s === 'bet' ? 'a betting round' : s.discard === 'hand' ? 'everyone discards one of their hands' : `everyone discards ${s.count} card${s.count > 1 ? 's' : ''}`;
  const list = arr => arr.map(st).join(', then ');
  const out = [];
  const size = spec.holeCards / spec.hands;
  out.push(spec.hands > 1
    ? `Everyone gets ${spec.holeCards} cards, split into ${spec.hands} hands of ${size}. ${spec.arrange === 'player' ? 'Each player chooses how to group them.' : 'They stay grouped in the order dealt.'}`
    : `Everyone gets ${spec.holeCards} card${spec.holeCards > 1 ? 's' : ''}.`);
  out.push(spec.forced === 'ante' ? `Everyone puts in an ante of ${spec.ante} big blind${spec.ante > 1 ? 's' : ''}.` : 'Small and big blinds are posted.');
  out.push(spec.preflop.length ? `Before the flop: ${list(spec.preflop)}.` : 'No betting before the first cards are revealed.');
  for (const s of spec.streets) out.push(`${s.name}: ${s.reveal} card${s.reveal > 1 ? 's' : ''} on the board${s.steps.length ? `, then ${list(s.steps)}` : ''}.`);
  if (spec.loop) {
    out.push(`While the last board card is ${spec.loop.while} (${spec.loop.while === 'red' ? 'hearts or diamonds' : 'spades or clubs'}): ${spec.loop.steps.length ? list(spec.loop.steps) + ', then ' : ''}${spec.loop.board === 'replace' ? 'that card is replaced by a new one' : 'one more card is added to the board'}. This repeats up to ${spec.loop.max} times.`);
  }
  if (spec.after.length) out.push(`After that: ${list(spec.after)}. A betting round is skipped if no new card has come since the last one.`);
  out.push(spec.showdown.use === 'exactly'
    ? `Showdown: best 5-card hand using exactly ${spec.showdown.count} of your cards and ${5 - spec.showdown.count} from the board.`
    : 'Showdown: best 5-card hand from your cards and the board.' + (spec.hands > 1 ? ' If you still hold more than one hand, your best one plays.' : ''));
  out.push(spec.betting === 'pot-limit' ? 'Pot limit: you can raise up to the size of the pot.' : 'No limit: you can bet any amount up to your whole stack.');
  return out;
}

// ---------- the order things happen in a hand ----------
function phases(spec) {
  const toPhase = s => s === 'bet' ? { t: 'bet' } : s.discard === 'hand' ? { t: 'discardHand' } : { t: 'discardCard', n: s.count };
  const P = [{ t: 'deal' }];
  if (spec.arrange === 'player' && spec.hands > 1) P.push({ t: 'arrange' });
  spec.preflop.forEach(s => P.push(toPhase(s)));
  spec.streets.forEach(s => { P.push({ t: 'reveal', n: s.reveal, name: s.name }); s.steps.forEach(x => P.push(toPhase(x))); });
  if (spec.loop) P.push({ t: 'loop' });
  spec.after.forEach(s => P.push(toPhase(s)));
  P.push({ t: 'showdown' });
  return P;
}
// What to add each time the loop condition is true.
function loopPhases(spec, iteration) {
  const toPhase = s => s === 'bet' ? { t: 'bet' } : s.discard === 'hand' ? { t: 'discardHand' } : { t: 'discardCard', n: s.count };
  return [...spec.loop.steps.map(toPhase), { t: 'reveal', n: 1, mode: spec.loop.board, name: `Extra card ${iteration}` }, { t: 'loop' }];
}
const loopContinues = (spec, board) => board.length > 0 && (spec.loop.while === 'red' ? RED(board[board.length - 1]) : !RED(board[board.length - 1]));

// ---------- scoring ----------
// Best score a single hand can make with the board, following the showdown rule.
function scoreHand(hand, board, spec) {
  if (spec.showdown.use === 'exactly') {
    const k = spec.showdown.count;
    let best = null;
    for (const h of combos(hand, k)) for (const b of combos(board, 5 - k)) {
      const s = bestHand([...h, ...b]);
      if (!best || compare(s, best) > 0) best = s;
    }
    return best || [0];
  }
  const cards = [...hand, ...board];
  if (cards.length < 5) return roughScore(cards);
  return bestHand(cards);
}
// Before there are 5 cards: pairs first, then high cards. Used only for automatic choices.
function roughScore(cards) {
  const v = cards.map(c => '23456789TJQKA'.indexOf(c[0])).sort((a, b) => b - a);
  const pairs = v.filter((x, i) => v.indexOf(x) !== i);
  return [pairs.length ? 1 : 0, ...pairs, ...v];
}
const scorePlayer = (hands, board, spec) => hands.map(h => scoreHand(h, board, spec)).reduce((b, s) => (!b || compare(s, b) > 0 ? s : b), null);
const handName = score => HAND_NAMES[score[0]];

// ---------- automatic choices (used when time runs out) ----------
function autoDiscardHand(hands, board, spec) {
  let worst = 0;
  hands.forEach((h, i) => { if (compare(scoreHand(h, board, spec), scoreHand(hands[worst], board, spec)) < 0) worst = i; });
  return worst;
}
function autoDiscardCards(hand, n) {
  const order = hand.map((c, i) => [i, '23456789TJQKA'.indexOf(c[0])]);
  // Keep pairs; drop the lowest unpaired cards.
  const counts = {};
  hand.forEach(c => (counts[c[0]] = (counts[c[0]] || 0) + 1));
  order.sort((a, b) => (counts[hand[a[0]][0]] - counts[hand[b[0]][0]]) || a[1] - b[1]);
  return order.slice(0, n).map(x => x[0]);
}

// ---------- test deal ----------
// Deals a full hand to four practice players with automatic choices and no betting.
function simulate(spec) {
  const deck = newDeck();
  const players = ['You', 'Aarav', 'Meher', 'Kabir'].map(name => ({ name, hands: [] }));
  const size = spec.holeCards / spec.hands;
  const board = [];
  const tl = [];
  const snap = () => players.map(p => ({ name: p.name, hands: p.hands.map(h => [...h]) }));
  const queue = phases(spec);
  let loopCount = 0, sinceBet = true;
  while (queue.length) {
    const ph = queue.shift();
    if (ph.t === 'deal') {
      players.forEach(p => { const c = deck.splice(0, spec.holeCards); p.hands = []; for (let i = 0; i < spec.hands; i++) p.hands.push(c.slice(i * size, (i + 1) * size)); });
      tl.push({ title: 'Deal', text: spec.forced === 'ante' ? `Everyone antes ${spec.ante} big blind${spec.ante > 1 ? 's' : ''}.` : 'Blinds are posted.', players: snap() });
    } else if (ph.t === 'arrange') {
      tl.push({ title: 'Players group their cards', text: 'In this test the cards stay as dealt.' });
    } else if (ph.t === 'bet') {
      if (!sinceBet) continue;
      sinceBet = false;
      tl.push({ title: 'Betting round', text: 'In this test everyone checks.' });
    } else if (ph.t === 'reveal') {
      if (deck.length < ph.n) { tl.push({ title: 'Out of cards', text: 'The deck ran out, so no more cards are dealt.' }); continue; }
      const cards = deck.splice(0, ph.n);
      if (ph.mode === 'replace' && board.length) board[board.length - 1] = cards[0];
      else board.push(...cards);
      sinceBet = true;
      tl.push({ title: ph.name, board: [...board] });
    } else if (ph.t === 'discardHand') {
      const done = [];
      players.forEach(p => { if (p.hands.length > 1) { const i = autoDiscardHand(p.hands, board, spec); done.push(`${p.name} ${p.name === "You" ? "drop" : "drops"} ${p.hands[i].map(cardText).join(' ')}`); p.hands.splice(i, 1); } });
      if (done.length) tl.push({ title: 'Discard a hand', text: done.join('. ') + '.', players: snap() });
    } else if (ph.t === 'discardCard') {
      const done = [];
      players.forEach(p => { const idx = autoDiscardCards(p.hands[0], ph.n); done.push(`${p.name} ${p.name === "You" ? "drop" : "drops"} ${idx.map(i => cardText(p.hands[0][i])).join(' ')}`); p.hands[0] = p.hands[0].filter((_, i) => !idx.includes(i)); });
      tl.push({ title: `Discard ${ph.n} card${ph.n > 1 ? 's' : ''}`, text: done.join('. ') + '.', players: snap() });
    } else if (ph.t === 'loop') {
      if (loopCount < spec.loop.max && loopContinues(spec, board) && deck.length) {
        loopCount++;
        tl.push({ title: `Last card is ${spec.loop.while}`, text: 'The repeat rule kicks in.' });
        queue.unshift(...loopPhases(spec, loopCount));
      } else if (spec.loop) {
        tl.push({ title: loopCount ? `Repeat ends after ${loopCount}` : 'No repeat', text: `The last card is ${RED(board[board.length - 1]) ? 'red' : 'black'}.` });
      }
    } else if (ph.t === 'showdown') {
      const scored = players.map(p => ({ p, s: scorePlayer(p.hands, board, spec) }));
      const top = scored.reduce((b, x) => (compare(x.s, b.s) > 0 ? x : b));
      const winners = scored.filter(x => compare(x.s, top.s) === 0).map(x => x.p.name);
      tl.push({
        title: 'Showdown',
        players: snap(),
        results: scored.map(x => ({ name: x.p.name, hand: handName(x.s) })),
        text: `${winners.join(' and ')} ${winners.length > 1 ? 'split the pot' : winners[0] === 'You' ? 'win' : 'wins'} with ${handName(top.s)}.`,
      });
    }
  }
  return tl;
}

module.exports = { BUILTINS, validate, describe, phases, loopPhases, loopContinues, scorePlayer, handName, autoDiscardHand, autoDiscardCards, simulate, RED };
