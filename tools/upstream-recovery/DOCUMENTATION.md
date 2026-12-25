# Upstream recovery

## Ownership

This module keeps `j2k/current` on the newest stable upstream release without
the owner. It creates one neutral recovery branch per upstream/source
identity, starts an OpenCode worker on bee2 that rebases the fork's patch
series and resolves conflicts, watches the PR checks, and when the required
check is green on a head that contains the upstream release it promotes that
head to `j2k/current` itself. The push starts J2K Validate, whose success
starts J2K Release. A recovery or release that stays stuck is handed to an
escalation agent session with authority to finish it.

A systemd user timer on bee2 runs `reconcile.mjs tick` directly every hour,
and each admitted session gets a one-shot deadline timer. GitHub Actions
checks the public heartbeat once a day, independently of bee2. These are
not OpenChamber scheduled tasks and do not appear in that list: see
`systemctl --user list-timers` on bee2 and `.github/workflows/`.

`state.json` under the configured encrypted state directory owns worker IDs,
attempts, phases and escalations. GitHub refs and exact-head PR checks own
integration and validation facts. The worker session owns conflict
resolution. The reconciler owns integration. Release workflows publish only
validated maintained HEAD, after integration.

### Why there is no approval step

Until 2026-12-10 a green recovery stopped at `awaiting-owner-approval`. The
only request was a GitHub issue, there was no way to answer it, and the
worker sessions ran in a directory outside every OpenChamber project, told
to stop instead of asking. Upstream v2.8.1, v2.8.2, v2.9.0 and v2.9.1 each
produced a green recovery PR that nobody integrated, and the deployed fork
stayed on v2.8.0 for two weeks. The owner's decision: nothing in this
pipeline waits for him. The required CI check is the gate. A session that
meets a decision only the owner can make asks him with the question tool in
OpenChamber, where its session is listed with the `openchamber` project.

## Invariants

- Recovery branches begin `recovery/upstream-`. Validation runs on pushes
  matching `recovery/upstream-*`, independently of PR mergeability: GitHub
  does not run pull-request validation for conflicting PRs. These runs retain
  read-only permissions; release publication remains limited to `j2k/current`.
  Workers publish only their
  branch and a PR targeting `j2k/current`.
- Discovery considers only tags fetched from upstream into `refs/tags/upstream/`.
  The newest stable tag must be an ancestor of upstream `main`. Fork-only
  tags, prereleases and tags on unmerged branches cannot nominate a release.
  The worker receives exact upstream and previous-base commit IDs.
- Integration is automatic and has one gate: the required check
  `Typecheck, lint, test, build, and smoke` succeeded on the current PR head,
  no other check failed, and exact-head verification passed (below). The
  reconciler then pushes that head to `j2k/current` with
  `--force-with-lease=refs/heads/j2k/current:<source commit>`, so a maintained
  branch that moved since the rebase is never overwritten; the next tick sees
  the new source identity and recovers again. The `integrating` phase is
  persisted before the push. A failed push is repeated by the next tick.
- The publication workflow cannot move `j2k/current` to a candidate. Both
  manual and automatic release paths require `j2k/current` and verify its SHA.
- A kernel `flock` serializes ticks, launches and deadline enforcement. Atomic state
  replacement precedes every session create/prompt attempt. Caller-assigned
  IDs and inbox/message reads recover a lost HTTP response without another
  worker. A transport failure preserves those IDs. Pending admission is
  reconciled before failed PR checks can schedule another repair attempt.
- Every attempt has a 2-hour deadline, fixed when its caller-assigned IDs are
  generated and persisted with them. Before the prompt is admitted, a tick
  writes, verifies (`systemd-analyze`) and enables a one-shot user timer
  `j2k-upstream-recovery-deadline-<sessionID>.timer` and reads it back as
  active and enabled. If any step fails, no prompt is sent and the failure
  counts toward the 3 admission failures. Retrying an ambiguous admission
  re-registers the identical deadline; it never extends it. An unconfirmed
  admission past its deadline is never sent late: the attempt counts as a
  stopped worker.
- At the deadline the timer runs `reconcile.mjs deadline` for that session
  only, with no reconciliation tick and no model call. If the exact session is
  still active, the job becomes `blocked` (and is escalated) and the session
  receives OpenCode's `interrupt?resume=false`. The timer is released only
  after the session is inactive; otherwise the unit fails and systemd retries
  it every 5 minutes, at most 4 starts in 2 hours. Its `Persistent=true` stamp
  fires the timer at boot when the deadline passed while bee2 was down.
- Active sessions prevent a competing worker. Ticks also interrupt a worker
  active past 2 hours, as a backstop for failed enforcement. Later ticks
  verify activity again; an interrupt response alone never authorizes a
  competing worker. This time-budget check precedes GitHub reads, including
  closed or merged PR handling. Worktrees remain.
- Scheduling makes no model call. A tick admits a worker (the only model
  use, default `claude-agent`/`opus`) only for an unintegrated identity that
  is due an attempt, and an escalation session for a stuck subject.
  Integrated, validating and waiting states cost no model call.
- A stopped worker without a PR gets at most 3 attempts, at most one per
  tick, and a repair attempt starts no sooner than its predecessor's 2-hour
  deadline, so the attempts span at least 4 hours. Failed CI enters the same
  bounded repair path. Missing CI expires after 2 hours. Session idleness
  never integrates anything: only the green required check does.
  Before promotion, Git fetches the exact recovery branch and maintained
  branch again, verifies both recorded SHAs, and verifies that the pinned
  upstream commit is an ancestor of the checked PR head. A green head that
  fails this is repaired by a worker attempt, never promoted.
- A job that exhausts its attempts, loses its PR, or overruns its budget is
  `blocked`. Nothing waits for the owner: each tick that sees a blocked job,
  or a failed or missing release for the integrated head, escalates it to one
  agent session (`Upstream recovery escalation <tag>` or `Upstream release
  escalation <tag>`) with authority to finish the work, including fixing this
  tool or the workflows. Its IDs are persisted before admission and it gets
  the same 2-hour deadline timer. A subject still stuck 24 hours later is
  escalated again, at most 3 times. A blocked job is still integrated by any
  later tick that finds its PR head green and verified.
- Changed upstream/source identities mark prior work superseded only after
  its session is inactive. A superseded or integrated job is then retired:
  its open PR is closed with a note (the branch is kept) and its worktree is
  removed when clean; a dirty worktree stays. Once the newest release is
  integrated and its release is not failing, the conflict issues J2K Sync
  Upstream filed (`Upstream recovery: j2k/v*`) are closed.
  If an older source identity returns, its retained job becomes `blocked` and
  is escalated. It cannot remain silently superseded.
- Failed reads retain prior state. A corrupt state file stops reconciliation.
  A missing or malformed heartbeat, or one older than 3 hours, fails the
  GitHub watchdog and opens or updates one attention issue.
- The watchdog also surfaces blocked jobs and missing or failed release
  runs: the last line of defence when escalation has not cleared them. Once upstream is integrated, the tick checks
  `release.yml` and `validate.yml` runs for the exact maintained SHA. While
  that SHA's `j2k/current` push validation is queued or running (up to 6
  hours; its jobs time out after 60 minutes), the heartbeat records
  `release.phase: "validating"` and "Not released", with no error, and the
  tick exits 0. After that validation succeeds, J2K Release normally starts
  within seconds, so `release-dispatch-pending` lasts at most 30 minutes.
  A queued or running release run is `releasing`, also with no error, for up
  to 3 hours (a release takes about 45 minutes, so an hourly tick often lands
  inside one). A failed or cancelled release run, a failed or cancelled
  validation, no matching run, or an expired window is an error, and the
  release is escalated. Runs
  for other SHAs, pull-request validations and other branches are ignored. A failed heartbeat write fails the tick; GitHub
  subsequently observes the stale heartbeat.
- Credentials come from bee2 Secret Service inside the HTTP consumer.
  Git operations use the existing GitHub CLI authentication. No secret is
  copied into argv, environment variables, files, or output by these tools.
- Every fork fetch and push names the HTTPS URL, never the cache's `origin`.
  bee2 has no SSH access to GitHub, and on 2026-12-21 an escalation session
  "restored" `origin` in the cache to an SSH URL it had never had, which failed
  every tick for four days. Worker and escalation prompts forbid changing a
  remote's URL.
- A failed Git command reports the lines in which Git or SSH states the reason
  (`fatal:`, `error:`, `remote:`, `Permission denied`), at most 300
  characters, with URL credentials and GitHub tokens redacted. Other output is
  dropped because the heartbeat is a public issue.

Worker scope relies on task instructions and the CI gate. Workers retain
unrestricted tools and credentials available to the existing agent runtime;
the branch instruction is not a permission sandbox. The release workflow
separately rejects candidate publication and cannot promote a candidate into
`j2k/current`; only the reconciler's leased push (or an escalation session)
does that.

## Linux credential mechanism

The installed adapter loads keytar 7.9.0 from
`/srv/opencode-data/jkorzekwa/app-dependencies/keytar/node_modules/keytar`.
Its Linux native module links `libsecret-1.so.0`; its imported symbols include
`secret_password_lookup_sync` and `secret_service_search_sync`. Thus keytar
uses the Linux Secret Service through libsecret. It does not route this
consumer through macOS Keychain or a separate plaintext store.

The agent-config ADR 002 specifies GNOME Keyring's D-Bus Secret Service with
libsecret and native keytar 7.9.0 compatibility. Its consumer inventory lists
the same in-process credential mechanism for `bee2-goal`. Module version,
native linkage and imported symbols were inspected without retrieving a
credential. `readPassword` retrieves only when making an authenticated
request, keeps the value in-process and bounds lookup time.

## Deployment and verification

Source changes do not install or enable the timer: the unit runs
`reconcile.mjs` from a checkout on bee2, so a merged change takes effect when
that checkout is updated and `schedule.mjs install` is rerun. Installing
enables hourly checks, recovery branch/PR writes, model usage for actionable
recovery, and automatic integration into `j2k/current`.

The installing session performs these steps. These are maintainer
instructions, not a request for the owner to carry out a sequence.

1. Use a persistent, clean, reviewed checkout of the merged `j2k/current` on
   bee2 under the encrypted state root. The unit runs `reconcile.mjs` from
   that checkout, so keep it in place while the timer is enabled; reinstall
   after moving or updating it. Verify Node, Git, `gh`, `flock`,
   `systemd-analyze`, existing GitHub authentication, OpenCode on loopback
   4097 and the user manager (`systemctl --user list-timers`).
2. Write a non-secret configuration file in encrypted state storage:

   ```json
   {
     "stateDirectory": "/srv/opencode-data/jkorzekwa/opencode/state/upstream-recovery",
     "model": { "providerID": "claude-agent", "id": "opus" },
     "projectRepository": "/srv/opencode-data/jkorzekwa/opencode/managed/opm-home/openchamber"
   }
   ```

   `projectRepository` is the checkout of the OpenChamber project. Worker
   worktrees are linked to it and escalation sessions start in it, so their
   sessions are listed with that project in OpenChamber instead of under an
   unlisted directory. Without it, worktrees hang off the discovery cache.

   `model` defaults to that value. Confirm the installed OpenCode server lists
   it before enabling. Optionally add `"referenceRepository"`, the absolute
   path of a local clone (on bee2, the primary checkout under
   `managed/opm-home/openchamber`), to speed up a cold bootstrap.
3. Run the isolated regressions:

   ```sh
   node --test tools/upstream-recovery/recovery.test.mjs
   ```

   They exercise real HTTP admission against a synthetic OpenCode contract,
   model-call counts, automatic integration through a real leased push,
   escalation, deadline registration before admission and
   enforcement without a tick, real `systemd-analyze` unit and calendar
   checks in a private directory, and refusal to replace foreign units. They do not spend provider
   tokens, write GitHub or touch the user manager.
4. Preview and verify the exact units without installing them:

   ```sh
   node tools/upstream-recovery/schedule.mjs preview /absolute/recovery-config.json
   node tools/upstream-recovery/schedule.mjs verify /absolute/recovery-config.json
   ```

   `verify` runs `systemd-analyze --user verify` on the rendered
   `j2k-upstream-recovery.service` and `.timer`, and on a sample deadline
   unit pair, in a private directory and fails on any diagnostic. It also prints the next two calendar elapses.
5. With activation authorized, install and read back:

   ```sh
   node tools/upstream-recovery/schedule.mjs install /absolute/recovery-config.json
   node tools/upstream-recovery/schedule.mjs status /absolute/recovery-config.json
   ```

   `install` refuses a checkout with uncommitted recovery sources and any
   existing unit file of the same name it did not generate. It writes the two
   units to `/home/jkorzekwa/.config/systemd/user`, reloads the user manager
   and enables the timer. It reports the source commit, changed files and
   timer state. Verify `UnitFileState=enabled`, `ActiveState=active`, and
   `NextElapseUSecRealtime` at the next full hour.
   For an immediate check, run the service once with
   `systemctl --user start j2k-upstream-recovery.service`; it holds the same
   lock as the timer. Inspect `journalctl --user -u j2k-upstream-recovery`,
   `state.json` and the heartbeat issue.
6. When a worker is admitted, `status` lists its deadline timer; confirm its
   `NextElapseUSecRealtime` with
   `systemctl --user show j2k-upstream-recovery-deadline-<sessionID>.timer`
   equals the job's `deadlineAt` in `state.json`. Inspect the recorded
   session and neutral branch PR. Verify that the next tick does not launch a second worker,
   required checks appear, and that the tick after they pass moves
   `j2k/current` to the PR head and reports the job `integrated`.
7. Dispatch `J2K Recovery Watchdog` once and inspect its issue permissions.
   Historical recovery workflows had issue-permission failures; a failure
   to create an issue must remain a failed Actions run, never a green monitor.
   Verify owner notifications for failed workflow runs and the attention issue.

The units carry only paths: the existing service HOME/XDG roots from
`/etc/bee2/opencode.env` and user bus `unix:path=/run/user/1000/bus`. The
reconciler reads the OpenCode password from Secret Service in-process when it
admits or inspects a worker; `gh` uses its existing credential store.

Disable with `schedule.mjs disable /absolute/recovery-config.json`. This
prevents future ticks and preserves unit files, state, active workers and
their deadline timers, which still enforce the 2-hour budget.
Inspect the recorded session before stopping any worker. The watchdog then
reports the stale heartbeat until deployment is restored or the owner also
disables that workflow. Re-enabling with `install` resumes the same state.

The outer tick wrapper has a 10-minute child timeout, inside the unit's
15-minute start timeout. A timeout or spawn failure logs a sanitized OS error
code and signal and exits nonzero. It does not write shared state or a fresh
heartbeat outside the kernel lock. The independent watchdog observes the
stale heartbeat according to the detection bounds below.

An exhausted retry is escalated automatically. To restart a job by hand,
disable the timer, confirm no worker is active, back up `state.json`, set
that job's phase to `retry` and attempts to `0`, then re-enable.

## Why a systemd timer runs the reconciler, not an OpenChamber scheduled task

A scheduled task starts an agent session for every occurrence, so each check
spent a model turn only to run one command. A user timer runs the same
command with no model, its own journal and `Persistent=true` catch-up after
downtime. State transitions, leases and dispatch identity stay in
deterministic code, so a conversational response cannot mark recovery
complete, and the model is spent only on the worker that does the repair.

## Why a per-attempt deadline timer

The worker prompt's 90 minutes is an instruction, not enforcement. A
one-shot timer per attempt costs one deterministic check per admitted session
and acts on that exact session. It is a unit file rather than a transient
`systemd-run` timer, so it survives a reboot. Registration precedes admission
so no worker or escalation session exists without its deadline.

## Why hourly ticks

The tick was daily while every integration waited for the owner anyway. With
automatic integration the tick is the latency: a daily tick would integrate a
green recovery the next day and release it a day after upstream. An hourly
tick costs a few seconds and no model call, and brings a new upstream release
to `j2k/current` within about an hour of its checks passing.

## Why one attempt per tick, spaced by the deadline

A tick admits at most one attempt and a repair attempt waits for its
predecessor's 2-hour deadline. Without the spacing, hourly ticks would spend
all 3 attempts within a short provider outage.

## Why the watchdog allows 3 hours

The tick runs hourly, so a heartbeat older than 3 hours means at least two
consecutive ticks failed or never ran. The watchdog itself runs once a day to
keep the fork's Actions usage low, so a stopped tick can go unnoticed for about
a day.

## Why recovery branches have a separate prefix

The old candidate path could validate `j2k/v*` and then force-update the
maintained branch in publication. Neutral branches plus the maintained-only
release contract let CI prepare evidence without integrating it.

## Automatic integration

The recovery PR is the record of a rebased patch series. Integration
preserves the upstream tag's ancestry: the reconciler promotes the checked
neutral-branch commit with an explicit
`--force-with-lease=refs/heads/j2k/current:<source commit>` ref update, never
a squash or merge commit, which would lose that ancestry and strand the next
sync. GitHub then shows the PR as merged. The lease makes the push safe to
repeat and refuses to overwrite fork work merged after the rebase began; that
case produces a new source identity and a new recovery.

An escalation session integrates the same way after re-reading both refs.
Deployment to bee2 is not part of this module: the bee2 updater picks up the
published fork release.

## Cold bootstrap of the discovery cache

Discovery keeps a Git cache at `<stateDirectory>/repository`. When it is
missing, the tick clones it within a 300-second budget. With both
120-second fetches that leaves 60 seconds for discovery and the heartbeat;
the 10-minute locked-tick timeout is the actual overall bound, and the budget
does not guarantee every step fits within it. A full
cold clone of the fork took 552 seconds on bee2 and could not finish within
the 120-second command limit.

1. With `referenceRepository` set and present, it clones with
   `--reference <path> --dissociate` (at most 90 seconds). Objects are copied,
   so the cache never depends on the reference afterwards.
2. Otherwise, or if that fails, it clones with `--filter=blob:none` (16
   seconds on bee2). All commits and trees are downloaded, so tag selection,
   ancestry and integration checks are exact. Blobs are fetched from `origin`
   on demand when a worker worktree checks out files. A shallow clone is not
   used because ancestry checks would be wrong.

Each tick clones into a new `repository.bootstrap-XXXXXX` directory that it
creates, renames the clone into place only when complete, and removes only
that directory. It never removes other paths: a pre-existing
`repository.bootstrap*` directory, or a reference stored there, is left
alone. A tick killed by SIGKILL (for example at the 10-minute timeout) can
leave its `repository.bootstrap-XXXXXX` directory behind; inspect it, and
delete it only after confirming no tick is running and it holds no owner
data. A non-Git `repository` directory is never cleared: the tick fails and
names it. When every attempt fails, the heartbeat error names each attempt's
failure (`timed out after Ns` or `failed (status N): <reason>`) and the next action:
seed the cache with
`git clone --no-checkout --filter=blob:none https://github.com/jameskorzekwa/openchamber.git <stateDirectory>/repository`,
then rerun the tick.

## Limitations

The timer attempts a reconciliation every hour. A successful tick detects
inactive workers, passed and failed checks, so those are acted on up to an
hour after they occur. A worker's own deadline timer
interrupts it at 2 hours. If enforcement exhausts its retries (for example,
OpenCode is down), its units remain listed by `status`, and the next tick
interrupts the still-active worker as a backstop. Catch-up after a reboot
relies on the stamp systemd writes when a persistent timer starts; no reboot
was exercised. Enforcement waits up to 12 minutes for the lock; a tick that
starts while enforcement holds it is skipped, as with any concurrent tick, and
the watchdog reports the older heartbeat if no later tick succeeds. The
GitHub watchdog treats a heartbeat older than 3 hours as stale. Detection
can take until the next successful watchdog run, and GitHub schedule delays
can extend that interval.

Provider or API outages can stop workers. A bee2 outage stops reconciliation;
a GitHub outage or disabled Actions can stop both heartbeat publication and
alerts. Simultaneous outages can prevent notifications entirely. Delivery to
the owner's devices also depends on GitHub notification settings. These
bounds describe scheduled attempts, not guaranteed completion or delivery.

A release failure after integration is escalated to an agent session; the
deterministic code itself does not repair signing infrastructure or republish
artifacts. Superseded branches are kept; clean worktrees are removed.
Automatic integration trusts the required CI check: a regression that CI
does not catch reaches `j2k/current` and the next release.

OpenCode HTTP shapes were checked against bee2's installed 2.3.0 OpenAPI
document. Units were checked with bee2's systemd 259 `systemd-analyze`.
Installation and actual GitHub alert delivery require separate activation
evidence.

The live worker adapter also admitted a synthetic, tool-free probe on bee2
using `openai/gpt-6-astra`. Session
`ses_0743e316d3931477ad4d6f3a123b4bc3` completed with `RECOVERY_SMOKE_OK` and
an empty changed-file snapshot. This verifies authenticated session creation,
prompt admission and a provider completion through the actual adapter.
It does not verify autonomous conflict resolution, PR publication or scheduler
activation. The default worker model `claude-agent`/`opus` has not been
probed through this adapter; that belongs to deployment evidence.
