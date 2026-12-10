import { afterEach, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerClaudeRecoveryRoutes } from './routes.js';

const original = process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
afterEach(() => {
  if (original === undefined) delete process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR;
  else process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR = original;
});

test('direct prompt cannot bypass a hold, but off passes it through', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-claude-routes-'));
  process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR = dir;
  fs.mkdirSync(path.join(dir, 'holds'));
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: true }));
  fs.writeFileSync(path.join(dir, 'holds/ses_test123.json'), '{}');
  const handlers = new Map();
  registerClaudeRecoveryRoutes({
    post(route, handler) { handlers.set(route, handler); },
    get() {},
  });
  expect(handlers.has('/api/session/:sessionId/prompt_async')).toBe(true);
  expect(handlers.has('/api/session/:sessionId/form/:formId/reply')).toBe(true);
  const handler = handlers.get('/api/session/:sessionId/prompt');
  let code = 0;
  let passed = false;
  handler({ params: { sessionId: 'ses_test123' } }, {
    status(value) { code = value; return this; },
    json() {},
  }, () => { passed = true; });
  expect(code).toBe(409);
  expect(passed).toBe(false);
  fs.writeFileSync(path.join(dir, 'capability.json'), JSON.stringify({ schema: 1, enabled: false }));
  handler({ params: { sessionId: 'ses_test123' } }, {
    status() { throw new Error('off must not block'); },
  }, () => { passed = true; });
  expect(passed).toBe(true);
});
