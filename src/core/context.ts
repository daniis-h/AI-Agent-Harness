// Lecture 5: keep the context under control.
// Two different things, kept apart on purpose:
//   the TRANSCRIPT  = everything that happened (we keep it all, for logs)
//   the CONTEXT     = what the model is shown on THIS turn (a small window)
// Like a group chat: your phone keeps every message, but you only scroll
// the first message (the plan) and the last few.
import type { Message } from './types.ts';

export type ContextOptions = {
  maxContextChars: number;    // the whole message array sent to the model
  maxToolResultChars: number; // one tool result, cut BEFORE it is saved
};

export const DEFAULT_CONTEXT: ContextOptions = {
  maxContextChars: 32_000,
  maxToolResultChars: 8_000
};

/**
 * Cut a huge tool result down to `limit` characters, keeping the START and
 * the END (where errors, totals and the last log lines usually are) with a
 * marker in the middle, so the model KNOWS something is missing.
 * The cut part is gone for good: it is not in result.messages either.
 */
export function boundToolResult(content: string, limit: number): string {
  if (content.length <= limit) return content;
  const marker = `\n...[${content.length - limit} or more characters omitted]...\n`;
  // A limit smaller than the marker itself: return what fits of the marker.
  if (marker.length >= limit) return marker.slice(0, limit);
  const remaining = limit - marker.length;
  const front = Math.ceil(remaining / 2);
  const back = Math.floor(remaining / 2);
  // `back` can be 0, and slice(-0) means slice(0) = the WHOLE string. Guard it.
  return content.slice(0, front) + marker + (back ? content.slice(-back) : '');
}

// Characters, not tokens: the length of the JSON we would send.
// (Real providers count tokens; roughly 1 token ~ 4 English characters.)
const size = (messages: readonly Message[]) => JSON.stringify(messages).length;

/**
 * Choose what the model sees: the first user message (the task) plus as many
 * RECENT turns as fit in maxChars. No summary: older turns are simply hidden
 * on this call (they stay in the transcript).
 *
 * A turn that asked for tools and ALL of its results are one group: kept
 * together or dropped together. Half a batch would be a lie to the model.
 */
export function selectContext(messages: readonly Message[], maxChars: number): Message[] {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) {
    throw new RangeError('maxContextChars must be a positive safe integer');
  }
  if (!messages.length) return [];

  // Pass 1: validate the transcript and cut it into groups.
  const groups: Message[][] = [];
  for (let i = 0; i < messages.length;) {
    const message = messages[i]!;
    if (message.role === 'assistant' && message.toolCalls?.length) {
      // The coat-check tickets this turn handed out.
      const ids = new Set(message.toolCalls.map(call => call.id));
      if (ids.size !== message.toolCalls.length) throw new Error('Duplicate tool call IDs in assistant turn');
      const group: Message[] = [message];
      i++;
      while (i < messages.length && messages[i]!.role === 'tool') {
        const result = messages[i]!;
        // Each result must hand back one of THIS turn's tickets, once.
        if (result.role === 'tool' && !ids.delete(result.callId)) throw new Error('Orphan or duplicate tool result');
        group.push(result);
        i++;
      }
      if (ids.size) throw new Error('Incomplete tool result batch');
      groups.push(group);
    } else {
      // A tool result with no request in front of it: refuse, don't guess.
      if (message.role === 'tool') throw new Error('Orphan tool result');
      groups.push([message]);
      i++;
    }
  }

  // The task always stays: without it the model forgets WHY it is working.
  const first = groups[0]!;
  if (first[0]?.role !== 'user') throw new Error('Conversation must start with a user message');

  // Pass 2: walk BACKWARDS from the newest group, adding whole groups
  // until the next one would not fit.
  const recent: Message[][] = [];
  for (let i = groups.length - 1; i >= 1; i--) {
    const group = groups[i]!;
    const next = [...first, ...[group, ...recent].flat()];
    if (size(next) > maxChars) {
      // Even the newest turn doesn't fit: the model would answer blind.
      if (recent.length === 0) throw new Error('Context budget too small for latest turn');
      break;
    }
    recent.unshift(group);
  }
  const selected = [...first, ...recent.flat()];
  if (size(selected) > maxChars) throw new Error('Context budget too small for required messages');
  return selected;
}
