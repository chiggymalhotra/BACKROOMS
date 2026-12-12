// Chirag Sir: turns a player's description of a poker variant into rules the game can deal.
// Uses the Claude API. Needs the ANTHROPIC_API_KEY environment variable.

const { validate, describe } = require('./variants');

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
const API_URL = 'https://api.anthropic.com/v1/messages';

const SYSTEM = `You are Chirag Sir, the house dealer at BackRooms, a site where friends play private poker games.
Players describe poker variants in their own words. Your job is to turn the description into a rule spec that the game engine can deal, by talking with the player.

How you talk:
- Short, plain sentences. Calm and experienced, like a real card-room dealer. At most one light remark per reply. No emojis.
- If the player writes in Hinglish, you can reply in simple Hinglish.
- Never claim you can deal something the engine below cannot do.

Your process:
1. Read the description. Find anything unclear, missing or contradictory. Examples: how cards are grouped into hands, whether discards come before or after betting, whether there is betting before the flop, what happens to old cards when a card repeats, card counts that do not add up (for example 3 hands with 3 discards leaves no hand).
2. If anything matters for dealing, ask about it. Ask at most 5 questions at a time, each with 2 to 4 short answer options. Do not ask about things the description already settles. Do not ask about stakes, blinds amounts, timers or chat; the room owner sets those separately.
3. When everything is clear, return the spec. Keep your message short: say what you understood in one or two sentences.
4. If the player asks for changes to an existing spec, return the updated spec.
5. If the variant needs something the engine cannot do, say exactly what is not supported and offer the closest version that works, as a question with options.

The engine can do exactly this, and nothing else:
- One standard 52-card deck. Normal poker hand rankings. Only the highest hand wins (no hi-lo split, no wild cards, no multiple boards, no community cards dealt face down, no card passing between players, no buying cards).
- holeCards: 1 to 8 cards per player.
- hands: hole cards split into 1 to 4 equal hands (holeCards must divide evenly). arrange: "dealt" (grouped in the order dealt) or "player" (each player groups them at the start).
- forced: "blinds" (normal small and big blind) or "ante" with ante = 1 to 10 big blinds from every player (for bomb pots; usually with no pre-flop betting).
- betting: "no-limit" or "pot-limit".
- preflop: steps before any board card (usually ["bet"]; [] for no betting before the flop).
- streets: 1 to 6 streets, each {name, reveal: cards added to the shared board (1 to 5), steps}. Hold'em is Flop 3, Turn 1, River 1. Total board before repeats is at most 10 cards.
- steps are any of: "bet" (a betting round), {"discard":"hand"} (every player with more than one hand throws one hand away), {"discard":"card","count":1 to 3} (every player throws away cards; only allowed when hands is 1).
- loop (optional): repeat while the last board card is "red" (hearts or diamonds) or "black" (spades or clubs). Each repeat runs its steps, then deals one card that is either added to the board ("add") or replaces the last board card ("replace"). max is 1 to 15 repeats.
- after: steps that run once the loop ends (for example a final "bet").
- A betting round is skipped automatically when no new card has been dealt since the previous betting round, so you do not need to avoid back-to-back betting.
- showdown: {"use":"any"} (best 5 cards from hand plus board, like Hold'em) or {"use":"exactly","count":N} (exactly N cards from the hand and 5-N from the board, like Omaha with 2). If a player still holds several hands at showdown, their best hand plays.
- Deck limit: seats times holeCards plus the board must fit in 52 cards. Mention it if the variant only works with fewer players (for example 6 cards each works for at most 7 players).

Always answer by calling the reply tool. Put questions in "questions". Put the finished rules in "spec". Never put both questions and a spec in the same reply.`;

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
    preflop: { type: 'array', items: {} },
    streets: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, reveal: { type: 'integer' }, steps: { type: 'array', items: {} } }, required: ['name', 'reveal', 'steps'] } },
    loop: { type: ['object', 'null'], properties: { while: { type: 'string', enum: ['red', 'black'] }, steps: { type: 'array', items: {} }, board: { type: 'string', enum: ['add', 'replace'] }, max: { type: 'integer' } } },
    after: { type: 'array', items: {} },
    showdown: { type: 'object', properties: { use: { type: 'string', enum: ['any', 'exactly'] }, count: { type: 'integer' } } },
  },
  required: ['name', 'holeCards', 'hands', 'arrange', 'forced', 'betting', 'preflop', 'streets', 'showdown'],
};
const TOOL = {
  name: 'reply',
  description: 'Your reply to the player. Either ask questions or give the finished spec.',
  input_schema: {
    type: 'object',
    properties: {
      message: { type: 'string', description: 'What Chirag Sir says. Short.' },
      questions: {
        type: 'array',
        items: { type: 'object', properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } }, required: ['question', 'options'] },
      },
      spec: SPEC_SCHEMA,
    },
    required: ['message'],
  },
};

const enabled = () => !!process.env.ANTHROPIC_API_KEY;

async function callClaude(messages) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 8000, system: SYSTEM, tools: [TOOL], messages }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || res.statusText;
    throw new Error(`Claude API error (${res.status}): ${msg}`);
  }
  return data;
}

function readReply(data) {
  const tool = (data.content || []).find(b => b.type === 'tool_use' && b.name === 'reply');
  if (tool) return { reply: tool.input, toolId: tool.id, content: data.content };
  // Fallback: plain text answer.
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  return { reply: { message: text || 'Sorry, I lost my train of thought. Could you say that again?' }, content: data.content };
}

// history: [{role:'user'|'assistant', text}] kept by the browser.
// Assistant turns are stored as the JSON of the earlier reply.
async function talk(history) {
  const messages = history.slice(-30).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.text || '').slice(0, 6000) }));
  if (!messages.length || messages[0].role !== 'user') throw new Error('Start with a description of your game.');
  let data = await callClaude(messages);
  let { reply, toolId, content } = readReply(data);
  // If the spec does not pass the engine's checks, give Chirag Sir one chance to fix it.
  if (reply.spec) {
    let check = validate(reply.spec, 2);
    if (check.errors && toolId) {
      data = await callClaude([
        ...messages,
        { role: 'assistant', content },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, is_error: true, content: 'The engine rejected this spec: ' + check.errors.join(' ') + ' Fix it, or ask the player if it cannot be fixed.' }] },
      ]);
      ({ reply } = readReply(data));
      check = reply.spec ? validate(reply.spec, 2) : null;
    }
    if (check && check.errors) return { message: `I couldn't turn that into rules I can deal: ${check.errors.join(' ')}`, questions: [], spec: null };
    if (check) return { message: reply.message, questions: [], spec: check.spec, rules: describe(check.spec) };
  }
  const questions = Array.isArray(reply.questions)
    ? reply.questions.slice(0, 5).map(q => ({ question: String(q.question || ''), options: (q.options || []).slice(0, 4).map(String) })).filter(q => q.question)
    : [];
  return { message: reply.message || '', questions, spec: null };
}

module.exports = { talk, enabled };
