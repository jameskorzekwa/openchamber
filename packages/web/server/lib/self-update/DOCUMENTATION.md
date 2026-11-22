# Self-update

## Ownership

This module owns OpenChamber's update checks, release notes, installation and
restart HTTP routes, plus the models metadata and Zen model routes registered
beside them. `../openchamber-update` owns validated channel discovery, archive
verification, durable release selection, restart journals and rollback.
`../changelog` owns release notes; `../package-manager` supplies upstream
non-web update checks and published OpenCode requirements.

## Invariants

- A failed install never leaves the server stopped. The install-and-restart
  scripts (POSIX and Windows) run the restart command after the install
  whatever its result, so a failure brings back the version still installed.
  A failure also leaves `<data dir>/update-install.failed`; the systemd job
  and the in-place container install on Linux leave it too, with their server
  still running. A Windows container gets no mark: Node quotes the one-line
  `cmd.exe /c` argument so the quoted mark path would break. Starting an install deletes the file, and while it exists
  completion polls (`updateStatus=true`) get 503 `UPDATE_INSTALL_FAILED` with
  the running `currentVersion`, so the update dialog says the update failed
  and which version still runs. `openchamber update` likewise starts the
  instances it stopped again before it reports the failure.
- Before the script starts, the server closes through `gracefulShutdown`
  (capped at 15 seconds), which stops the managed OpenCode. A bare
  `process.exit` left that OpenCode running after the server was gone. The
  process exits after the spawn either way, with code 1 if the script could
  not start, so a closed server never stays up without a listener.
- A paired hub may call the update check and the install route
  (`isHubCaller`, the hub's client token). Its check never reports usage, and
  in enterprise mode both answer it 403 `enterprise_mode` while this
  computer's own window still checks and updates. The hub reaches these routes
  through its `node/update-*` aliases (`../nodes/DOCUMENTATION.md`, *Policy*).
- Restarted OpenChamber servers receive the existing UI password through the update child's environment because flags appear in process lists and logs. Batch log text escapes command syntax and percent expansion, and restart commands double literal percent characters so cmd preserves them.
- Web update checks use the validated fork channel. The response carries its
  installation state, and no matching validated release is distinct from being
  current or a failed check. Non-web app checks retain upstream behavior.
- An embedding host can set `selfUpdate: false`. The check reports managed
  ownership, and installation is rejected before starting an update.
- Desktop-managed web hosts delegate to Electron's updater. The native
  host-local restriction remains authoritative; a rejected native restart is
  retained as `DESKTOP_UPDATE_RESTART_FAILED` for completion polls, while
  ordinary availability checks remain usable.
- A target's published `engines.opencode` can block installation with
  `OPENCODE_TOO_OLD`, ahead of restart-manager checks. Missing requirement or
  unreadable running-version evidence retains upstream's non-blocking behavior.
- Web installation requires a supported restart handoff: a foreground systemd
  user service or an explicitly configured supervisor restart-on-exit contract
  (`OPENCHAMBER_UPDATE_RESTART_ON_EXIT`). Windows remains unsupported.
- The installer validates the release before selecting it. Restart preparation
  persists a journal and arms recovery before migrating the systemd service.
  Activation and handoff happen after preparation; failure invokes cancellation
  and rollback through the transaction owner. HTTP 202 means accepted, not
  installed.
- Startup schedules a fallback for a surviving journal. Helpers bind cleanup
  and ownership to the transaction ID, so an old helper cannot consume a new
  transaction. Local attestation and termination routes are owned by
  `../server-frame/core-routes.ts`.
- Detached source helpers explicitly preload the source resolver; installed
  helpers execute emitted JavaScript. `restartHelperArguments` owns that
  distinction, including fallback and systemd launches.

## Routes

- `GET /api/openchamber/enterprise-policy`
- `GET /api/openchamber/update-check`
- `GET /api/openchamber/release-notes?version=&since=`
- `POST /api/openchamber/update-install`
- `GET /api/openchamber/models-metadata`
- `GET /api/zen/models`

## Public exports (openchamber-routes.ts)
Browser completion checks use `appType=web&updateStatus=true` to stay on the
Desktop Host's native updater. A rejected native restart is retained in the
server process and returned to these polls as `DESKTOP_UPDATE_RESTART_FAILED`;
ordinary availability checks remain usable so a browser reload can offer a
retry. Starting another installation clears the previous restart error.
The shared UI's `lib/web-update.ts` parses install/check responses and waits
for the installed native target version, rather than treating absence of a
newer release as installation success. Poll requests have individual deadlines
within a ten-minute overall deadline. A server that refused connections and then answers on
its previous version ends the wait as a failed update, so the dialog says which
version still runs instead of waiting out the deadline; a timed-out check is no
proof of a restart and does not count.
Release notes retain upstream website/GitHub fallback behavior. An empty list
means no notes, while unavailable sources return an error. Models metadata
retains its cache and timeout; Zen models retain their owning template runtime.

## Decisions

### Why accepted installation is not successful installation

The current server cannot prove that its replacement started correctly.
Persisted status and authenticated health attestation establish the replacement
version, build revision, process identity and readiness before installation is
reported complete. The shared UI retains polling/reconnect state across that
handoff.

### Why the stable launcher remains outside the selected package

The user-owned launcher resolves the selected release on each start, so systemd
does not keep executing an old version after selection changes. Upstream's
legacy `bin/cli.js` forwards into emitted `build/bin` code; packaged runtime
discovery follows the manifest rather than assuming source-tree depth.
