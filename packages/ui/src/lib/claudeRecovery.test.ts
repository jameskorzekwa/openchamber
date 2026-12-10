import { describe, expect, test } from 'bun:test';
import { isClaudeRecoveryHeld } from './claudeRecovery';

describe('Claude recovery display and queue gate', () => {
  test('capability absent or off leaves the existing send behavior unchanged', () => {
    expect(isClaudeRecoveryHeld(null)).toBe(false);
  });
  test('all unresolved states hold delivery, but a receipt-backed continuation releases it', () => {
    for (const status of ['repairing', 'awaiting-owner', 'review', 'unknown'] as const) {
      expect(isClaudeRecoveryHeld({ status, repairSessionID: null, receipt: null })).toBe(true);
    }
    expect(isClaudeRecoveryHeld({ status: 'continued', repairSessionID: 'ses_repair123',
      receipt: { failedIdleMessageID: 'msg_idle123', continuationMessageID: 'msg_cont123' } })).toBe(false);
  });
});
