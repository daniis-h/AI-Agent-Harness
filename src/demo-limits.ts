// Lecture 4 demo: a greedy model and a tool that hangs.
// Run: npm run demo:limits
import { runAgent } from './core/agent.ts';
import type { Tool } from './core/types.ts';
import { scriptedModel } from './models/fake.ts';

let runs = 0;
const ping: Tool = {
  name: 'ping', description: 'Answers pong', parameters: { type: 'object' },
  async execute() { runs++; return 'pong'; }
};
// A cooperative tool: it never finishes, but it listens to the signal.
const hang: Tool = {
  name: 'hang', description: 'Never finishes', parameters: { type: 'object' },
  execute: (_args, signal) => new Promise((_ok, fail) =>
    signal.addEventListener('abort', () => fail(signal.reason), { once: true }))
};

// 1. The greedy model asks for 5 pings at once; the budget is 3.
const greedy = await runAgent({
  prompt: 'Ping everything', tools: [ping], maxToolCalls: 3,
  model: scriptedModel([{ content: '', toolCalls: [1, 2, 3, 4, 5].map(n =>
    ({ id: `${n}`, name: 'ping', arguments: {} })) }])
});
console.log(`greedy: ${greedy.status}, tools run: ${runs}`);

// 2. A tool that hangs. Real runs take the deadline from .env
//    (AGENT_TIMEOUT_MS); the demo uses 2 s so you don't wait.
const started = Date.now();
const slow = await runAgent({
  prompt: 'Wait for it', tools: [hang], timeoutMs: 2_000,
  model: scriptedModel([{ content: '', toolCalls: [
    { id: '1', name: 'hang', arguments: {} }] }])
});
console.log(`slow:   ${slow.status} after ${Date.now() - started} ms`);
