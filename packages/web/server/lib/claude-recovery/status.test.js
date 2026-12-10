import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recoveryHolds, recoveryStatus } from './status.js';
const original = process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
const originalStateHome = process.env.XDG_STATE_HOME;
afterEach(() => { if (original === undefined) delete process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
  else process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR = original;
  if (originalStateHome === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = originalStateHome; });
test('default off reproduces no status or hold', () => {
  delete process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
  process.env.XDG_STATE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-claude-empty-'));
  expect(recoveryStatus('ses_test123')).toBeNull();
  expect(recoveryHolds('ses_test123')).toBe(false);
});
test('fixed state directory activates only with an enabled controller capability', () => {
  delete process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
  const stateHome = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-claude-state-'));
  process.env.XDG_STATE_HOME = stateHome;
  const dir = path.join(stateHome, 'claude-auth-recovery');
  fs.mkdirSync(path.join(dir, 'holds'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'holds/ses_test123.json'), '{}');
  fs.writeFileSync(path.join(dir, 'public.json'), JSON.stringify({ schema: 1, enabled: true, incidentID: 'inc_123abc',
    sessions: [{ sessionID: 'ses_test123', status: 'repairing', repairSessionID: 'ses_repair123' }] }));
  expect(recoveryStatus('ses_test123')).toBeNull();
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: false }));
  expect(recoveryHolds('ses_test123')).toBe(false);
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: true }));
  expect(recoveryStatus('ses_test123')).toEqual({ status: 'repairing', repairSessionID: 'ses_repair123', receipt: null });
  expect(recoveryHolds('ses_test123')).toBe(true);
});
test('atomic snapshot requires enabled capability; stale off record is ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-claude-'));
  process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR = dir;
  fs.mkdirSync(path.join(dir, 'holds'));
  fs.writeFileSync(path.join(dir, 'holds/ses_test123.json'), '{}');
  fs.writeFileSync(path.join(dir, 'public.json'), JSON.stringify({ schema: 1, enabled: true, incidentID: 'inc_123abc',
    sessions: [{ sessionID: 'ses_test123', status: 'repairing', repairSessionID: 'ses_repair123' }] }));
  expect(recoveryStatus('ses_test123')).toBeNull();
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: true }));
  expect(recoveryStatus('ses_test123')).toEqual({ status: 'repairing', repairSessionID: 'ses_repair123', receipt: null });
  fs.writeFileSync(path.join(dir, 'public.json'), '{broken');
  expect(recoveryStatus('ses_test123')?.status).toBe('unknown');
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: false }));
  expect(recoveryHolds('ses_test123')).toBe(false);
});
test('continued requires a correlated receipt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-claude-'));
  process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR = dir;
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: true }));
  const item = { sessionID: 'ses_test123', status: 'continued', repairSessionID: 'ses_repair123',
    receipt: { probeSessionID: 'ses_probe123', continuationMessageID: 'msg_cont123',
      failedIdleMessageID: 'msg_idle123', failedUserMessageID: 'msg_user123' } };
  fs.writeFileSync(path.join(dir, 'public.json'), JSON.stringify({ schema: 1, enabled: true,
    incidentID: 'inc_abc123', sessions: [item] }));
  expect(recoveryStatus('ses_test123')?.receipt?.continuationMessageID).toBe('msg_cont123');
  expect(recoveryHolds('ses_test123')).toBe(false);
  fs.mkdirSync(path.join(dir, 'holds'));
  fs.writeFileSync(path.join(dir, 'holds/ses_test123.json'), '{}');
  expect(recoveryStatus('ses_test123')?.status).toBe('unknown');
  expect(recoveryHolds('ses_test123')).toBe(true);
  fs.unlinkSync(path.join(dir, 'holds/ses_test123.json'));
  item.receipt.continuationMessageID = '../bad';
  fs.writeFileSync(path.join(dir, 'public.json'), JSON.stringify({ schema: 1, enabled: true,
    incidentID: 'inc_abc123', sessions: [item] }));
  expect(recoveryStatus('ses_test123')?.status).toBe('unknown');
});
