import fs from 'node:fs';
import path from 'node:path';

type Receipt = {
  probeSessionID: string;
  continuationMessageID: string;
  failedIdleMessageID: string;
  failedUserMessageID: string;
};
export type RecoveryStatus = {
  status: 'repairing' | 'awaiting-owner' | 'review' | 'continued' | 'unknown';
  repairSessionID: string | null;
  receipt: Receipt | null;
};
const sessionID = (x: unknown): x is string => typeof x === 'string' && /^ses_[A-Za-z0-9]+$/.test(x);
const messageID = (x: unknown): x is string => typeof x === 'string' && /^msg_[A-Za-z0-9]+$/.test(x);
const incidentID = (x: unknown): x is string => typeof x === 'string' && /^inc_[a-f0-9]+$/.test(x);
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const statuses = new Set(['repairing', 'awaiting-owner', 'review', 'continued']);
const root = () => process.env.OPENCHAMBER_CLAUDE_RECOVERY_DIR
  ?? (process.env.XDG_STATE_HOME ? path.join(process.env.XDG_STATE_HOME, 'claude-auth-recovery') : '');
type Envelope = { schema?: unknown; enabled?: unknown; sessions?: unknown; incidentID?: unknown };
const read = (file: string): Envelope | null => {
  const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  return record(value) ? {
    schema: value.schema, enabled: value.enabled, sessions: value.sessions, incidentID: value.incidentID,
  } : null;
};

export function recoveryStatus(id: string): RecoveryStatus | null {
  const dir = root();
  if (!dir || !sessionID(id)) return null;
  let enabled: Envelope | null;
  try { enabled = read(path.join(dir, 'capability.json')); } catch { return null; }
  if (!record(enabled) || enabled.schema !== 1 || enabled.enabled !== true) return null;
  const hold = path.join(dir, 'holds', `${id}.json`);
  let snapshot: Envelope | null;
  try { snapshot = read(path.join(dir, 'public.json')); }
  catch { return fs.existsSync(hold) ? { status: 'unknown', repairSessionID: null, receipt: null } : null; }
  if (!record(snapshot) || snapshot.schema !== 1 || snapshot.enabled !== true
    || !Array.isArray(snapshot.sessions) || !incidentID(snapshot.incidentID)) {
    return fs.existsSync(hold) ? { status: 'unknown', repairSessionID: null, receipt: null } : null;
  }
  const item = snapshot.sessions.find((entry) => record(entry) && entry.sessionID === id);
  if (!record(item) || !statuses.has(String(item.status))) {
    return fs.existsSync(hold) ? { status: 'unknown', repairSessionID: null, receipt: null } : null;
  }
  const repairSessionID = sessionID(item.repairSessionID) ? item.repairSessionID : null;
  if (item.status === 'continued') {
    if (fs.existsSync(hold)) return { status: 'unknown', repairSessionID, receipt: null };
    const r = item.receipt;
    if (!record(r) || !sessionID(r.probeSessionID) || !messageID(r.continuationMessageID)
      || !messageID(r.failedIdleMessageID) || !messageID(r.failedUserMessageID)) {
      return { status: 'unknown', repairSessionID, receipt: null };
    }
    return { status: 'continued', repairSessionID, receipt: {
      probeSessionID: r.probeSessionID,
      continuationMessageID: r.continuationMessageID,
      failedIdleMessageID: r.failedIdleMessageID,
      failedUserMessageID: r.failedUserMessageID,
    } };
  }
  if (!fs.existsSync(hold) && item.status !== 'review') return null;
  if (item.status === 'repairing' || item.status === 'awaiting-owner' || item.status === 'review') {
    return { status: item.status, repairSessionID, receipt: null };
  }
  return { status: 'unknown', repairSessionID, receipt: null };
}

export const recoveryHolds = (id: string) => {
  const status = recoveryStatus(id)?.status;
  return status === 'repairing' || status === 'awaiting-owner' || status === 'review' || status === 'unknown';
};
