# Experimental browser process reuse: Wisphelm native feasibility

This separate additive experiment is based on Wisphelm v0.0.4
(`1e2e88eb08fab282e7a67a47487fe7d18f6fdbc9`). It is **not** a release, a
change to GhostRun's browser adapter, a public API or a general-purpose browser.
Existing `owned-flow` remains unchanged. Do not pass this prototype to a
GhostRun adapter expecting the released v0.0.4 experimental contract.

`owned-reuse-proof CHROME_ABS PRIVATE_ROOT` reads only a bounded regular
no-follow `plans.json` in the explicitly selected fresh private /tmp root.
It contains an array of normalized browser-plan JSON **strings**: distinct
names, same literal trusted loopback origin, at most 100 plans and 512 KiB
input. Every existing typed plan guard applies before browser launch.

The native launcher owns one sandbox-enabled pinned CfT 159.0.8154.112
browser. An independently verified browser-level CDP connection sends fixed
`Target.createBrowserContext`, `Target.createTarget` and target/context
enumeration commands. Each case creates one new incognito context and one
new blank page, checks exact context/target membership, and executes existing
Wisphelm page-level typed actions through the page WebSocket. The default
startup blank tab is never used. After each ordinary pass/fail case, check
exactly one target remains in its context, dispose the entire context, and
verify the context ID list is empty and the target absent before starting the
next case. No input replay, credentials, arbitrary JS/CDP, outside browser
or remote targets. Unexpected protocol, transport, origin or additional tab
fault terminates the batch rather than reusing questionable state. The owned
browser group is stopped on normal exit and error; retained profiles are not
automatically deleted.

The separate `owned-fresh-proof` mode uses the **same** fresh incognito
contexts, targets and typed actions, but launches/stops an owned browser for
each case within **one native parent CLI process**, enabling a fair paired
standalone comparison with the process-reuse mode. This is not the older
GhostRun actual-CLI batch benchmark.

## Real proof

```bash
blood check && blood test && blood lint
blood build -o wisphelm-reuse-proof
python3 verify_reuse.py ./wisphelm-reuse-proof --chrome /absolute/chrome-headless-shell \
  --evidence /absolute/new-durable-evidence
```

The verifier exercises actual UI-based storage writes and clean checks for
cookies, localStorage, sessionStorage and window.name, all on the same
synthetic origin. It runs a deliberate assertion failure *after* the writes,
then two independent contexts must pass cleanly. It verifies the exact
closed context/target IDs, Cookie request headers, PNG signature/dimensions,
aggregate exit codes, owned process-group and debugging-port closure, invalid
duplicate-plan refusal, an all-positive batch, two fresh-mode browsers and
fatal extra-tab refusal with no subsequent case executed. All evidence is
synthetic; optional durable evidence path gets verified JSON and PNG only.

### Observed local gate

The recovered native executable passed Blood compiler check, all four existing
Blood unit tests, and lint with zero findings. The real pinned Chrome test ran
nine storage-isolated contexts (seven reused across two batches, two fresh
browsers) plus a distinct popup refusal batch. Ordinary wrong assertion failed
at the requested step, retained an 800x600 PNG, skipped the final step, and
the next two distinct contexts passed. All owned groups/debugging ports closed.
The extra-tab attempt was rejected with fatal protocol error, no following
case executed. Duplicate plans were rejected before startup. Durable evidence
was written outside the disposable browser-profile directories.

## Standalone measurement

```bash
python3 benchmark_reuse.py ./wisphelm-reuse-proof --chrome /absolute/chrome-headless-shell \
  --count 25 --warmup 5 --rounds 2 --evidence /absolute/new-durable-benchmark
```

Identical seven-step fixture bytes (SHA256 `66d33dfb4602cb0810bca80a0a23bf460e90fa88071e40f889f926b5309a6dfb`),
same sandboxed CfT, same 800x600 viewport; one parent native CLI per batch
for both modes, same context and typed actions. Two orders are counterbalanced,
with separate warmup and postcheck. Wall clock includes subprocess start-to-exit, browser lifecycle and bounded
owned group/port closure verification; process-only wall is recorded
separately. Fixture/project preparation excluded.
Each measured trial validates all steps, exact request count, distinct
context/target IDs, owned browser count and closed debugging ports/groups.
Reports persist incrementally to a new path; no rankings when trials fail or
are incomplete. No parallel load measurement, memory claim or general product
speed assertion.

### Recovered counterbalanced 25-case results (standalone native)

| Mode | First measured batch | Second measured batch | Total for 50 cases |
|---|---:|---:|---:|
| Fresh browser per case | 7.0506 s | 7.8928 s | 14.9434 s |
| Reuse one browser per batch | 3.5883 s | 3.4586 s | 7.0469 s |

Both modes passed **50/50 cases, 350/350 typed actions** with 50 disposed contexts
and exactly 50 page requests. Fresh launched and closed 50 owned browser process
groups; reuse launched and closed two (one per 25-case batch). All owned groups
and debugging ports closed; 5-case preflight/postcheck runs also passed.
Order reuse → fresh → fresh → reuse, no concurrent developer browser runs.
The relative throughput was **2.12×** (52.8% less elapsed time) for this exact
standalone fixture, not a production or actual-GhostRun-suite claim. Process-only
wall totals (14.9164 s and 7.0452 s) were similar to verified-closure totals.
Raw normalized trial summary: [REUSE-BENCHMARK-25.json](REUSE-BENCHMARK-25.json).

The initial untimed preflight saw a transient live descendant in an owned
browser group immediately after process exit. That trial was not measured.
The verifier now polls bounded eventual closure (maximum five seconds), includes
its actual closure verification time in wall clock, and refuses to report a
passing trial if closure cannot be verified. During the four measured batches
the closure verification overhead was about 0.8–14.6 ms per batch. No
force-killing of unrelated processes occurred.

## Limitations

Only trusted, literal synthetic fixtures. Extra tabs are detected by target
enumeration **after** a case; this is not proactive browser-wide egress or
hostile-page isolation. No guarantee for every browser feature/storage
partition, workers/frames, concurrent contexts, abrupt external termination,
other versions/platforms or real apps. A full GhostRun suite integration,
scope/restart/persistence policy, security review and broader QA remain separate
gates. Context reuse does not mean login/session reuse.
