#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { advanceJob, escalate, identityKey, loadState, newJob, releasePhase, saveState } from './state.mjs';
import {
  closeSyncIssues, command, createOpenCode, discover, escalationPrompt, gh, integrateCandidate, prepareWorktree,
  publishHeartbeat, pullRequest, releaseRuns, retireJob, secretPassword, verifyCandidate,
} from './bee2.mjs';
import { configuration, registerDeadline, releaseDeadline } from './schedule.mjs';

export async function reconcile(config, ports) {
  const file = join(config.stateDirectory, 'state.json');
  const state = loadState(file);
  const persist = () => saveState(file, state);
  const now = ports.now();
  state.checkedAt = now;
  delete state.error;
  delete state.release;
  const budget = { now, maxRunMs: 2 * 60 * 60_000 };
  for (const entry of state.escalations ?? []) entry.open = false;
  try {
    const identity = await ports.discover();
    state.current = {
      tag: identity.tag, sourceCommit: identity.sourceCommit,
      upstreamCommit: identity.upstreamCommit, integrated: identity.integrated,
    };
    const key = identityKey(identity);
    // A changed source cannot steal an active worker's branch. An older job
    // is superseded only once its session is inactive, then retired below.
    for (const job of state.jobs) {
      if (job.key === key || ['superseded', 'integrated'].includes(job.phase)) continue;
      if (job.sessionID && await ports.active(job.sessionID)) {
        if (now - job.startedAt > 2 * 60 * 60_000) {
          job.phase = 'blocked';
          job.reason = 'Superseded worker exceeded its time budget; interrupt requested.';
          persist();
          await ports.stop(job.sessionID);
        }
        state.error = `Previous recovery ${job.key} remains active; new source ${key} waits.`;
        persist();
        await ports.publish(state);
        return state;
      }
      job.phase = 'superseded';
      job.reason = `Source changed. Replacement identity ${key}.`;
    }
    if (identity.integrated) {
      for (const job of state.jobs.filter((entry) => entry.upstreamCommit === identity.upstreamCommit)) job.phase = 'integrated';
      const { phase, url, reason, error } = releasePhase(identity.sourceCommit, await ports.release(identity.sourceCommit), now);
      state.release = { sourceCommit: identity.sourceCommit, phase, url: url ?? null, reason: reason ?? null };
      if (error) {
        state.error = error;
        await escalate(state, {
          key: `release:${identity.sourceCommit}`, kind: 'release', open: true, tag: identity.tag,
          sourceCommit: identity.sourceCommit, reason: error, url: url ?? null,
        }, { ...ports, persist }, budget);
      } else if (state.settledTag !== identity.tag) {
        await ports.settle();
        state.settledTag = identity.tag;
      }
    } else {
      let job = state.jobs.find((entry) => entry.key === key);
      if (!job) {
        job = newJob(identity, now);
        state.jobs.push(job);
        persist();
      } else if (['superseded', 'integrated'].includes(job.phase)) {
        job.phase = 'blocked';
        job.reason = 'A previous recovery identity was restored; its earlier branch and PR must be reconciled.';
      }
      await advanceJob(job, { ...ports, persist }, { ...budget, maxAttempts: 3 });
      if (job.phase === 'blocked') {
        await escalate(state, {
          key: `recovery:${job.key}`, kind: 'recovery', open: true, jobKey: job.key, tag: job.tag,
          sourceCommit: job.sourceCommit, upstreamCommit: job.upstreamCommit, branch: job.branch,
          pr: job.pr ?? null, workerSessionID: job.sessionID ?? null, reason: job.reason,
        }, { ...ports, persist }, budget);
      }
    }
    // Jobs that are over: close a superseded PR, drop a clean worktree. A
    // failure here is retried next tick and never fails the reconciliation.
    for (const job of state.jobs) {
      if (!['superseded', 'integrated'].includes(job.phase) || job.retiredAt) continue;
      if (job.sessionID && await ports.active(job.sessionID)) continue;
      try {
        await ports.retire(job);
        job.retiredAt = now;
        delete job.retireError;
      } catch (error) { job.retireError = error.message; }
    }
  } catch (error) {
    // Do not change dispatch IDs after ambiguous API failures. The next tick
    // inspects the persisted session and inbox before trying admission again.
    state.error = error.message;
  }
  persist();
  await ports.publish(state);
  return state;
}

// Runs from one attempt's deadline timer, without a reconciliation tick.
// Interrupts exactly that session if it is still active at its deadline, and
// releases the timer only once the session is inactive. A failure throws so
// systemd's bounded restart tries again.
export async function enforceDeadline(config, sessionID, deadlineAt, ports) {
  if (!Number.isSafeInteger(deadlineAt)) throw new Error('Deadline must be an integer timestamp');
  if (ports.now() < deadlineAt) return 'not-due';
  if (await ports.active(sessionID)) {
    const file = join(config.stateDirectory, 'state.json');
    const state = loadState(file);
    // An escalation session has no job: it is only interrupted.
    const job = state.jobs.find((entry) => entry.sessionID === sessionID);
    if (job && job.phase !== 'blocked') {
      job.phase = 'blocked';
      job.reason = 'Worker reached its 2-hour deadline and was interrupted.';
      saveState(file, state);
    }
    await ports.stop(sessionID);
    if (await ports.active(sessionID)) throw new Error(`Session ${sessionID} is still active after interrupt`);
  }
  await ports.release(sessionID);
  return 'enforced';
}

// The tick's discovery port: the configured local reference speeds up a cold
// bootstrap of the cache.
export function discoveryPort(config, run = command) {
  return () => discover(config.stateDirectory, run, { reference: config.referenceRepository });
}

export function lockedTickResult(child, report = console.error) {
  if (child.error || child.status === null) {
    const code = ['ETIMEDOUT', 'ENOENT', 'EACCES'].includes(child.error?.code) ? child.error.code : 'SPAWN_FAILED';
    const signal = ['SIGTERM', 'SIGKILL', 'SIGINT'].includes(child.signal) ? child.signal : 'none';
    report(`Recovery tick wrapper failed: ${code}; signal ${signal}. Shared state and heartbeat were not updated by the wrapper; the watchdog can detect a stale heartbeat on its next successful run.`);
    return 1;
  }
  return child.status === 75 ? 0 : child.status;
}

async function main() {
  const [mode, configFile] = process.argv.slice(2);
  if (!['tick', 'locked-tick', 'deadline', 'locked-deadline'].includes(mode) || !configFile) {
    throw new Error('Usage: node reconcile.mjs tick <config.json> | deadline <config.json> <sessionID> <deadlineAt>');
  }
  const config = configuration(configFile);
  mkdirSync(config.stateDirectory, { recursive: true, mode: 0o700 });
  const lock = join(config.stateDirectory, 'reconcile.lock');
  const self = fileURLToPath(import.meta.url);
  if (mode === 'deadline') {
    // Waits out a running tick (bounded at 10 minutes); a lock timeout fails
    // the unit so its bounded restart retries.
    const child = spawnSync('flock', ['--no-fork', '--wait', '720', lock, process.execPath, self, 'locked-deadline',
      resolve(configFile), ...process.argv.slice(4)], { stdio: 'inherit', timeout: 13 * 60_000 });
    process.exitCode = lockedTickResult(child);
    return;
  }
  if (mode === 'locked-deadline') {
    const [sessionID, deadlineAt] = process.argv.slice(4);
    const api = createOpenCode({ password: secretPassword() });
    const outcome = await enforceDeadline(config, sessionID, Number(deadlineAt), {
      now: Date.now, active: api.active, stop: api.stop, release: releaseDeadline,
    });
    console.log(JSON.stringify({ sessionID, outcome }));
    return;
  }
  if (mode === 'tick') {
    // Kernel-owned lock releases on exit/crash. A skipped concurrent tick does
    // not replace the last successful heartbeat with an optimistic success.
    const child = spawnSync('flock', ['--no-fork', '--nonblock', '--conflict-exit-code', '75',
      lock, process.execPath, self, 'locked-tick', resolve(configFile)], { stdio: 'inherit', timeout: 10 * 60_000 });
    process.exitCode = lockedTickResult(child);
    return;
  }
  if (gh('api', '--hostname', 'github.com', 'user').login !== 'jameskorzekwa') throw new Error('Recovery requires the existing jameskorzekwa GitHub identity');
  const api = createOpenCode({ password: secretPassword() });
  const state = await reconcile(config, {
    now: Date.now,
    discover: discoveryPort(config),
    active: api.active,
    stop: api.stop,
    pullRequest,
    verifyHead: (job, pr) => verifyCandidate(config.stateDirectory, job, pr),
    registerDeadline: (job) => registerDeadline(resolve(configFile), job),
    launch: (job) => api.launch(job, prepareWorktree(config.stateDirectory, job, config.projectRepository), config.model),
    integrate: (job, pr) => integrateCandidate(config.stateDirectory, job, pr),
    escalate: (entry) => api.launch(entry, config.projectRepository ?? config.stateDirectory, config.model, {
      title: `Upstream ${entry.kind} escalation ${entry.tag}`, text: escalationPrompt(entry, config.stateDirectory),
    }),
    retire: (job) => retireJob(config.stateDirectory, job),
    settle: () => closeSyncIssues(),
    release: (sha) => releaseRuns(sha),
    publish: publishHeartbeat,
  });
  console.log(JSON.stringify({ checkedAt: state.checkedAt, error: state.error || null, jobs: state.jobs.map(({ key, phase }) => ({ key, phase })) }));
  if (state.error) process.exitCode = 1;
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main().catch(() => {
    // Child process errors can include credential helpers' output. Keep those
    // out of public reports and logs; HTTP adapter errors contain status only.
    console.error('Recovery tick failed. Inspect state.json and local service health.');
    process.exitCode = 1;
  });
}
