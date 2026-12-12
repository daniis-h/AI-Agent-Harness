// Lecture 5 demo: a huge tool result, a long chat, and a prompt that can't fit.
// Run: npm run demo:context
import { runAgent } from './core/agent.ts';
import type { Message, Model, Tool } from './core/types.ts';
import { scriptedModel } from './models/fake.ts';
import { config } from './config.ts';

// A spy around the fake model: remembers what it was SHOWN on each turn.
function spy(model: Model) {
  const seen: (readonly Message[])[] = [];
  const wrapped: Model = {
    generate(input) { seen.push(input.messages); return model.generate(input); }
  };
  return { model: wrapped, seen };
}

// 1. A log file with 2,000 lines. The bug is on the LAST line.
const lines = Array.from({ length: 2_000 }, (_, i) => `12:00:${i} GET /health 200 OK`);
lines.push('12:33:20 ERROR disk full');
const readLog: Tool = {
  name: 'read_log', description: 'Returns the server log', parameters: { type: 'object' },
  async execute() { return lines.join('\n'); }
};
const one = spy(scriptedModel([
  { content: '', toolCalls: [{ id: '1', name: 'read_log', arguments: {} }] },
  { content: 'The disk is full.' }
]));
const big = await runAgent({ prompt: 'Why is the server down?', tools: [readLog], model: one.model,
  context: { maxContextChars: config.maxContextChars, maxToolResultChars: config.maxToolResultChars } });
const shown = big.messages[2]!.content;
console.log(`1. log: ${lines.join('\n').length} chars -> model saw ${shown.length}, ` +
  `last line visible: ${shown.includes('ERROR disk full')}`);

// 2. A long chat: 12 pings, then an answer. Small window on purpose.
const ping: Tool = {
  name: 'ping', description: 'Answers pong', parameters: { type: 'object' },
  async execute() { return 'pong'; }
};
const turns = Array.from({ length: 12 }, (_, n) =>
  ({ content: '', toolCalls: [{ id: `${n}`, name: 'ping', arguments: {} }] }));
const chat = spy(scriptedModel([...turns, { content: 'All pongs received.' }]));
const long = await runAgent({ prompt: 'Ping the server 12 times', tools: [ping], model: chat.model,
  maxSteps: 20, context: { maxContextChars: 600, maxToolResultChars: 200 } });
const last = chat.seen.at(-1)!;
console.log(`2. transcript: ${long.messages.length} messages, model saw ${last.length} ` +
  `(task first: ${last[0]?.content === 'Ping the server 12 times'})`);

// 3. A prompt bigger than the whole window: stop before calling the model.
const tooBig = await runAgent({ prompt: 'x'.repeat(5_000), tools: [], model: scriptedModel([]),
  context: { maxContextChars: 1_000, maxToolResultChars: 200 } });
console.log(`3. huge prompt: ${tooBig.status} (${tooBig.error})`);
