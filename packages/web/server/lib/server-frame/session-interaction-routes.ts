import type { Router } from '../shared/http-contracts.js';
import { registerClaudeRecoveryRoutes } from '../claude-recovery/routes.js';
import { registerSessionGoalRoutes } from '../session-goal/routes.js';

export function registerSessionInteractionRoutes(app: Pick<Router, 'get' | 'post' | 'put' | 'delete'>): void {
  registerClaudeRecoveryRoutes(app);
  registerSessionGoalRoutes(app);
}
