import { expect, it } from 'vitest';
import { toLoopMessage } from './message-record.js';

it.each([
  { type: 'assistant', finish: 'content-filter' },
  { type: 'assistant', error: { type: 'provider.content-filter' } },
  { type: 'idle', outcome: 'failed', error: { type: 'provider', message: 'API Error: safeguards flagged this session' } },
  { type: 'idle', outcome: 'failed', error: { message: 'cyber_policy: blocked' } },
])('gives a filtered turn a terminal goal error: %j', (record) => {
  const message = toLoopMessage({ id: 'msg_1', ...record });
  expect(message.info.error).toEqual({ name: 'provider.content-filter' });
  expect(message.parts).toEqual([]);
});

it('does not turn user text or a normal idle record into a failure', () => {
  expect(toLoopMessage({ id: 'msg_1', type: 'user', text: 'cyber_policy' }).info.role).toBe('user');
  expect(toLoopMessage({ id: 'msg_2', type: 'idle', outcome: 'succeeded' })).toBeNull();
});
