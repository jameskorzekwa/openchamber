import React from 'react';
import { readClaudeRecovery, type ClaudeRecovery } from '@/lib/claudeRecovery';
import { useDurationTickerNow } from './useDurationTicker';

export function useClaudeRecovery(sessionId: string | null): ClaudeRecovery | null {
  const now = useDurationTickerNow(Boolean(sessionId));
  const refreshStep = Math.floor(now / 3_000);
  const [current, setCurrent] = React.useState<ClaudeRecovery | null>(null);
  React.useEffect(() => {
    if (!sessionId) { setCurrent(null); return undefined; }
    let active = true;
    void readClaudeRecovery(sessionId).then((result) => {
      if (active) setCurrent(result);
    });
    return () => { active = false; };
  }, [sessionId, refreshStep]);
  return current;
}
