# Supervision — plan

Status: plan, not implemented.

The CLI starts services, restarts crashed services, and reports which services
are running. It does not detect a running service that has stopped responding,
report failed starts through its exit code, or restart services after their
supervisor exits. This plan addresses those gaps in priority order.

Everything in §1 is the current behaviour, verified against the tree at
`1261f229b`. §§2–5 are the proposal.

## 1. What we have today

```
noemata compose up --detach            forks a supervisor per service, exits 0
  └── noemata __supervise <kind>      one detached process per service
        └── Monitor                   spawn, watch for exit, respawn
              └── worker              clickhouse | otelcol | server | sync
```

The current design has four problems:

- **Nothing supervises the supervisors.** `up --detach` forks and returns. If
  the OOM killer or `SIGKILL` stops a supervisor, its service stays down until
  the next `compose up`.
- **Readiness is checked once, then never again.** `httpProbe` gates
  startup through `waitForReadyProbe`, and is never run afterwards. The
  only signal `Monitor` reacts to is child exit. A service that is alive but
  unresponsive remains undetected: `noemata compose status` reads PID files and checks
  `process.kill(pid, 0)`, then reports the service as running.
- **A failed start is not an error.** A readiness timeout in `compose up` logs and
  continues; the command still exits 0. A deploy script checks that exit code.
- **The restart backoff never resets.** `Monitor.restartCount` only increments,
  so after five crashes the delay is pinned at 30s for the life of the
  supervisor, however long the service has been healthy since.

The `.ready` marker has the same staleness bug in miniature: it is written when
the sentinel is first seen and cleared only at start and shutdown, so it claims
ready throughout a crash loop.

## 2. Health probes after startup

Reuse `ReadinessCheck`, which already carries a per-service probe, rather than
introducing a second notion of health.

- Promote the probe from a startup gate to a **liveness check**: after a service
  reports ready, run its probe every `health.interval` (default 15s) with the
  existing 1s per-probe timeout.
- Restart only after `health.failure_threshold` consecutive failures (default
  3). A single slow response during a heavy query does not restart the database.
  The first failure logs at `warn`; reaching the threshold logs at `error` and
  restarts through `Monitor.stop()` and respawn, which reuse the existing
  SIGTERM-to-SIGKILL escalation.
- Record the state, last transition, and consecutive failure count in
  `<kind>.health.json` beside the PID file. `compose status` reads this file without
  probing, including when another process reads the result.

`compose status` then reports three states instead of two — `running`, `running
(unhealthy: N failed probes since <time>)`, `not running` — and `.ready` is
cleared on every child exit, not just at shutdown.

**Deliberately out of scope:** probing from the parent `compose up`. The supervisor owns
the worker; a second prober would race it and double-restart.

## 3. Make a failed start fail

- `runServicesAttached` and the detached loop both collect per-service outcomes.
  Any service that was asked for and did not reach ready is a **start failure**.
- `compose up` exits `1` when at least one selected service failed to start, after
  reporting which and pointing at its log file. Services that did start stay
  started — the exit code reports the outcome, it does not roll back.
- A service skipped for a reason the user chose (`--only`/`--except`, `external`,
  already running) is not a failure.
- `ServiceUnsupportedError` — the platform genuinely cannot run it — stays a
  warning and exit 0, since exiting 1 on every `compose up` on an unsupported host would
  make the code useless as a signal.

Section 3 is a small CLI change. It affects CI and scripts that run
another command after `noemata compose up`.

## 4. Reset the backoff

Give `Monitor` an `resetAfterMs` (default 60s): on child exit, if the child had
been up longer than that, reset `restartCount` to 0 before scheduling. A service
that crashes once a week then goes back to a 1s first retry; a crash loop still
escalates to the 30s ceiling within five attempts.

Pair it with a **restart budget** for the health-driven restarts of §2 — N
restarts in a rolling window, else stop and mark the service `failed` rather
than cycling a broken service forever. Exit-driven restarts keep
`maxRestarts: -1`; it is the health-driven path that can loop on a service that
starts fine and then wedges every time.

## 5. What supervises the supervisors

Two options, in increasing order of how much we own.

**(a) One resident supervisor per project, instead of one per service.**
`compose up --detach` forks a single `noemata __supervise --all --project <dir>`
that owns every service's `Monitor` in one process. One process holds the
health state, and the per-service supervisor processes disappear (three fewer
Node processes per project, ~40 MB each).
_Cost:_ a real refactor of `spawn_supervisor.ts` / `supervisor.ts`, and one
crash takes every service's watcher down together. Something outside the CLI
still has to restart that process, such as an orchestrator or a user unit the
operator writes.
_This is the recommendation._ It is also what makes §2's health state coherent,
since a single process can hold it without a file per service.

**(b) systemd/launchd units per service.** Hand supervision to the OS
entirely and reduce the CLI to writing units.
_Cost:_ two implementations, both platform-specific, and `compose up`/`compose stop`/`compose status`
become thin wrappers over `systemctl`/`launchctl` with much worse errors. Only
worth it if we end up wanting `noemata` to be absent at runtime, which we don't
— `server` already covers the "something else supervises this" case.

## 6. Order

1. §3 — exit non-zero on a failed start. Independent, small, unblocks trusting
   everything else.
2. §4 — backoff reset. Independent, small.
3. §2 — health probes, with per-service state files. Useful on its own under
   today's one-supervisor-per-service layout.
4. §5(a) — the resident per-project supervisor, then move §2's state in-process.

Steps 1–3 do not change the process topology and can land independently. Step 4
needs a separate design review.
