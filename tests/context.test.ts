// Lecture 5: the context must be SMALLER and still a CORRECT conversation.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundToolResult, selectContext } from '../src/core/context.ts';
import { runAgent } from '../src/core/agent.ts';
import { scriptedModel } from '../src/models/fake.ts';
import type { Message, Model, Tool } from '../src/core/types.ts';

const user = (content: string): Message => ({ role: 'user', content });
const ask = (...ids: string[]): Message =>
  ({ role: 'assistant', content: '', toolCalls: ids.map(id => ({ id, name: 't', arguments: {} })) });
const result = (callId: string, content = 'ok'): Message =>
  ({ role: 'tool', callId, content, isError: false });

test('short tool results are left alone', () => {
  assert.equal(boundToolResult('hello', 10), 'hello');
});

test('long tool results keep the start and the end', () => {
  const text = 'A'.repeat(500) + 'Z'.repeat(500);
  const cut = boundToolResult(text, 200);
  assert.equal(cut.length, 200);
  assert.ok(cut.startsWith('A') && cut.endsWith('Z'));
  assert.match(cut, /characters omitted/);
});

test('a tail of zero never brings back the whole text (slice(-0) trap)', () => {
  const text = 'x'.repeat(1_000);
  const marker = `\n...[${1_000 - 40} or more characters omitted]...\n`;
  const cut = boundToolResult(text, marker.length + 1); // room for 1 char: front 1, back 0
  assert.equal(cut.length, marker.length + 1);
});

test('the task and the newest turns are kept, a batch is never split', () => {
  const messages = [user('task'), ask('1'), result('1', 'a'.repeat(300)),
    ask('2', '3'), result('2'), result('3')];
  const seen = selectContext(messages, 400); // fits the newest batch, not the 300-char one
  assert.deepEqual(seen, [user('task'), ask('2', '3'), result('2'), result('3')]);
});

test('orphan and incomplete batches are refused, not guessed', () => {
  assert.throws(() => selectContext([user('task'), result('9')], 1_000), /Orphan/);
  assert.throws(() => selectContext([user('task'), ask('1', '2'), result('1')], 1_000), /Incomplete/);
});

test('the transcript keeps everything, the model sees a window', async () => {
  const sizes: number[] = [];
  const inner = scriptedModel([
    ...Array.from({ length: 6 }, (_, n) =>
      ({ content: '', toolCalls: [{ id: `${n}`, name: 'big', arguments: {} }] })),
    { content: 'done' }
  ]);
  const model: Model = { generate(input) { sizes.push(input.messages.length); return inner.generate(input); } };
  const big: Tool = { name: 'big', description: 'Big output', parameters: { type: 'object' },
    async execute() { return 'y'.repeat(5_000); } };
  const run = await runAgent({ prompt: 'Go', tools: [big], model,
    context: { maxContextChars: 1_000, maxToolResultChars: 300 } });
  assert.equal(run.status, 'completed');
  assert.equal(run.messages.length, 14);                     // everything kept
  assert.ok(Math.max(...sizes) < 14);                        // the model saw less
  assert.ok(run.messages.every(m => m.content.length <= 300)); // every result cut
});

test('a prompt bigger than the window stops with context_limit', async () => {
  const run = await runAgent({ prompt: 'x'.repeat(2_000), tools: [], model: scriptedModel([]),
    context: { maxContextChars: 1_000, maxToolResultChars: 100 } });
  assert.equal(run.status, 'context_limit');
  assert.equal(run.steps, 0);
});
