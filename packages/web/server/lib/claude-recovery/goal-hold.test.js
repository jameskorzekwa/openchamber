import { expect, test } from 'bun:test';
import { recoveryDefersGoalError } from './goal-hold.js';

const receipt = { probeSessionID: 'ses_probe123', continuationMessageID: 'msg_cont123',
  failedIdleMessageID: 'msg_failed123', failedUserMessageID: 'msg_user123' };

test('an old receipt defers only the old failed assistant message', async () => {
  const state = { status: 'continued', repairSessionID: 'ses_repair123', receipt };
  expect(await recoveryDefersGoalError(state, async () => 'msg_failed123')).toBe(true);
  expect(await recoveryDefersGoalError(state, async () => 'msg_newfailed123')).toBe(false);
  expect(await recoveryDefersGoalError(state, async () => null)).toBe(true);
});

test('disabled capability and unresolved repairs do not fetch message history', async () => {
  const unreadable = async () => { throw new Error('should not read'); };
  expect(await recoveryDefersGoalError(null, unreadable)).toBe(false);
  expect(await recoveryDefersGoalError({ status: 'repairing', repairSessionID: null, receipt: null }, unreadable)).toBe(true);
});
