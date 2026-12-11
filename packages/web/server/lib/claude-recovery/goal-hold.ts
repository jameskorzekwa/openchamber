import type { RecoveryStatus } from './status.js';

export async function recoveryDefersGoalError(
  recovery: RecoveryStatus | null,
  readLatestMessageID: () => Promise<string | null>,
): Promise<boolean> {
  if (!recovery) return false;
  if (recovery.status !== 'continued') return true;
  if (!recovery.receipt) return true;
  const latest = await readLatestMessageID();
  return latest === null || latest === recovery.receipt.failedIdleMessageID;
}
