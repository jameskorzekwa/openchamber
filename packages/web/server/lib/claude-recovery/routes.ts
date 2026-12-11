import type { Router } from '../shared/http-contracts.js';
import { recoveryHolds, recoveryStatus } from './status.js';

export function registerClaudeRecoveryRoutes(app: Pick<Router, 'post' | 'get'>): void {
  for (const suffix of ['prompt', 'prompt_async', 'command', 'synthetic', 'shell', 'model', 'agent', 'form/:formId/reply']) {
    app.post(`/api/session/:sessionId/${suffix}`, (req, res, next) => {
      if (recoveryHolds(req.params.sessionId ?? '')) {
        res.status(409).json({ error: 'Claude login is being repaired; queue input instead' });
        return;
      }
      next();
    });
  }
  app.get('/api/claude-recovery/sessions/:sessionId', (req, res) => {
    res.json({ recovery: recoveryStatus(req.params.sessionId ?? '') });
  });
}
