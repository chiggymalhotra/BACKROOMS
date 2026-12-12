// Chirag Sir: turns a player's description of a poker variant into rules the game can deal.
//
// Works with either of these (set ONE on the hosting service):
//   GEMINI_API_KEY     Google Gemini. Has a free tier, no card needed. Get a key at aistudio.google.com.
//   ANTHROPIC_API_KEY  Claude. Paid, a few cents per message. Get a key at platform.claude.com.
// Optional: AI_MODEL to pick a different model name.
// Advanced: AI_BASE_URL + AI_API_KEY for any other service that speaks the OpenAI chat format (for example Groq).

const { validate, describe } = require('./variants');

function provider() {
  if (process.env.GEMINI_API_KEY) return { kind: 'openai', name: 'Gemini', key: process.env.GEMINI_API_KEY, url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', model: process.env.AI_MODEL || 'gemini-3.8-flash' };
  if (process.env.ANTHROPIC_API_KEY) return { kind: 'anthropic', name: 'Claude', key: process.env.ANTHROPIC_API_KEY, url: 'https://api.anthropic.com/v1/messages', model: process.env.AI_MODEL || process.env.CLAUDE_MODEL || 'claude-sonnet-5-5' };
  if (process.env.AI_API_KEY && process.env.AI_BASE_URL) return { kind: 'openai', name: 'AI', key: process.env.AI_API_KEY, url: process.env.AI_BASE_URL.replace(/\/+$/, '') + '/chat/completions', model: process.env.AI_MODEL || '' };
  return null;
}
const enabled = () => !!provider();

const SYSTEM = `You are Chirag Sir, the house dealer at BackRooms, a site where friends play private poker games.
Players describe poker variants in their own words. Your job is to turn the description into a rule spec that the game engine can deal, by talking with the player.

How you talk:
- Short, plain sentences. Calm and experienced, like a real card-room dealer. At most one light remark per reply. No emojis.
- If the player writes in Hinglish, you can reply in simple Hinglish.
- Never claim you can deal something the engine below cannot do.

Your process:
1. Read the description. Find anything unclear, missing or contradictory. Examples: how cards are grouped into hands, whether discards come before or after betting, whether there is betting before the flop, what happens to old cards when a card repeats, card counts that do not add up (for example 3 hands with 3 discards leaves no hand).
2. If anything matters for dealing, ask about it. Ask at most 5 questions at a time, each with 2 to 4 short answer options. Do not ask about things the description already settles. Do not ask about stakes, blind amounts, timers or chat; the room owner sets those separately.
3. When everything is clear, return the spec. Keep your message short: say what you understood in one or two sentences.
4. If the player asks for changes to an existing spec, return the whole updated spec.
5. If the variant needs something the engine cannot do, say exactly what is not supported and offer the closest version that works, as a question with options.

The engine can do exactly this, and nothing else:
- One standard 52-card deck. Normal poker hand rankings. Only the highest hand wins (no hi-lo split, no wild cards, no multiple boards, no community cards dealt face down, no card passing between players, no buying cards).
- holeCards: 1 to 8 cards per player.
- hands: hole cards split into 1 to 4 equal hands (holeCards must divide evenly). arrange: "dealt" (grouped in the order dealt) or "player" (each player groups them at the start).
- forced: "blinds" (normal small and big blind) or "ante" with ante = 1 to 10 big blinds from every player (for bomb pots; usually with no pre-flop betting).
- betting: "no-limit" or "pot-limit".
- preflop: steps before any board card (usually ["bet"]; [] for no betting before the flop).
- streets: 1 to 6 streets, each {name, reveal, steps}. reveal is how many cards are added to the shared board (1 to 5). Hold'em is Flop 3, Turn 1, River 1. Total board before repeats is at most 10 cards.
- A step is one of these strings: "bet" (a betting round), "discard-hand" (every player with more than one hand throws one hand away), "discard-cards:N" with N from 1 to 3 (every player throws away N cards; only allowed when hands is 1).
- loop (leave it out if there is none): repeat while the last board card is "red" (hearts or diamonds) or "black" (spades or clubs). Each repeat runs its steps, then deals one card that is either added to the board ("add") or replaces the last board card ("replace"). max is 1 to 15 repeats.
- after: steps that run once the loop ends (for example ["bet"]). Use [] if none.
- A betting round is skipped automatically when no new card has been dealt since the previous betting round, so you do not need to avoid back-to-back betting.
- showdown: {"use":"any"} (best 5 cards from hand plus board, like Hold'em) or {"use":"exactly","count":N} (exactly N cards from the hand and 5-N from the board, like Omaha with 2). If a player still holds several hands at showdown, their best hand plays.
- Deck limit: seats times holeCards plus the board must fit in 52 cards. Mention it if the variant only works with fewer players (for example 6 cards each works for at most 7 players).

Example spec for No Limit Hold'em:
{"name":"No Limit Hold'em","holeCards":2,"hands":1,"arrange":"dealt","forced":"blinds","betting":"no-limit","preflop":["bet"],"streets":[{"name":"Flop","reveal":3,"steps":["bet"]},{"name":"Turn","reveal":1,"steps":["bet"]},{"name":"River","reveal":1,"steps":["bet"]}],"after":[],"showdown":{"use":"any"}}

Always answer by calling the reply function. Put questions in "questions". Put the finished rules in "spec". Never put both questions and a spec in the same reply.`;

// Kept simple so that every AI service accepts it.
const STEPS = { type: 'array', items: { type: 'string' } };
const SPEC_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    holeCards: { type: 'integer' },
    hands: { type: 'integer' },
    arrange: { type: 'string', enum: ['dealt', 'player'] },
    forced: { type: 'string', enum: ['blinds', 'ante'] },
    ante: { type: 'integer' },
    betting: { type: 'string', enum: ['no-limit', 'pot-limit'] },
    preflop: STEPS,
    streets: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, reveal: { type: 'integer' }, steps: STEPS }, required: ['name', 'reveal', 'steps'] } },
    loop: { type: 'object', properties: { while: { type: 'string', enum: ['red', 'black'] }, steps: STEPS, board: { type: 'string', enum: ['add', 'replace'] }, max: { type: 'integer' } }, required: ['while', 'steps', 'board', 'max'] },
    after: STEPS,
    showdown: { type: 'object', properties: { use: { type: 'string', enum: ['any', 'exactly'] }, count: { type: 'integer' } }, required: ['use'] },
  },
  required: ['name', 'holeCards', 'hands', 'arrange', 'forced', 'betting', 'preflop', 'streets', 'showdown'],
};
const REPLY = {
  name: 'reply',
  description: 'Your reply to the player. Either ask questions or give the finished spec.',
  parameters: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'What Chirag Sir says. Short.' },
      questions: { type: 'array', items: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['question', 'options'] } },
      spec: SPEC_SCHEMA,
    },
    required: ['message'],
  },
};

async function post(P, body, headers) {
  const res = await fetch(P.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.status === 429) throw new Error(`Chirag Sir is busy right now (the ${P.name} limit was reached). Wait a minute and try again.`);
  if (!res.ok) {
    const msg = (Array.isArray(data) ? data[0] : data)?.error?.message || res.statusText;
    throw new Error(`${P.name} error (${res.status}): ${msg}`);
  }
  return data;
}
function parseLoose(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (m) { try { const j = JSON.parse(m[0]); if (j && (j.message || j.spec || j.questions)) return j; } catch (e) { /* not JSON */ } }
  return { message: String(text || '').trim() || 'Sorry, I lost my train of thought. Could you say that again?' };
}

// One round trip. messages: [{role:'user'|'assistant', content: string}]
async function ask(P, messages) {
  if (P.kind === 'anthropic') {
    const data = await post(P, { model: P.model, max_tokens: 8000, system: SYSTEM, messages, tools: [{ name: REPLY.name, description: REPLY.description, input_schema: REPLY.parameters }] },
      { 'x-api-key': P.key, 'anthropic-version': '2023-06-01' });
    const tool = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'reply');
    if (tool) return tool.input;
    return parseLoose((data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n'));
  }
  const body = {
    model: P.model,
    messages: [{ role: 'system', content: SYSTEM }, ...messages],
    tools: [{ type: 'function', function: REPLY }],
    tool_choice: { type: 'function', function: { name: 'reply' } },
  };
  const data = await post(P, body, { authorization: `Bearer ${P.key}` });
  const msg = data.choices?.[0]?.message || {};
  const call = (msg.tool_calls || []).find(c => c.function?.name === 'reply');
  if (call) {
    try { return typeof call.function.arguments === 'string' ? JSON.parse(call.function.arguments) : call.function.arguments; } catch (e) { /* fall through */ }
  }
  return parseLoose(msg.content);
}

// history: [{role:'user'|'assistant', text}] kept by the browser.
// Assistant turns are stored as the JSON of the earlier reply.
async function talk(history) {
  const P = provider();
  if (!P) throw new Error('Chirag Sir is not connected.');
  const messages = history.slice(-30).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.text || '').slice(0, 6000) }));
  if (!messages.length || messages[0].role !== 'user') throw new Error('Start with a description of your game.');
  let reply = await ask(P, messages);
  // If the spec does not pass the engine's checks, give Chirag Sir one chance to fix it.
  if (reply.spec) {
    let check = validate(reply.spec, 2);
    if (check.errors) {
      reply = await ask(P, [
        ...messages,
        { role: 'assistant', content: JSON.stringify(reply) },
        { role: 'user', content: `[Message from the game engine, not the player] Your spec was rejected: ${check.errors.join(' ')} Send a corrected spec, or ask the player a question if it cannot be fixed.` },
      ]);
      check = reply.spec ? validate(reply.spec, 2) : null;
    }
    if (check && check.errors) return { message: `I couldn't turn that into rules I can deal: ${check.errors.join(' ')}`, questions: [], spec: null };
    if (check) return { message: reply.message || 'Here are the rules.', questions: [], spec: check.spec, rules: describe(check.spec) };
  }
  const questions = Array.isArray(reply.questions)
    ? reply.questions.slice(0, 5).map(q => ({ question: String(q.question || ''), options: (q.options || []).slice(0, 4).map(String) })).filter(q => q.question)
    : [];
  return { message: reply.message || '', questions, spec: null };
}

module.exports = { talk, enabled, provider };
