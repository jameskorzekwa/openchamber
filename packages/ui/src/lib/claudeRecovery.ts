import { runtimeFetch } from '@/lib/runtime-fetch';

export type ClaudeRecovery = {
  status: 'repairing' | 'awaiting-owner' | 'review' | 'continued' | 'unknown';
  repairSessionID: string | null;
  receipt: { continuationMessageID: string; failedIdleMessageID: string } | null;
};
const statuses = new Set(['repairing', 'awaiting-owner', 'review', 'continued', 'unknown']);

export async function readClaudeRecovery(sessionId: string): Promise<ClaudeRecovery | null> {
  if (!/^ses_[A-Za-z0-9]+$/.test(sessionId)) return null;
  try {
    const response = await runtimeFetch(`/api/claude-recovery/sessions/${encodeURIComponent(sessionId)}`);
    if (!response.ok) return null;
    const item = (await response.json())?.recovery;
    if (!item || !statuses.has(item.status)) return null;
    return { status: item.status,
      repairSessionID: /^ses_[A-Za-z0-9]+$/.test(item.repairSessionID ?? '') ? item.repairSessionID : null,
      receipt: item.receipt ?? null };
  } catch {
    return null;
  }
}

export const isClaudeRecoveryHeld = (item: ClaudeRecovery | null): item is ClaudeRecovery =>
  item !== null && item.status !== 'continued';
