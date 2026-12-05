// Lecture 4: limits are tested with a fake model, so nothing has to really
// hang or loop for minutes. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/core/agent.ts';
import { scriptedModel } from '../src/models/fake.ts';
import type { Tool, ToolCall } from '../src/core/types.ts';

const call = (id: string, name = 'count'): ToolCall => ({ id, name, arguments: {} });

function counter() {
  let runs = 0;
  const tool: Tool = {
    name: 'count', description: 'Counts its runs', parameters: { type: 'object' },
    async execute() { runs++; return runs; }
  };
  return { tool, runs: () => runs };
}

test('an over-budget batch runs zero tools', async () => {
  const c = counter();
  const result = await runAgent({
    prompt: 'Go', tools: [c.tool], maxToolCalls: 3,
    model: scriptedModel([{ content: '', toolCalls: [1, 2, 3, 4, 5].map(n => call(`${n}`)) }])
  });
  assert.equal(result.status, 'tool_limit');
  assert.equal(c.runs(), 0);      // not 3 out of 5: nothing half-done
  assert.equal(result.toolCalls, 0);
});

test('unknown tools and bad arguments still spend the budget', async () => {
  const c = counter();
  const result = await runAgent({
    prompt: 'Go', tools: [c.tool], maxToolCalls: 2,
    model: scriptedModel([
      { content: '', toolCalls: [call('1', 'nope'), call('2', 'nope')] },
      { content: '', toolCalls: [call('3')] }
    ])
  });
  assert.equal(result.status, 'tool_limit');
  assert.equal(result.toolCalls, 2);
  assert.equal(c.runs(), 0);
});

test('a cancelled run never calls the model', async () => {
  let asked = false;
  const controller = new AbortController();
  controller.abort();
  const result = await runAgent({
    prompt: 'Go', tools: [], signal: controller.signal,
    model: { async generate() { asked = true; return { content: 'hi' }; } }
  });
  assert.equal(result.status, 'aborted');
  assert.equal(asked, false);
});

test('a hanging tool is stopped by the deadline', async () => {
  // A cooperative tool: it waits forever, but listens to the signal.
  const hang: Tool = {
    name: 'hang', description: 'Never finishes', parameters: { type: 'object' },
    execute: (_args, signal) => new Promise((_ok, fail) =>
      signal.addEventListener('abort', () => fail(signal.reason), { once: true }))
  };
  const started = Date.now();
  const result = await runAgent({
    prompt: 'Go', tools: [hang], timeoutMs: 50,
    model: scriptedModel([{ content: '', toolCalls: [call('1', 'hang')] }])
  });
  assert.equal(result.status, 'timeout');
  assert.ok(Date.now() - started < 2_000);
});

test('a turn asking for more than maxToolCallsPerTurn runs zero tools', async () => {
  const c = counter();
  const result = await runAgent({
    prompt: 'Go', tools: [c.tool], maxToolCallsPerTurn: 3,
    model: scriptedModel([{ content: '', toolCalls: [1, 2, 3, 4].map(n => call(`${n}`)) }])
  });
  assert.equal(result.status, 'tool_limit');
  assert.equal(c.runs(), 0);
  assert.equal(result.toolCalls, 0);
});

test('a turn asking for exactly maxToolCallsPerTurn runs', async () => {
  const c = counter();
  const result = await runAgent({
    prompt: 'Go', tools: [c.tool], maxToolCallsPerTurn: 3,
    model: scriptedModel([
      { content: '', toolCalls: [1, 2, 3].map(n => call(`${n}`)) },
      { content: 'done' }
    ])
  });
  assert.equal(result.status, 'completed');
  assert.equal(c.runs(), 3);
});
