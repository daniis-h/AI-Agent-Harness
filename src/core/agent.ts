// The agent loop: the model PROPOSES actions, the harness EXECUTES them.
//   1. send the conversation + the tool menu to the model
//   2. save its reply
//   3. if it asked for tools: check the budget, check the arguments, run them
//   4. repeat until it answers without tools, or a limit stops the run
// Lecture 4: the harness, not the model, owns three limits: model turns
// (maxSteps), tool calls (maxToolCalls) and wall-clock time (timeoutMs).
import type { AgentResult, AgentStatus, Message, Model, Tool } from './types.ts';
import { ToolRegistry } from './registry.ts';
import { validate } from './validate.ts';

function positiveInt(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
  return value;
}

export async function runAgent(options: {
  model: Model;           // passed in, never imported: any provider fits
  tools: readonly Tool[]; // passed in too: core knows no concrete tool
  prompt: string;
  maxSteps?: number;      // model turns (one turn can ask for many tools)
  maxToolCalls?: number;  // tool calls for the WHOLE run, failed ones too
  maxToolCallsPerTurn?: number; // tool calls allowed in ONE turn
  timeoutMs?: number;     // a deadline for the whole run
  signal?: AbortSignal;   // cancel from outside (user pressed stop)
}): Promise<AgentResult> {
  // Fail early with a clear message: 0, -1 or 2.5 make no sense.
  const maxSteps = positiveInt('maxSteps', options.maxSteps ?? 10);
  const maxToolCalls = positiveInt('maxToolCalls', options.maxToolCalls ?? 30);
  const maxToolCallsPerTurn = options.maxToolCallsPerTurn === undefined
    ? undefined
    : positiveInt('maxToolCallsPerTurn', options.maxToolCallsPerTurn);
  const { model, tools, prompt, timeoutMs } = options;
  if (timeoutMs !== undefined) positiveInt('timeoutMs', timeoutMs);

  const messages: Message[] = [{ role: 'user', content: prompt }];
  // Bad or duplicate tool names fail HERE, at startup, not mid-run.
  const registry = new ToolRegistry(tools);
  const definitions = registry.definitions(); // the menu

  // ONE signal for everything: the caller's stop button OR our deadline.
  // The model and every tool receive it, so both stop the same way.
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });
  const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Agent deadline exceeded'));
  }, timeoutMs);
  const signal = controller.signal;

  let toolCalls = 0;
  // Every way out reports how much work happened before it stopped.
  const stop = (status: AgentStatus, steps: number): AgentResult =>
    ({ status, messages, steps, toolCalls });
  // Stopped by a signal: was it our deadline, or the caller?
  const halted = (steps: number) => stop(timedOut ? 'timeout' : 'aborted', steps);

  try {
    for (let step = 0; step < maxSteps; step++) {
      if (signal.aborted) return halted(step);
      let response;
      try {
        // A COPY of the messages: the model can't edit our history.
        response = await model.generate(
          { messages: [...messages], tools: definitions, signal });
      } catch (error) {
        if (signal.aborted) return halted(step); // stopped on purpose
        // A MODEL problem: no model left to read an error. Stop cleanly.
        return { ...stop('model_error', step),
          error: error instanceof Error ? error.message : String(error) };
      }
      if (signal.aborted) return halted(step);
      const calls = response.toolCalls ?? [];
      messages.push({ role: 'assistant', content: response.content,
        ...(calls.length ? { toolCalls: calls } : {}) });
      // The exit door: no tool calls means the model is done.
      if (!calls.length) {
        return { ...stop('completed', step + 1), answer: response.content };
      }
      // Check the WHOLE batch before running any of it: no half-done work
      // because the budget ran out in the middle.
      if ((maxToolCallsPerTurn !== undefined && calls.length > maxToolCallsPerTurn)
          || calls.length > maxToolCalls - toolCalls) {
        return stop('tool_limit', step + 1);
      }

      for (const call of calls) {
        if (signal.aborted) return halted(step + 1);
        // Count BEFORE the lookup: unknown tools and bad arguments still
        // cost harness work, so they spend budget too.
        toolCalls++;
        const tool = registry.get(call.name);
        if (!tool) {
          messages.push({ role: 'tool', callId: call.id,
            content: `Unknown tool: ${call.name}`, isError: true });
          continue;
        }
        // The border check: untrusted arguments never reach execute.
        const problems = validate(call.arguments, tool.parameters);
        if (problems.length) {
          messages.push({ role: 'tool', callId: call.id,
            content: `Invalid arguments: ${problems.join('; ')}`,
            isError: true });
          continue;
        }
        try {
          const result = await tool.execute(call.arguments, signal);
          if (signal.aborted) return halted(step + 1);
          messages.push({ role: 'tool', callId: call.id,
            content: JSON.stringify(result) ?? 'null', isError: false });
        } catch (error) {
          if (signal.aborted) return halted(step + 1);
          // A failing tool is not the end of the run: the model reads the
          // error on its next turn and can try something else.
          messages.push({ role: 'tool', callId: call.id,
            content: error instanceof Error ? error.message
                                            : String(error),
            isError: true });
        }
      }
    }
    // Out of turns: the model may want more work, but we stop here.
    return stop('step_limit', maxSteps);
  } finally {
    // Runs on EVERY exit (return or throw): no timer or listener left behind.
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
  }
}
