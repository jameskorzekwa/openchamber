import type { Router } from '../shared/http-contracts.js';
import { registerClaudeRecoveryRoutes } from '../claude-recovery/routes.js';
import { registerSessionGoalRoutes } from '../session-goal/routes.js';
import type { registerOpenChamberSessionRoutes } from '../openchamber-sessions/routes.js';

export function registerSessionInteractionRoutes(
  app: Pick<Router, 'get' | 'post' | 'put' | 'delete'>,
  sessionService: NonNullable<Parameters<typeof registerOpenChamberSessionRoutes>[1]['sessionService']>,
): void {
  registerClaudeRecoveryRoutes(app);
  registerSessionGoalRoutes(app, sessionService);
}
