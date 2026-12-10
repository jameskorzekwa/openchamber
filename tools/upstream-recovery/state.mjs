import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const identityKey = ({ upstreamCommit, sourceCommit }) =>
  createHash('sha256').update(`${upstreamCommit}:${sourceCommit}`).digest('hex').slice(0, 20);

export function loadState(file) {
  try {
    const state = JSON.parse(readFileSync(file, 'utf8'));
    if (state.schema !== 1 || !Array.isArray(state.jobs)) throw new Error('Unsupported recovery state');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { schema: 1, jobs: [] };
    throw error;
  }
}

export function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  const descriptor = openSync(temporary, 'w', 0o600);
  try {
    writeFileSync(descriptor, `${JSON.stringify(state, null, 2)}\n`);
    fsyncSync(descriptor);
  } finally { closeSync(descriptor); }
  renameSync(temporary, file);
  const directory = openSync(dirname(file), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

export function newJob(identity, now) {
  const key = identityKey(identity);
  return {
    ...identity, key, branch: `recovery/upstream-${identity.tag}-${key}`,
    phase: 'retry', attempts: 0, createdAt: now,
  };
}

// The deadline belongs to the attempt's caller-assigned IDs: it is fixed here
// and persisted with them, so a retried admission keeps the same deadline.
export function prepareAttempt(job, now, maxRunMs) {
  job.attempts += 1;
  job.sessionID = `ses_${randomBytes(16).toString('hex')}`;
  job.messageID = `msg_${randomBytes(16).toString('hex')}`;
  job.startedAt = now;
  job.deadlineAt = now + maxRunMs;
  job.phase = 'dispatching';
}

// A tick admits at most one attempt, and a repair attempt starts no sooner
// than its predecessor's deadline, so the attempt cap spans hours and a short
// provider outage cannot exhaust it. An exhausted job is `blocked`, which the
// reconciler escalates to an agent session; no state waits for the owner.
export function retry(job, reason, maxAttempts) {
  job.reason = reason;
  job.phase = job.attempts >= maxAttempts ? 'blocked' : 'retry';
}

// A successful session is not evidence of a successful recovery. Only GitHub
// checks for the current PR head can make a job eligible for integration.
export function checkPhase(checks) {
  if (!checks.length) return 'pending';
  if (checks.some((check) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STALE'].includes(check.conclusion || check.state))) return 'failed';
  if (checks.some((check) => check.status !== 'COMPLETED' && check.state !== 'SUCCESS')) return 'pending';
  if (!checks.some((check) => check.name === 'Typecheck, lint, test, build, and smoke' && check.conclusion === 'SUCCESS')) return 'pending';
  return checks.every((check) => ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(check.conclusion || check.state)) ? 'passed' : 'failed';
}

async function dispatchAttempt(job, ports, maxAttempts) {
  try {
    // Fail closed: no prompt is admitted unless the attempt's deadline timer
    // is registered, independently of the next tick.
    await ports.registerDeadline(job);
    await ports.launch(job);
    job.phase = 'running';
    delete job.dispatchFailures;
  } catch (error) {
    job.dispatchFailures = (job.dispatchFailures || 0) + 1;
    if (job.dispatchFailures >= maxAttempts) {
      job.phase = 'blocked';
      job.reason = 'Worker admission failed repeatedly.';
    }
    throw error;
  }
}

// Promotes the verified green head to the maintained branch. The phase is
// persisted first: if the push outcome is lost, the next tick either finds
// upstream integrated or repeats the same leased push.
async function integrate(job, pr, ports, now) {
  job.pr = pr.url;
  job.head = pr.headRefOid;
  job.phase = 'integrating';
  job.reason = 'Checks passed for the verified head. Promoting it to j2k/current.';
  await ports.persist();
  await ports.integrate(job, pr);
  job.phase = 'integrated';
  job.integratedAt = now;
  job.reason = 'Checks passed; integrated automatically.';
}

export const ESCALATION_RETRY_MS = 24 * 60 * 60_000;
export const MAX_ESCALATIONS = 3;

// One agent session per stuck subject (a blocked recovery or a failed
// release), with authority to finish the work. Caller-assigned IDs are
// persisted before admission and its deadline timer is registered first, as
// for a worker. A subject still stuck a day later is escalated again, at most
// MAX_ESCALATIONS times; after that only the GitHub watchdog alert remains.
export async function escalate(state, subject, ports, { now, maxRunMs }) {
  state.escalations ??= [];
  let entry = state.escalations.find((item) => item.key === subject.key);
  if (!entry) {
    entry = { ...subject, attempts: 0, phase: 'due' };
    state.escalations.push(entry);
  }
  Object.assign(entry, subject);
  if (entry.phase !== 'dispatching') {
    const waiting = entry.phase !== 'due' && now - entry.startedAt < ESCALATION_RETRY_MS;
    if (waiting || entry.attempts >= MAX_ESCALATIONS) return entry;
    if (entry.sessionID && await ports.active(entry.sessionID)) return entry;
    entry.attempts += 1;
    entry.sessionID = `ses_${randomBytes(16).toString('hex')}`;
    entry.messageID = `msg_${randomBytes(16).toString('hex')}`;
    entry.startedAt = now;
    entry.deadlineAt = now + maxRunMs;
    entry.phase = 'dispatching';
    await ports.persist();
  } else if (now >= entry.deadlineAt) {
    // Never admitted late; the next escalation is due a day after this one.
    entry.phase = 'expired';
    return entry;
  }
  await ports.registerDeadline(entry);
  await ports.escalate(entry);
  entry.phase = 'admitted';
  return entry;
}

export async function advanceJob(job, ports, options) {
  const { now, maxAttempts, maxRunMs } = options;
  // Worker lifetime is independent of GitHub availability and PR state.
  const active = job.sessionID && await ports.active(job.sessionID);
  if (active) {
    if (now - job.startedAt > maxRunMs) {
      job.phase = 'blocked';
      job.reason = 'Worker exceeded its time budget and was interrupted.';
      await ports.persist();
      await ports.stop(job.sessionID);
    }
    return;
  }
  const pr = await ports.pullRequest(job);
  if (pr?.state === 'MERGED') {
    job.phase = 'blocked';
    job.reason = 'PR merged, but upstream ancestry is not yet present in the maintained branch. Inspect integration.';
    job.pr = pr.url;
    return;
  }
  if (pr?.state === 'CLOSED') {
    job.phase = 'blocked';
    job.reason = 'Recovery PR was closed without integration.';
    return;
  }
  if (job.phase === 'integrated') return;
  if (job.phase === 'blocked') {
    // Whatever unblocks the candidate (the escalation session included), a
    // green verified head is integrated without further ceremony.
    if (pr && checkPhase(pr.statusCheckRollup || []) === 'passed' && await ports.verifyHead(job, pr)) {
      await integrate(job, pr, ports, now);
    }
    return;
  }
  if (job.phase === 'dispatching') {
    // Recover ambiguous admission before the existing failed PR can schedule
    // another attempt and replace the persisted session/message identity.
    // Past its deadline the attempt is over, admitted or not: it must not be
    // admitted late, and the inactive session is treated as a stopped worker.
    if (now < job.deadlineAt) {
      await dispatchAttempt(job, ports, maxAttempts);
      return;
    }
    job.phase = 'running';
  }
  if (pr) {
    job.pr = pr.url;
    if (job.head !== pr.headRefOid) delete job.validationStartedAt;
    job.head = pr.headRefOid;
    const result = checkPhase(pr.statusCheckRollup || []);
    if (result === 'passed') {
      if (await ports.verifyHead(job, pr)) {
        await integrate(job, pr, ports, now);
        return;
      }
      // A green head that lacks the upstream commit, or a maintained branch
      // that moved, is repaired by a worker like any other failed candidate.
      const reason = 'Green PR head lacks the upstream commit or the maintained source moved. Repair the recovery branch.';
      if (job.phase === 'retry') job.reason = reason;
      else retry(job, reason, maxAttempts);
    } else if (result === 'pending') {
      job.phase = 'validating';
      job.validationStartedAt ??= now;
      if (now - job.validationStartedAt > maxRunMs) {
        job.phase = 'blocked';
        job.reason = 'CI is missing or has not completed within the time budget. Inspect the linked PR.';
      }
      return;
    } else if (job.phase !== 'retry') retry(job, 'Recovery PR checks failed', maxAttempts);
  } else if (job.phase === 'running' && now - job.startedAt > 60_000) {
    retry(job, 'Worker stopped without a recovery PR', maxAttempts);
  }
  if (job.phase === 'retry') {
    if (job.attempts > 0 && now < job.deadlineAt) return;
    prepareAttempt(job, now, maxRunMs);
    await ports.persist();
  }
  if (job.phase === 'dispatching') {
    await dispatchAttempt(job, ports, maxAttempts);
  }
}

// J2K Release starts on J2K Validate's workflow_run completion; on 2026-11-23
// it was created 2 seconds after Validate finished. The grace covers delayed
// event delivery only; a longer gap is a missed release, not progress.
export const RELEASE_DISPATCH_GRACE_MS = 30 * 60_000;
// Validate jobs time out after 60 minutes; 6 hours also allows for runner
// queueing. A run still unfinished after that needs attention.
export const VALIDATION_PENDING_LIMIT_MS = 6 * 60 * 60_000;
// Release runs finished in 40 to 50 minutes in November 2026.
export const RELEASE_RUNNING_LIMIT_MS = 3 * 60 * 60_000;
const UNFINISHED = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
const newestFirst = (runs) => [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

// Release state of the integrated maintained SHA. Only runs for that exact
// SHA count, and only the push validation of j2k/current can explain a
// missing release run; a missing, failed or cancelled run stays an error.
export function releasePhase(sha, { releases = [], validations = [] }, now) {
  const release = newestFirst(releases).find((run) => run.headSha === sha && run.conclusion !== 'skipped');
  if (release) {
    if (release.status === 'completed' && release.conclusion === 'success') return { phase: 'released', url: release.url };
    // A release takes about 45 minutes, so an hourly tick often lands inside
    // one. A running release is progress, not a fault, until it overruns.
    const age = now - Date.parse(release.createdAt);
    if (UNFINISHED.includes(release.status) && age >= 0 && age <= RELEASE_RUNNING_LIMIT_MS) {
      return { phase: 'releasing', url: release.url, reason: `Not released yet: J2K Release is ${release.status} for ${sha}.` };
    }
    return { phase: 'attention', url: release.url, error: `Upstream integrated, release requires attention: ${release.url}` };
  }
  const missing = 'Upstream integrated, release requires attention: no release run for current SHA';
  const validation = newestFirst(validations)
    .find((run) => run.headSha === sha && run.event === 'push' && run.headBranch === 'j2k/current');
  if (!validation) return { phase: 'attention', error: `${missing}; no J2K Validate push run for ${sha}` };
  const { url, status, conclusion } = validation;
  if (UNFINISHED.includes(status)) {
    const age = now - Date.parse(validation.createdAt);
    if (age >= 0 && age <= VALIDATION_PENDING_LIMIT_MS) {
      return { phase: 'validating', url, reason: `Not released: J2K Validate is ${status} for ${sha}; J2K Release starts after it succeeds.` };
    }
    return { phase: 'attention', url, error: `${missing}; J2K Validate ${url} is still ${status} after 6 hours` };
  }
  if (status === 'completed' && conclusion === 'success') {
    const age = now - Date.parse(validation.updatedAt);
    if (age >= 0 && age <= RELEASE_DISPATCH_GRACE_MS) {
      return { phase: 'release-dispatch-pending', url, reason: `Not released: J2K Validate succeeded for ${sha}; J2K Release has not started yet.` };
    }
    return { phase: 'attention', url, error: `${missing}; J2K Validate ${url} succeeded but no release run started within 30 minutes` };
  }
  return { phase: 'attention', url, error: `${missing}; J2K Validate ${url} ended ${conclusion || status}` };
}
