// Card helpers and hand ranking for Texas Hold'em.
const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';
const HAND_NAMES = ['high card', 'pair', 'two pair', 'three of a kind', 'straight', 'flush', 'full house', 'four of a kind', 'straight flush'];

// Fresh 52-card deck, shuffled with a cryptographically secure random source.
function newDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [d[i], d[j]] = [d[j], d[i]];
  }
  return d;
}

// Score exactly five cards. Higher array (compared left to right) wins.
function score5(cards) {
  const v = cards.map(c => RANKS.indexOf(c[0])).sort((a, b) => b - a);
  const flush = cards.every(c => c[1] === cards[0][1]);
  let straight = -1;
  if (new Set(v).size === 5) {
    if (v[0] - v[4] === 4) straight = v[0];
    else if (v[0] === 12 && v[1] === 3) straight = 3; // A-2-3-4-5
  }
  const count = {};
  v.forEach(x => (count[x] = (count[x] || 0) + 1));
  const groups = Object.entries(count).map(([k, n]) => [n, +k]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const ks = groups.map(g => g[1]);
  if (straight >= 0 && flush) return [8, straight];
  if (groups[0][0] === 4) return [7, ...ks];
  if (groups[0][0] === 3 && groups[1][0] === 2) return [6, ...ks];
  if (flush) return [5, ...v];
  if (straight >= 0) return [4, straight];
  if (groups[0][0] === 3) return [3, ...ks];
  if (groups[0][0] === 2 && groups[1][0] === 2) return [2, ...ks];
  if (groups[0][0] === 2) return [1, ...ks];
  return [0, ...v];
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d;
  }
  return 0;
}

function combos(arr, k) {
  if (k === 0) return [[]];
  return arr.flatMap((x, i) => combos(arr.slice(i + 1), k - 1).map(c => [x, ...c]));
}

// Best five-card score from any number of cards (5 or more).
function bestHand(cards) {
  let best = null;
  for (const c of combos(cards, 5)) {
    const s = score5(c);
    if (!best || compare(s, best) > 0) best = s;
  }
  return best;
}

const cardText = c => (c[0] === 'T' ? '10' : c[0]) + { s: '♠', h: '♥', d: '♦', c: '♣' }[c[1]];

module.exports = { newDeck, bestHand, compare, combos, HAND_NAMES, cardText };
