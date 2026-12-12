// BackRooms game server.
// The server owns the deck, deals, checks every move and decides who wins.
// Each player's browser only ever receives its own cards.

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { newDeck, compare, cardText } = require('./poker');
const V = require('./variants');
const chirag = require('./chirag');

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));
// Also works if index.html was uploaded next to server.js instead of inside the public folder.
const fs = require('fs');
app.get('/', (_req, res, next) => {
  for (const f of [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html')]) if (fs.existsSync(f)) return res.sendFile(f);
  res.status(500).send('The website file index.html is missing. Upload it to GitHub (inside a folder called public, or next to server.js).');
});
app.get('/health', (_req, res) => res.send('ok'));

// ---------- variant API ----------
app.get('/api/builtins', (_req, res) => {
  res.json(V.BUILTINS.map(b => ({ id: b.id, prompt: b.prompt || '', spec: b.spec, rules: V.describe(b.spec) })));
});
app.post('/api/check', (req, res) => {
  const r = V.validate(req.body?.spec, Number(req.body?.seats) || 2);
  res.json(r.errors ? { errors: r.errors } : { spec: r.spec, rules: V.describe(r.spec) });
});
app.post('/api/testdeal', (req, res) => {
  const r = V.validate(req.body?.spec, 4);
  if (r.errors) return res.status(400).json({ errors: r.errors });
  res.json({ timeline: V.simulate(r.spec) });
});
const usage = new Map(); // ip -> timestamps, to stop one person running up the API bill
app.post('/api/chirag', async (req, res) => {
  if (!chirag.enabled()) return res.status(503).json({ error: "Chirag Sir isn't connected yet. The site owner needs to add a GEMINI_API_KEY (free) or ANTHROPIC_API_KEY on the hosting service. You can still play the built-in variants." });
  const ip = req.headers['x-forwarded-for']?.split(',')[0] || req.socket.remoteAddress;
  const now = Date.now();
  const recent = (usage.get(ip) || []).filter(t => now - t < 60 * 60 * 1000);
  if (recent.length >= 40) return res.status(429).json({ error: 'Chirag Sir needs a break. Try again in a little while.' });
  recent.push(now);
  usage.set(ip, recent);
  try {
    res.json(await chirag.talk(Array.isArray(req.body?.history) ? req.body.history : []));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: String(err.message || err) });
  }
});

const server = http.createServer(app);
const io = new Server(server);

const rooms = new Map(); // code -> room
const BAD_WORDS = /\b(idiot|stupid|loser|moron|dumb|trash|noob|shut up|bakwas|chutiya|madarchod|behenchod|bc|mc|bsdk|gandu|fuck|bitch|asshole)\b/i;
const MUTE_MS = 2 * 60 * 1000;
const AT_DEALER = /\b(chirag|dealer)\b/i;
const MAX_STACK = 100000000;
const TIMERS = [10, 15, 20, 30, 45, 60, 90];
// Changing someone's chips also changes what they "bought in" for, so the ledger stays fair.
function setStack(p, v) { p.buyIn += v - p.stack; p.stack = v; if (p.stack > 0 && p.last === 'Out of chips') p.last = ''; }

// ---------- helpers ----------
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const num = (v, min, max, def) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
function newCode() {
  let c;
  do c = String(1000 + Math.floor(Math.random() * 9000)); while (rooms.has(c));
  return c;
}
const seated = R => R.seats.filter(Boolean);
const inHand = p => p && p.inHand && !p.folded;
function nextSeat(R, from, test) {
  const n = R.seats.length;
  for (let k = 1; k <= n; k++) {
    const i = (((from + k) % n) + n) % n;
    if (R.seats[i] && test(R.seats[i])) return i;
  }
  return -1;
}
function say(R, text) {
  R.chat.push({ who: 'Chirag Sir', text, kind: 'dealer', t: Date.now() });
  if (R.chat.length > 100) R.chat.shift();
}
function log(R, text) {
  R.log.push(text);
  if (R.log.length > 250) R.log.shift();
}
const pick = a => a[Math.floor(Math.random() * a.length)];
const later = (R, ms, fn) => { clearTimeout(R.timer); R.timer = setTimeout(fn, ms); };
const handsText = p => p.hands.map(h => h.map(cardText).join(' ')).join(' / ');

// ---------- what each person is allowed to see ----------
function viewFor(R, pid) {
  const m = R.members.get(pid);
  const H = R.hand;
  const isOwner = pid === R.ownerPid;
  const D = H && H.decision;
  const turnP = H && H.turn >= 0 ? R.seats[H.turn] : null;
  return {
    code: R.code,
    name: R.name,
    owner: R.ownerName,
    isOwner,
    variant: { name: R.spec.name, rules: V.describe(R.spec), betting: R.spec.betting, holeCards: R.spec.holeCards, hands: R.spec.hands },
    settings: { sb: R.sb, bb: R.bb, stack: R.stack, bounty: R.bounty, turnSecs: R.turnMs / 1000, strict: R.strict, seats: R.seats.length },
    passcodes: isOwner ? { player: R.pass, spectator: R.spec_pass } : null,
    pending: { blinds: R.pendingBlinds, variant: R.nextSpec ? R.nextSpec.name : null },
    people: [...R.members.values()].map(x => ({ id: x.id, name: x.name, role: x.role, online: x.sockets.size > 0, host: x.pid === R.ownerPid, me: x.pid === pid, seat: R.seats.findIndex(p => p && p.pid === x.pid) })),
    me: m ? { role: m.role, name: m.name, seat: R.seats.findIndex(p => p && p.pid === pid), mutedUntil: m.mutedUntil } : null,
    running: R.running,
    watching: [...R.members.values()].filter(x => x.sockets.size && R.seats.every(p => !p || p.pid !== x.pid)).length,
    seats: R.seats.map(p => p && {
      id: R.members.get(p.pid)?.id,
      pendingStack: isOwner ? p.pendingStack ?? null : null,
      name: p.name,
      stack: p.stack,
      bet: p.bet,
      folded: p.folded,
      inHand: p.inHand,
      last: p.last,
      away: p.away,
      online: p.online,
      buyIn: p.buyIn,
      isMe: p.pid === pid,
      hands: p.inHand ? (p.pid === pid || p.show ? p.hands : p.hands.map(h => h.map(() => null))) : [],
      hand: p.show && p.handName ? p.handName : '',
      deciding: !!(D && D.pending.has(p.pid)),
    }),
    hand: H && {
      num: H.num,
      board: H.board,
      pot: H.pot + seated(R).reduce((s, p) => s + p.bet, 0),
      curBet: H.curBet,
      minRaise: H.minRaise,
      maxTo: turnP ? maxRaiseTo(R, turnP) : 0,
      turn: H.over ? -1 : H.turn,
      dealer: H.dealer,
      deadlineIn: H.over || H.turn < 0 ? 0 : Math.max(0, H.deadline - Date.now()),
      message: H.message,
      over: H.over,
      decision: D ? { type: D.type, n: D.n, deadlineIn: Math.max(0, D.deadline - Date.now()), mine: D.pending.has(pid) } : null,
    },
    chat: R.chat.slice(-60),
    log: R.log.slice(-100),
  };
}
function broadcast(R) {
  for (const m of R.members.values()) {
    if (!m.sockets.size) continue;
    const v = viewFor(R, m.pid);
    for (const sid of m.sockets) io.to(sid).emit('state', v);
  }
  lobbyChanged();
}
let lobbyTimer = null;
function lobbyList() {
  return [...rooms.values()].map(R => ({
    code: R.code, name: R.name, owner: R.ownerName, sb: R.sb, bb: R.bb, bounty: R.bounty, variant: R.spec.name,
    seated: seated(R).length, seats: R.seats.length,
    watching: [...R.members.values()].filter(x => x.sockets.size && R.seats.every(p => !p || p.pid !== x.pid)).length,
    running: R.running,
  }));
}
function lobbyChanged() {
  if (lobbyTimer) return;
  lobbyTimer = setTimeout(() => { lobbyTimer = null; io.to('lobby').emit('rooms', lobbyList()); }, 300);
}

// ---------- running a hand ----------
// A hand is a list of phases built from the room's variant: deal, reveal cards,
// betting rounds, discards, repeats and the showdown. runNext() works through them.
function canStart(R) {
  return seated(R).filter(p => !p.away && p.stack > 0 && p.online).length >= 2;
}
function startHand(R) {
  clearTimeout(R.timer);
  if (!R.running) return;
  if (R.nextSpec) { R.spec = R.nextSpec; R.nextSpec = null; say(R, `New game from this hand: ${R.spec.name}.`); }
  if (R.pendingBlinds) { R.sb = R.pendingBlinds.sb; R.bb = R.pendingBlinds.bb; R.pendingBlinds = null; say(R, `Blinds are now ${R.sb}/${R.bb}.`); }
  for (const p of seated(R)) if (p.pendingStack != null) { setStack(p, p.pendingStack); p.pendingStack = null; say(R, `${p.name} now has ${p.stack} chips.`); }
  for (const p of seated(R)) {
    Object.assign(p, { hands: [], bet: 0, total: 0, folded: false, acted: false, last: '', show: false, handName: '', inHand: false });
    if (!p.online) p.away = true;
  }
  const players = seated(R).filter(p => !p.away && p.stack > 0);
  if (players.length < 2) {
    R.hand = null;
    R.waiting = true;
    broadcast(R);
    return;
  }
  R.waiting = false;
  const spec = R.spec;
  const H = (R.hand = {
    num: (R.handCount = (R.handCount || 0) + 1), spec, deck: newDeck(), board: [], pot: 0,
    curBet: 0, minRaise: R.bb, turn: -1, from: -1, over: false, message: '',
    phases: V.phases(spec), loops: 0, dead: 0, newCards: true, blindsLive: false, decision: null,
  });
  H.phases.shift(); // the deal happens right here
  const size = spec.holeCards / spec.hands;
  players.forEach(p => {
    p.inHand = true;
    const cards = H.deck.splice(0, spec.holeCards);
    for (let i = 0; i < spec.hands; i++) p.hands.push(cards.slice(i * size, (i + 1) * size));
  });
  H.dealer = nextSeat(R, R.lastDealer ?? -1, p => p.inHand);
  R.lastDealer = H.dealer;
  if (spec.forced === 'ante') {
    const ante = spec.ante * R.bb;
    players.forEach(p => { const a = Math.min(ante, p.stack); p.stack -= a; p.total += a; H.pot += a; });
    log(R, `Hand ${H.num} (${spec.name}). Dealer: ${R.seats[H.dealer].name}. Everyone antes ${ante}.`);
  } else {
    let sb, bb;
    if (players.length === 2) { sb = H.dealer; bb = nextSeat(R, sb, p => p.inHand); }
    else { sb = nextSeat(R, H.dealer, p => p.inHand); bb = nextSeat(R, sb, p => p.inHand); }
    post(R.seats[sb], R.sb, 'SB');
    post(R.seats[bb], R.bb, 'BB');
    H.curBet = R.bb;
    H.bbSeat = bb;
    H.blindsLive = true;
    log(R, `Hand ${H.num} (${spec.name}). Dealer: ${R.seats[H.dealer].name}`);
  }
  say(R, pick([`Hand ${H.num}. ${spec.name}.`, `Hand ${H.num}. Cards are out.`, `Hand ${H.num}. Good luck.`]));
  broadcast(R);
  later(R, 600, () => runNext(R));
}
function post(p, amount, label) {
  const a = Math.min(amount, p.stack);
  p.stack -= a; p.bet += a; p.total += a; p.last = label;
}
function collect(R) {
  const H = R.hand;
  for (const p of seated(R)) {
    H.pot += p.bet; p.bet = 0; p.acted = false;
    if (p.last !== 'Fold' && p.last !== 'All in') p.last = '';
  }
  H.curBet = 0; H.minRaise = R.bb; H.blindsLive = false;
}
function runNext(R) {
  const H = R.hand;
  if (!H || H.over) return;
  const live = seated(R).filter(inHand);
  if (live.length === 1) return winUncontested(R, live[0]);
  const ph = H.phases.shift();
  if (!ph) return showdown(R);
  switch (ph.t) {
    case 'arrange': return startDecision(R, 'arrange', 0);
    case 'bet': {
      if (!H.newCards && !H.blindsLive) return runNext(R); // nothing new since the last round
      return startBetting(R);
    }
    case 'reveal': {
      if (H.blindsLive) {
        // No betting round happened on the blinds, so they become dead money that anyone can win.
        for (const p of seated(R)) { H.dead += p.bet; p.total -= p.bet; }
      }
      collect(R);
      if (H.deck.length < ph.n) { say(R, 'The deck is out of cards.'); return runNext(R); }
      const cards = H.deck.splice(0, ph.n);
      if (ph.mode === 'replace' && H.board.length) H.board[H.board.length - 1] = cards[0];
      else H.board.push(...cards);
      H.newCards = true;
      log(R, `${ph.name}: ${H.board.map(cardText).join(' ')}`);
      broadcast(R);
      return later(R, 900, () => runNext(R));
    }
    case 'discardHand': return startDecision(R, 'discardHand', 1);
    case 'discardCard': return startDecision(R, 'discardCard', ph.n);
    case 'loop': {
      const spec = H.spec;
      if (H.loops < spec.loop.max && V.loopContinues(spec, H.board) && H.deck.length) {
        H.loops++;
        say(R, `${spec.loop.while === 'red' ? 'Red' : 'Black'} card. We go again.`);
        H.phases.unshift(...V.loopPhases(spec, H.loops));
      }
      return runNext(R);
    }
    case 'showdown': collect(R); return showdown(R);
    default: return runNext(R);
  }
}

// --- betting ---
function startBetting(R) {
  const H = R.hand;
  if (H.blindsLive) { H.turn = -1; H.from = H.bbSeat; }
  else { collect(R); H.turn = -1; H.from = H.dealer; }
  for (const p of seated(R)) p.acted = false;
  H.betting = true;
  advance(R);
}
function maxRaiseTo(R, p) {
  const H = R.hand;
  const all = p.stack + p.bet;
  if (H.spec.betting !== 'pot-limit') return all;
  const toCall = H.curBet - p.bet;
  const potNow = H.pot + seated(R).reduce((s, q) => s + q.bet, 0);
  return Math.min(all, H.curBet + potNow + toCall);
}
function advance(R) {
  const H = R.hand;
  clearTimeout(R.timer);
  const live = seated(R).filter(inHand);
  if (live.length === 1) return winUncontested(R, live[0]);
  const canAct = live.filter(p => p.stack > 0);
  const from = H.turn >= 0 ? H.turn : H.from;
  const i = nextSeat(R, from, p => inHand(p) && p.stack > 0 && (!p.acted || p.bet < H.curBet));
  if (i >= 0 && !(canAct.length === 1 && R.seats[i].bet >= H.curBet)) {
    H.turn = i;
    H.deadline = Date.now() + R.turnMs;
    R.timer = setTimeout(() => timeout(R, i), R.turnMs);
    broadcast(R);
    return;
  }
  H.turn = -1;
  H.betting = false;
  H.newCards = false;
  collect(R);
  broadcast(R);
  const allIn = live.filter(p => p.stack > 0).length < 2;
  later(R, allIn ? 1200 : 600, () => runNext(R));
}
function timeout(R, i) {
  const H = R.hand, p = R.seats[i];
  if (!H || H.over || H.turn !== i || !p) return;
  act(R, p, p.bet >= H.curBet ? 'check' : 'fold');
  p.missed = (p.missed || 0) + 1;
  if (p.missed >= 2) { p.away = true; say(R, `${p.name} timed out twice and is marked away.`); }
  advance(R);
}
function act(R, p, type, amount) {
  const H = R.hand;
  const toCall = H.curBet - p.bet;
  if (type === 'fold') { p.folded = true; p.last = 'Fold'; }
  else if (type === 'check') { if (toCall > 0) return false; p.last = 'Check'; }
  else if (type === 'call') {
    if (toCall <= 0) return false;
    const a = Math.min(toCall, p.stack);
    p.stack -= a; p.bet += a; p.total += a;
    p.last = p.stack === 0 ? 'All in' : 'Call';
  } else if (type === 'raise') {
    const max = maxRaiseTo(R, p);
    if (max <= H.curBet) return false;
    const min = Math.min(H.curBet + H.minRaise, max);
    const to = Math.max(min, Math.min(max, Math.round(Number(amount)) || min));
    const prev = H.curBet;
    const add = to - p.bet;
    p.stack -= add; p.bet = to; p.total += add;
    if (to - prev >= H.minRaise) H.minRaise = to - prev;
    H.curBet = Math.max(H.curBet, to);
    seated(R).forEach(q => { if (q !== p) q.acted = false; });
    p.last = p.stack === 0 ? 'All in' : prev ? 'Raise' : 'Bet';
  } else return false;
  p.acted = true;
  log(R, `${p.name}: ${p.last}${['Call', 'Raise', 'Bet', 'All in'].includes(p.last) ? ' ' + p.bet : ''}`);
  return true;
}

// --- choices everyone makes at the same time (group cards, discard) ---
function startDecision(R, type, n) {
  const H = R.hand;
  const who = seated(R).filter(p => inHand(p) && (type !== 'discardHand' || p.hands.length > 1) && (type !== 'discardCard' || p.hands[0].length > n));
  if (!who.length) return runNext(R);
  H.decision = { type, n, pending: new Set(), deadline: Date.now() + R.turnMs };
  for (const p of who) {
    if (p.away || !p.online) applyDefault(R, p, type, n);
    else { H.decision.pending.add(p.pid); p.last = 'Choosing'; }
  }
  if (!H.decision.pending.size) return finishDecision(R);
  say(R, type === 'arrange' ? 'Group your cards into hands.' : type === 'discardHand' ? 'Everyone discards one hand.' : `Everyone discards ${n} card${n > 1 ? 's' : ''}.`);
  broadcast(R);
  later(R, R.turnMs, () => finishDecision(R));
}
function applyDefault(R, p, type, n) {
  const H = R.hand;
  if (type === 'discardHand') p.hands.splice(V.autoDiscardHand(p.hands, H.board, H.spec), 1);
  else if (type === 'discardCard') { const idx = V.autoDiscardCards(p.hands[0], n); p.hands[0] = p.hands[0].filter((_, i) => !idx.includes(i)); }
}
function decide(R, p, o) {
  const H = R.hand, D = H && H.decision;
  if (!D || !D.pending.has(p.pid) || o.type !== D.type) return 'That choice is not open right now.';
  if (D.type === 'arrange') {
    const flat = p.hands.flat();
    const order = Array.isArray(o.order) ? o.order.map(Number) : [];
    if (order.length !== flat.length || new Set(order).size !== flat.length || order.some(i => !(i >= 0 && i < flat.length))) return 'Pick every card once.';
    const size = H.spec.holeCards / H.spec.hands;
    const arranged = order.map(i => flat[i]);
    p.hands = [];
    for (let i = 0; i < H.spec.hands; i++) p.hands.push(arranged.slice(i * size, (i + 1) * size));
  } else if (D.type === 'discardHand') {
    const i = Number(o.index);
    if (!(i >= 0 && i < p.hands.length)) return 'Pick a hand to discard.';
    p.hands.splice(i, 1);
  } else if (D.type === 'discardCard') {
    const idx = Array.isArray(o.cards) ? [...new Set(o.cards.map(Number))] : [];
    if (idx.length !== D.n || idx.some(i => !(i >= 0 && i < p.hands[0].length))) return `Pick ${D.n} card${D.n > 1 ? 's' : ''} to discard.`;
    p.hands[0] = p.hands[0].filter((_, i) => !idx.includes(i));
  }
  D.pending.delete(p.pid);
  p.last = 'Done';
  if (!D.pending.size) finishDecision(R);
  else broadcast(R);
  return null;
}
function finishDecision(R) {
  const H = R.hand, D = H && H.decision;
  if (!D) return;
  for (const pid of D.pending) {
    const p = seated(R).find(x => x.pid === pid);
    if (p && inHand(p)) { applyDefault(R, p, D.type, D.n); p.last = 'Too slow'; }
  }
  H.decision = null;
  for (const p of seated(R)) if (p.last === 'Done' || p.last === 'Choosing') p.last = '';
  if (D.type !== 'arrange') log(R, D.type === 'discardHand' ? 'Everyone discarded a hand.' : `Everyone discarded ${D.n} card${D.n > 1 ? 's' : ''}.`);
  broadcast(R);
  later(R, 600, () => runNext(R));
}

// --- end of hand ---
function payBounty(R, w) {
  if (!R.bounty || w.hands.length !== 1 || w.hands[0].length !== 2 || w.hands[0].map(c => c[0]).sort().join('') !== '27') return;
  w.show = true;
  let total = 0;
  for (const p of seated(R)) {
    if (p === w || !p.inHand) continue;
    const a = Math.min(R.bounty, p.stack);
    p.stack -= a; total += a;
  }
  w.stack += total;
  say(R, `7-2 wins. Everyone pays ${w.name} ${R.bounty}.`);
  log(R, `${w.name} collects the 7-2 bounty: ${total}`);
}
function winUncontested(R, w) {
  const H = R.hand;
  clearTimeout(R.timer);
  H.decision = null;
  collect(R);
  w.stack += H.pot;
  H.message = `${w.name} wins ${H.pot}`;
  log(R, H.message);
  say(R, pick([`${w.name} takes it. Everyone else folded.`, `${w.name} wins ${H.pot}.`]));
  payBounty(R, w);
  finishHand(R, 3000);
}
function showdown(R) {
  const H = R.hand;
  const all = seated(R).filter(p => p.inHand);
  const live = all.filter(p => !p.folded);
  live.forEach(p => { p.show = true; p.score = V.scorePlayer(p.hands, H.board, H.spec); p.handName = V.handName(p.score); });
  // Main pot and side pots, by how much each player put in.
  const levels = [...new Set(live.map(p => p.total))].sort((a, b) => a - b);
  let prev = 0, paid = 0, dead = H.dead;
  const winners = new Map();
  for (const lv of levels) {
    let amount = dead;
    dead = 0;
    for (const p of all) amount += Math.max(0, Math.min(p.total, lv) - prev);
    const eligible = live.filter(p => p.total >= lv);
    prev = lv;
    if (!amount) continue;
    const top = eligible.reduce((b, p) => (compare(p.score, b.score) > 0 ? p : b));
    const ws = eligible.filter(p => compare(p.score, top.score) === 0);
    const share = Math.floor(amount / ws.length);
    ws.forEach((p, k) => {
      const a = share + (k === 0 ? amount - share * ws.length : 0);
      p.stack += a; paid += a;
      winners.set(p, (winners.get(p) || 0) + a);
    });
  }
  const leftover = all.reduce((s, p) => s + p.total, 0) + H.dead - paid;
  if (leftover > 0) {
    const top = live.reduce((b, p) => (compare(p.score, b.score) > 0 ? p : b));
    top.stack += leftover;
    winners.set(top, (winners.get(top) || 0) + leftover);
  }
  for (const p of live) log(R, `${p.name} shows ${handsText(p)}: ${p.handName}`);
  const text = [...winners].map(([p, a]) => `${p.name} wins ${a} with ${p.handName}`).join('. ');
  H.message = text;
  log(R, text);
  say(R, text + '.');
  for (const p of winners.keys()) payBounty(R, p);
  finishHand(R, 6000);
}
function finishHand(R, delay) {
  const H = R.hand;
  H.over = true; H.turn = -1; H.pot = 0; H.decision = null;
  for (const p of seated(R)) {
    if (p.leaving) { R.seats[R.seats.indexOf(p)] = null; continue; }
    if (p.stack === 0) p.last = 'Out of chips';
  }
  broadcast(R);
  later(R, delay, () => startHand(R));
}
function maybeResume(R) {
  if (R.running && (!R.hand || R.hand.over) && R.waiting && canStart(R)) startHand(R);
}

// ---------- connections ----------
io.on('connection', socket => {
  const pid = clean(socket.handshake.auth?.pid, 64);
  if (!pid) return socket.disconnect();
  let R = null;
  socket.join('lobby');
  socket.emit('rooms', lobbyList());

  const fail = msg => socket.emit('problem', msg);
  const member = () => R && R.members.get(pid);
  const mySeat = () => (R ? R.seats.findIndex(p => p && p.pid === pid) : -1);
  const newSeat = (name, stack) => ({ pid, name, stack, buyIn: stack, hands: [], bet: 0, total: 0, online: true, away: false, inHand: false });

  function enter(room, role, name) {
    R = room;
    let m = R.members.get(pid);
    if (!m) { m = { pid, id: Math.random().toString(36).slice(2, 9), name, role, sockets: new Set(), strikes: 0, mutedUntil: 0 }; R.members.set(pid, m); }
    m.name = name;
    if (role === 'player' || m.role !== 'player') m.role = role;
    m.sockets.add(socket.id);
    const s = mySeat();
    if (s >= 0) Object.assign(R.seats[s], { online: true, name, away: false, missed: 0 });
    socket.leave('lobby');
    socket.emit('joined', { code: R.code, role: m.role });
    broadcast(R);
    maybeResume(R);
  }

  socket.on('create', (o = {}) => {
    const name = clean(o.playerName, 16);
    if (!name) return fail('Enter your name first.');
    const seats = [2, 4, 6, 7, 8, 9].includes(+o.seats) ? +o.seats : 9;
    const check = V.validate(o.spec || V.BUILTINS[0].spec, seats);
    if (check.errors) return fail(check.errors.join(' '));
    const sb = num(o.sb, 1, 100000, 10), bb = num(o.bb, sb + 1, 200000, sb * 2);
    const pass = clean(o.pass, 12);
    if (pass.length < 4) return fail('The player passcode needs at least 4 characters.');
    const room = {
      code: newCode(),
      name: clean(o.name, 40) || `${name}'s room`,
      ownerPid: pid, ownerName: name,
      pass, spec_pass: clean(o.spec_pass, 12) || pass,
      spec: check.spec, nextSpec: null,
      sb, bb, stack: num(o.stack, bb * 10, 10000000, bb * 50),
      bounty: num(o.bounty, 0, 1000000, 0),
      turnMs: TIMERS.includes(+o.turnSecs) ? +o.turnSecs * 1000 : 30000,
      strict: ['Relaxed', 'Normal', 'Strict'].includes(o.strict) ? o.strict : 'Normal',
      seats: Array(seats).fill(null),
      members: new Map(), banned: new Set(), chat: [], log: [], hand: null, running: false, waiting: true, lastSeen: Date.now(),
      pendingBlinds: null,
    };
    rooms.set(room.code, room);
    say(room, `Welcome to ${room.name}. We're playing ${room.spec.name}. Share the room code ${room.code} and the passcode with your friends.`);
    room.seats[0] = newSeat(name, room.stack);
    enter(room, 'player', name);
  });

  socket.on('join', (o = {}) => {
    const room = rooms.get(clean(o.code, 8).replace(/\D/g, ''));
    const name = clean(o.playerName, 16);
    if (!room) return fail('No room with that code. Check the code and try again.');
    if (!name) return fail('Enter your name first.');
    if (room.banned.has(pid)) return fail('The host removed you from this room.');
    const pass = clean(o.pass, 12);
    const back = room.members.get(pid);
    let role;
    if (pid === room.ownerPid || pass === room.pass || (back && back.role === 'player')) role = 'player';
    else if (pass === room.spec_pass || back) role = 'spectator';
    else return fail('Wrong passcode. Ask the person who made the room.');
    enter(room, role, name);
  });

  socket.on('sit', (o = {}) => {
    const m = member();
    if (!m) return;
    if (m.role !== 'player') {
      if (clean(o.pass, 12) !== R.pass) return fail('That is not the player passcode.');
      m.role = 'player';
    }
    if (mySeat() >= 0) return fail('You already have a seat.');
    const s = num(o.seat, 0, R.seats.length - 1, -1);
    if (s < 0 || R.seats[s]) return fail('That seat is taken.');
    const buy = num(o.stack, R.bb, MAX_STACK, R.stack);
    R.seats[s] = newSeat(m.name, buy);
    say(R, `${m.name} sits down with ${buy}.`);
    broadcast(R);
    maybeResume(R);
  });

  function foldOut(s) {
    const p = R.seats[s], H = R.hand;
    if (H.decision) H.decision.pending.delete(p.pid);
    const myTurn = H.turn === s;
    act(R, p, 'fold');
    if (seated(R).filter(inHand).length === 1) return winUncontested(R, seated(R).find(inHand));
    if (myTurn) advance(R);
    else if (H.decision && !H.decision.pending.size) finishDecision(R);
  }
  function standSeat(s, text) {
    const p = R.seats[s];
    if (!p) return;
    if (R.hand && !R.hand.over && p.inHand) {
      p.leaving = true;
      if (!p.folded) foldOut(s);
    } else R.seats[s] = null;
    say(R, text || `${p.name} leaves the table.`);
    broadcast(R);
  }
  function standUp() {
    const s = mySeat();
    if (s >= 0) standSeat(s);
  }
  socket.on('stand', () => standUp());

  socket.on('away', on => {
    const s = mySeat();
    if (s < 0) return;
    const p = R.seats[s];
    p.away = !!on;
    p.missed = 0;
    if (p.away && R.hand && !R.hand.over && inHand(p) && (R.hand.turn === s || R.hand.decision?.pending.has(pid))) foldOut(s);
    broadcast(R);
    if (!p.away) maybeResume(R);
  });

  socket.on('rebuy', amount => {
    const s = mySeat();
    if (s < 0) return;
    const p = R.seats[s];
    if (p.stack >= R.bb) return fail('You can only rebuy when you are out of chips.');
    if (p.inHand && R.hand && !R.hand.over) return fail('Wait for this hand to finish.');
    const add = num(amount, R.bb, MAX_STACK, R.stack);
    p.stack += add; p.buyIn += add; p.last = '';
    say(R, `${p.name} buys back in for ${add}.`);
    broadcast(R);
    maybeResume(R);
  });

  // ----- host controls -----
  socket.on('host', (o = {}) => {
    if (!R) return;
    if (pid !== R.ownerPid) return fail('Only the host can do that.');
    const t = o.id ? [...R.members.values()].find(x => x.id === o.id) : null;
    const ts = t ? R.seats.findIndex(p => p && p.pid === t.pid) : -1;
    const tp = ts >= 0 ? R.seats[ts] : null;
    const midHand = p => R.hand && !R.hand.over && p.inHand;
    switch (o.action) {
      case 'stack': {
        if (!tp) return fail('That player is not sitting at the table.');
        const v = num(o.value, 0, MAX_STACK, -1);
        if (v < 0) return fail('Enter a chip amount.');
        if (midHand(tp)) { tp.pendingStack = v; say(R, `${tp.name}'s chips will be set to ${v} after this hand.`); }
        else { setStack(tp, v); say(R, `The host set ${tp.name}'s chips to ${v}.`); }
        break;
      }
      case 'away': {
        if (!tp) return fail('That player is not sitting at the table.');
        tp.away = !!o.value; tp.missed = 0;
        if (tp.away && midHand(tp) && !tp.folded && (R.hand.turn === ts || R.hand.decision?.pending.has(tp.pid))) foldOut(ts);
        say(R, tp.away ? `The host marked ${tp.name} as away.` : `${tp.name} is back in.`);
        if (!tp.away) maybeResume(R);
        break;
      }
      case 'stand': {
        if (!tp) return fail('That player is not sitting at the table.');
        standSeat(ts, `The host moved ${tp.name} off the table.`);
        break;
      }
      case 'kick': {
        if (!t) return fail('That person has left.');
        if (t.pid === pid) return fail('You can\'t remove yourself. Make someone else the host first.');
        if (ts >= 0) standSeat(ts, `The host removed ${t.name} from the room.`);
        else say(R, `The host removed ${t.name} from the room.`);
        R.banned.add(t.pid);
        R.members.delete(t.pid);
        for (const sid of t.sockets) io.to(sid).emit('kicked', 'The host removed you from this room.');
        break;
      }
      case 'owner': {
        if (!t) return fail('That person has left.');
        if (t.pid === pid) return;
        R.ownerPid = t.pid; R.ownerName = t.name; t.role = 'player';
        say(R, `${t.name} is now the host.`);
        break;
      }
      case 'blinds': {
        const sb = num(o.sb, 1, 100000, R.sb), bb = num(o.bb, 1, 200000, R.bb);
        if (bb <= sb) return fail('The big blind has to be bigger than the small blind.');
        if (R.hand && !R.hand.over) { R.pendingBlinds = { sb, bb }; say(R, `Blinds go to ${sb}/${bb} from the next hand.`); }
        else { R.sb = sb; R.bb = bb; say(R, `Blinds are now ${sb}/${bb}.`); }
        break;
      }
      case 'buyin': R.stack = num(o.value, R.bb, MAX_STACK, R.stack); say(R, `The default buy-in is now ${R.stack}.`); break;
      case 'timer': if (TIMERS.includes(+o.value)) { R.turnMs = +o.value * 1000; say(R, `Time to act is now ${+o.value} seconds.`); } break;
      case 'bounty': R.bounty = num(o.value, 0, 1000000, 0); say(R, R.bounty ? `7-2 bounty is now ${R.bounty}.` : '7-2 bounty is off.'); break;
      case 'strict': if (['Relaxed', 'Normal', 'Strict'].includes(o.value)) R.strict = o.value; break;
      case 'rename': { const n = clean(o.value, 40); if (n) R.name = n; break; }
      case 'passcodes': {
        const p1 = clean(o.player, 12), p2 = clean(o.spectator, 12) || p1;
        if (p1.length < 4) return fail('The passcode to play needs at least 4 characters.');
        R.pass = p1; R.spec_pass = p2;
        socket.emit('problem', 'Passcodes updated.');
        break;
      }
      default: return;
    }
    broadcast(R);
  });

  socket.on('start', () => {
    if (!R || pid !== R.ownerPid) return;
    if (!canStart(R)) return fail('You need at least 2 players sitting at the table.');
    R.running = true;
    if (!R.hand || R.hand.over) startHand(R);
    else broadcast(R);
  });
  socket.on('pause', () => {
    if (!R || pid !== R.ownerPid) return;
    R.running = false;
    say(R, 'The game will pause after this hand.');
    broadcast(R);
  });
  socket.on('setVariant', (o = {}) => {
    if (!R || pid !== R.ownerPid) return;
    const check = V.validate(o.spec, R.seats.length);
    if (check.errors) return fail(check.errors.join(' '));
    const between = !R.hand || R.hand.over;
    if (between && !R.running) { R.spec = check.spec; say(R, `The game is now ${R.spec.name}.`); }
    else { R.nextSpec = check.spec; say(R, `Next hand switches to ${check.spec.name}.`); }
    broadcast(R);
  });

  socket.on('action', (o = {}) => {
    const s = mySeat();
    if (s < 0 || !R.hand || R.hand.over || R.hand.turn !== s) return;
    const p = R.seats[s];
    p.missed = 0;
    if (act(R, p, o.type, o.amount)) advance(R);
    else { fail('That move is not allowed right now.'); broadcast(R); }
  });

  socket.on('decide', (o = {}) => {
    const s = mySeat();
    if (s < 0 || !R.hand || R.hand.over) return;
    const err = decide(R, R.seats[s], o);
    if (err) { fail(err); broadcast(R); }
  });

  socket.on('chat', text => {
    const m = member();
    if (!m) return;
    text = clean(text, 160);
    if (!text) return;
    if (m.mutedUntil > Date.now()) return fail('You are muted for now.');
    R.chat.push({ who: m.name, text, kind: 'player', t: Date.now() });
    if (R.chat.length > 100) R.chat.shift();
    // Players can talk however they like with each other. Chirag Sir only steps in when the abuse is aimed at him.
    if (BAD_WORDS.test(text) && AT_DEALER.test(text)) {
      m.strikes++;
      const limit = { Relaxed: 3, Normal: 2, Strict: 1 }[R.strict];
      if (m.strikes >= limit) { m.mutedUntil = Date.now() + MUTE_MS; m.strikes = 0; say(R, `${m.name} is muted for 2 minutes.`); }
      else say(R, `${m.name}, say what you like to each other, but not to the dealer. Next time you get muted.`);
    }
    broadcast(R);
  });

  socket.on('leaveRoom', () => {
    if (!R) return;
    standUp();
    const m = member();
    if (m) m.sockets.delete(socket.id);
    broadcast(R);
    R = null;
    socket.join('lobby');
    socket.emit('rooms', lobbyList());
  });

  socket.on('disconnect', () => {
    if (!R) return;
    const m = member();
    if (m) m.sockets.delete(socket.id);
    if (m && !m.sockets.size) {
      const s = mySeat();
      if (s >= 0) R.seats[s].online = false;
    }
    R.lastSeen = Date.now();
    broadcast(R);
  });
});

// Close rooms nobody has been in for 30 minutes.
setInterval(() => {
  for (const [code, R] of rooms) {
    const anyone = [...R.members.values()].some(m => m.sockets.size);
    if (anyone) R.lastSeen = Date.now();
    else if (Date.now() - R.lastSeen > 30 * 60 * 1000) { clearTimeout(R.timer); rooms.delete(code); lobbyChanged(); }
  }
}, 60 * 1000);

server.listen(PORT, () => console.log(`BackRooms running on http://localhost:${PORT}${chirag.enabled() ? ` (Chirag Sir uses ${chirag.provider().name})` : ' (Chirag Sir is off: add GEMINI_API_KEY or ANTHROPIC_API_KEY)'}`));
