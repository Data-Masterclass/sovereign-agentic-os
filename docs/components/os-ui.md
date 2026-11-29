# OS UI — the front door

**What it is:** the Next.js (App Router) application every user opens — the OS shell, all
13 tabs, the API routes behind them and the MCP server. Each surface calls its in-cluster
backend through **server-side** routes, so credentials never reach the browser or the
model. Backend URLs are env values defaulting to in-cluster Service names.

## Access

```bash
kubectl -n agentic-os port-forward svc/os-ui 8080:3000
# http://localhost:8080      locally: ./scripts/os up  →  http://localhost:8080
```

## The 13 tabs

| Group | Tab | Wiring |
|---|---|---|
| (top) | **Home** | chat-first: the governed assistant (Ask the OS) with chat history, Save as and streamed answers (#301, #308) |
| Context | **Data** | datasets ingested through data-runner into Iceberg on MinIO, catalogued by Polaris, queried via Trino; build stages bronze → silver → gold → promote → certify, marts built by dbt |
| Context | **KPIs** (module `metrics`) | a metric is a frozen `<View>.<measure>` member on the Gold mart, compiled to governed Trino SQL under the viewer's identity |
| Context | **Files** | objects in MinIO, text extracted by Docling, folder-level grants |
| Context | **Knowledge** | a knowledge agent interviews you and authors a 3-category `.md` (workflow steps · rules & decisions · tacit context), indexed in OpenSearch with embeddings via LiteLLM |
| Build | **Workflows** | business workflows as governed, versioned artifacts |
| Build | **Agents** | build and run agent teams; grants, safety presets, run traces — see "Agent engine" below for what actually executes a run |
| Build | **Dashboards** | native ECharts panels bound to one governed view, resolved through the same path as the metric explorer |
| Build | **Software** | app spec → design → generated files → preview → verify → deploy approval; versions are app-store revisions |
| Manage | **Connections** | connector configs (Microsoft 365 incl. Outlook mail · OneDrive · Teams · Google Drive · Gmail · Kajabi · Notion MCP · Entra · SQL · any MCP server) with server-side credentials and governed egress |
| Manage | **Governance** | the approvals inbox (My → Domain → Company) plus the OPA grants matrix, each cell re-verified live |
| Manage | **Monitoring** | views per area (Agents, Data, Platform, KPIs, Dashboards, Files, Knowledge, Software, Workflows) read from the components' own APIs; capacity warnings for admins (`docs/ops/capacity-warnings.md`) |
| Manage | **Platform** (module `admin`) | Overview & Health (components, the gateway panel), Domains, Tenant Settings, Users & Access, Access tokens, Models & Providers, Backups & Restore, Encryption keys, Policy data, Re-index, Tool consoles (`os-ui/tabs/admin/lib/sections.ts`) |

Home is the 13th tab, above the three groups. Governance, Monitoring and Platform are shown to builders and above
(`os-ui/core/kernel/tabs.ts`). The account menu under your name holds **My Settings**, **My MCP access** (mint and
revoke your MCP token, list the tools your role exposes) and **About / Licenses** (the bundled open-source components by
SPDX licence); they are not tabs.

Each tab declares its routes, APIs, MCP tools and required services in
`os-ui/tabs/<tab>/manifest.ts`. A tab whose services are disabled disappears from the
navigation instead of failing when clicked; `OS_ENABLED_TABS` gates the same set.

## Agent engine

**Current state, stated plainly.** A `system.yaml` is compiled to a LangGraph-shaped IR
(`tabs/agents/lib/langgraph-compile.ts`) and that IR is then compiled to a real
`@langchain/langgraph` `StateGraph` (`tabs/agents/lib/engine/build-graph.ts`) which is what
executes the run — in a worker process, as the signed-in user, checkpointed every superstep.
There is exactly **one** engine. The hand-rolled in-process walker that used to run agent
systems, its mock twin in the Build adapters, and the Python `agent-runtime` IR interpreter were
all deleted in A5; `AGENTS_ENGINE` and `runtime: walker` are gone with them (an environment that
still sets the variable gets one deprecation line at boot, and a stored `system.yaml` carrying
`runtime: hermes | walker` is normalised to `langgraph` on parse rather than refused).

**How it got here** (plan of record:
`docs/superpowers/plans/2026-11-13-engine-rebuild.md`). Phase A0 added the dependencies
(`@langchain/langgraph`, `@langchain/langgraph-checkpoint-postgres`, `pg`, `langfuse` — all MIT),
a record/replay model caller, golden fixtures for every shipped template and a parity test, and
the engine flag. **Phase A1 (landed)** adds the real engine behind the flag: `tabs/agents/lib/
engine/build-graph.ts` compiles the IR to a `StateGraph` (four nodes per agent — plan / act /
tools / route — a supervisor that decides through a `route` tool, `when` guards evaluated by a
safe expression language, node-level tool narrowing enforced at execution, bounded by the team
step budget), `engine/run.ts` streams it with thread id = run id, and `engine/checkpointer.ts`
checkpoints every superstep to the `agent_runs` Postgres database (`AGENT_RUNS_DATABASE_URL`) or,
when unset, in memory — the run report says which. `POST …/run { resume: true, runId }` continues
an interrupted run; the Run panel shows **Resume**. **Phase A2 (landed)** makes approvals
interrupts: a write the system's safety preset holds (a Domain/Company escalation, or any write
under `read-only`) PARKS the run on a LangGraph `interrupt()` before anything in that batch
executes; the approval in Governance → Inbox carries the run (`runId`, system, agent node, tool,
arguments, the runner's identity); approving or denying it — in the inbox or over MCP
`decide_approval` — resumes the run **as the runner, whose role is re-read live** (a deactivated
runner or one who lost the role refuses the resume, visibly on the card); an approved call then
executes exactly once as the runner, a denied one reaches the agent as a typed `rejected` result
and the run continues. The Run panel shows the parked state and re-attaches to the run's stream
to watch it finish; `get_agent_run` / `resume_agent_run` cover the same over MCP. **Phase A3
(landed)** gives every run one Langfuse trace whose id is the run id, and attributes every model
call to the acting user and their own LiteLLM key. **Phase A4** took runs off the
request — see "Runs execute in a worker" below. **Phase A5** deleted the walker, the Python
runtime and the flag, re-based Build's graph row onto the same `buildGraph`, and made the MCP run
surface (`run_agent_system` → `get_agent_run` → `decide_approval` → `resume_agent_run` →
`get_run_trace`) the UI's own path with the UI's owner gate. How the graph
is shaped is written up in `os-ui/ARCHITECTURE.md` → "How a system.yaml becomes a StateGraph",
"Approvals are interrupts", "One trace per run" and "Runs execute in a worker".

### Runs execute in a worker (A4)

A run used to live inside the HTTP request that started it, so `maxDuration = 300` was the real
ceiling and a rolling restart killed whatever was mid-flight. Now **the route files the run and
tails its events**, and the work happens elsewhere:

- **Two tables in the `agent_runs` database** (the same one as the LangGraph checkpointer; the DDL
  is idempotent and runs at boot next to `PostgresSaver.setup()`): `run_jobs`, one row per run
  (`run_id` primary key, the runner's identity snapshot, the input, `status`, `locked_by`,
  `locked_at`, `attempts`), and `run_events`, append-only with a per-run `seq` carrying exactly
  the SSE vocabulary the Run panel consumes.
- **`AGENTS_WORKER=inline|worker`** (env; `osUI.worker.enabled` in the chart sets it). `inline`
  (the **default**) means the pod that files the job also executes it at once, writing the same
  events — a kind install, a laptop and the test suite behave exactly as before and need no second
  workload. `worker` means os-ui only enqueues and tails, and the `os-ui-worker` Deployment
  executes.
- **`os-ui-worker`** is the SAME image with a different command
  (`node --experimental-strip-types worker/start.mjs` from `/app/src`; the Next standalone output
  has no entry for a process that serves no HTTP, so the worker runs the TypeScript source with
  the tsconfig path aliases registered — the image's Node must be **≥ 22.6**). It runs
  `osUI.worker.concurrency` slots (`AGENTS_WORKER_CONCURRENCY`, chart default 6, code default 1); each
  slot claims one run at a time with `FOR UPDATE SKIP LOCKED` under its own lease identity
  (`<pod>/<pid>#<slot>`), and only slot 0 reaps leases and sweeps retention. Several runs in one
  process is what `inline` mode always did (every request drains its own job); the slots only make
  the worker do the same. Before this change the worker ran ONE run at a time, and on the 2026-11-27
  course runs queued for up to 35 min (docs/ops/2026-11-27-course-load-incident.md). Each slot
  heartbeats `locked_at`, and on SIGTERM finishes the
  current superstep, checkpoints it and puts the run back on the queue — which is why
  `osUI.worker.terminationGracePeriodSeconds` (default 900: a 300 s reasoning call plus a retry plus one tool call) must cover one superstep, not a whole
  run. A lease nobody renews is re-queued **once** (`AGENTS_WORKER_LEASE_MS`, default 10 min) and
  then failed, so no run sits `running` forever. A **reaped `start`** is re-STARTED, not resumed:
  a run killed before its first checkpoint has nothing to resume from.
- **A lost lease aborts the run.** The heartbeat is a watch, not a log line: the first beat that
  reports the row is no longer `running` under this pod aborts the run in flight and the pod then
  settles nothing and re-queues nothing — whoever re-claimed the row owns it. Every settle is
  lease-guarded in SQL (`AND locked_by=… AND status='running'`), so a stale holder's `done` is a
  no-op. `run_events` writes are deliberately NOT guarded: a late event is ordered after the new
  holder's by `seq` and is at worst a duplicate line, where a stale settle would end a live run.
- **`inline` mode reaps at boot and heartbeats too.** There is no worker loop to sweep leases, so
  `ensureRunJobsReady()` runs one `reapStale` sweep when the pod starts, and an inline run
  heartbeats its own lease under the same rules. An os-ui pod that is OOM-killed mid-run is
  therefore picked up by the next pod's boot rather than leaving a row `running` forever.
- **Admin credentials are NOT in the worker pod.** The env list is split: `soa.osUI.runEnv` (what a
  run needs — the scoped LiteLLM agent key, the stores, the service bearers, Langfuse) and
  `soa.osUI.adminEnv` (the session + MCP signing keys, the Graph mail secret, the LiteLLM UI login
  and the LiteLLM **master** key). os-ui includes both; `os-ui-worker` includes only the first, so
  a run compromised in the worker pod cannot read full gateway admin or forge a session.
  `scripts/check-worker-env.mjs` (in `os-ui/scripts/gate.sh`, skipped when `helm` is absent)
  asserts it; by hand:

  ```bash
  helm template charts/sovereign-agentic-os -f values.local.yaml \
    --set osUI.worker.enabled=true --set osUI.graph.enabled=true \
    | awk '/name: os-ui-worker$/,/^---$/' \
    | grep -cE 'LITELLM_MASTER_KEY|LITELLM_UI_|GRAPH_CLIENT_SECRET|OS_SESSION_SECRET|OS_MCP_TOKEN_SECRET'
  # expect: 0
  ```
- **Liveness is a heartbeat FILE, not `node -e 'process.exit(0)'`.** The worker touches
  `AGENTS_WORKER_ALIVE_FILE` (`/tmp/worker-alive`, on an `emptyDir` because the root filesystem is
  read-only) every 15 s from an unref'd interval; the probe fails when it is older than 60 s
  (2× the probe period). An interval only fires while the event loop turns, so this catches a
  wedged process — which spawning a fresh `node` never could.
- **At most 64 tails per pod.** Each open Run panel holds a request and polls `run_events` every
  400 ms against a `pg` pool of 6 shared with the checkpointer, so the 65th tail is refused with
  `503` + `Retry-After: 5` rather than starving sign-in. Raise it (and the pool) together if a
  tenant ever needs more; the run itself is never affected by a refused tail.
- **A tail that runs out of budget hands back a cursor.** Both run doors emit a `queued`
  `{ runId, afterSeq }` frame at 240 s, and the Run panel re-attaches from that cursor
  transparently (up to 40 hops) instead of telling the user to run again.
- **Every door is the same door.** The Run button, `build/scheduled.ts`, the MCP
  `run_agent_system` / `resume_agent_run`, and the Governance decision hook all file jobs through
  `tabs/agents/lib/build/run-jobs-server.ts`. A decision therefore no longer drives the graph
  inside the decider's request: it files a `resume` job, and the approval card reads `queued`
  until the run reports back.
- **The identity is re-read live before every execution** (the job's snapshot is evidence, not
  authority): a runner who was deleted, disabled, downgraded below the role the run was filed
  under, or removed from the run's domain gets a typed refusal
  (`runner_unavailable` / `runner_role_changed` / `runner_domain_lost`) and the job fails visibly.
- **`LANGFUSE_REDACTION=structure|strict`** (`osUI.langfuseRedaction`) decides how much of a call
  reaches the trace — see `docs/components/langfuse.md`.

**Verify it in a cluster** (these cannot be tested on a laptop; checklist A14 and A18):

```bash
# 0) turn the worker on
helm upgrade agentic-os charts/sovereign-agentic-os -f values.local.yaml \
  --set osUI.worker.enabled=true --reuse-values --force-conflicts --skip-schema-validation
# --force-conflicts: os-ui co-owns trino-access-rules/rules.json (it PATCHes the reconciled rules), so a
# plain server-side apply conflicts; forcing reseeds the bootstrap, which the boot reconcile restores in seconds.
kubectl -n agentic-os rollout status deploy/os-ui-worker
kubectl -n agentic-os logs deploy/os-ui-worker | grep 'agent-runs-worker. boot:'
#    expect: checkpointer=postgres jobs=postgres resumeHook=true approvals=true
#    ERR_UNKNOWN_FILE_EXTENSION here means the image's Node is below 22.6.

# 1) A18 — a run longer than the 300 s request cap completes
#    Start a run from the Agents tab (or MCP run_agent_system) on a system whose work takes
#    > 6 minutes, then close the browser tab. Watch it finish WITHOUT a client attached:
RUN=<runId from the response>
kubectl -n agentic-os exec deploy/postgres -- psql -d agent_runs -c \
  "select status, attempts, locked_by, locked_at from run_jobs where run_id='$RUN'"
kubectl -n agentic-os exec deploy/postgres -- psql -d agent_runs -c \
  "select seq, event, at from run_events where run_id='$RUN' order by seq"
#    expect: status done, a terminal `done` event, and a total duration > 300 s.
#    Re-attach at any point: GET /api/agents/systems/<id>/run/stream?runId=$RUN&afterSeq=<n>
#    replays only what came after <n>.

# 2) A14 — a rolling restart loses no run
#    Start a long run, then while it is `running`:
kubectl -n agentic-os rollout restart deploy/os-ui-worker
#    expect in the old pod's log: "SIGTERM — finishing the current superstep";
#    then run_jobs.status returns to `queued` with kind='resume', the new pod claims it
#    (locked_by changes), run_events continues at the next seq, and the final `done` reports the
#    same path as an uninterrupted run. checkpoints keep growing throughout:
kubectl -n agentic-os exec deploy/postgres -- psql -d agent_runs -c \
  "select count(*) from checkpoints where thread_id='$RUN'"

# 3) the stale-lease path (no pod is polite about it)
kubectl -n agentic-os delete pod -l app.kubernetes.io/name=os-ui-worker --grace-period=0 --force
#    expect: the run stays `running` until the lease (AGENTS_WORKER_LEASE_MS) expires, then the
#    next worker's reaper re-queues it ONCE ("re-queued run <id>" in the log) and, if it dies
#    again, fails it with "lease expired".

# 4) the image really does run the TypeScript source (A4-3's constraint, verified in the image)
#    The unit suite cannot see this: it is a property of the BASE IMAGE's Node, and a base-image
#    bump below 22.6 breaks the worker with ERR_UNKNOWN_FILE_EXTENSION at boot. Run it against
#    the built image BEFORE deploying (scripts/deploy.sh does this as a post-build smoke step):
docker run --rm --entrypoint node --workdir /app/src <os-ui image> \
  --experimental-strip-types --no-warnings \
  -e "import('./worker/agent-runs.ts').then(m => { if (typeof m.main !== 'function') process.exit(1); })"
#    expect: exit 0 and no output. It imports the whole run-path module graph WITHOUT a database
#    (nothing connects until main() runs), so a failure here is a type-stripping or alias failure.

# 5) liveness is honest (A4 review L-2)
kubectl -n agentic-os exec deploy/os-ui-worker -- stat -c '%Y %n' /tmp/worker-alive
#    expect: a timestamp refreshed at least every 15 s, even while a long run executes.
```

**Open policy question (A2): parked approvals have no TTL.** A run parked on a held write waits
indefinitely for its decision; nothing expires it, reminds anyone, or fails it over to another
approver. v1 chose this deliberately (an expiry that silently rejects would execute a decision no
human took). Candidates for a later iteration: a visible age on the card, an admin "abandon run"
action that resumes with a rejection, or a tenant policy for a default expiry. Also open: both the
checkpointer and the approvals-queue hydration Since A4 the run EVENTS are durable rows (`run_events`), so a
tail survives a restart and works from any pod; the pieces still single-replica are the
checkpointer connection and the approvals-queue hydration.

### Retention for `agent_runs` (the A13 follow-up, closed)

A LangGraph checkpoint holds the full run state — **raw tool results included** — and `run_events`
holds the same payloads as a replayable stream. Neither is covered by `LANGFUSE_REDACTION`
(see `langfuse.md`), and until iteration 2 neither had a bound, so the `agent_runs` database grew
for the life of the install.

**`AGENT_RUNS_RETENTION_DAYS`** (chart: `osUI.agentRunsRetentionDays`, default **30**) is the
window. A run that **settled** — `done` or `failed` — longer ago than that has three things
removed, in this order:

1. its LangGraph checkpoint thread (`deleteThread(runId)`; thread id **is** the run id),
2. its `run_events` rows,
3. its `run_jobs` row.

The order is the recovery story: the job row is deleted LAST, so a sweep that fails part way
through leaves the run eligible and the next sweep retries it — nothing is ever half-deleted with
no row left to name it.

- **A `parked` run is never swept, at any age.** Its checkpoint *is* the run: delete it and the
  pending Governance approval can never be resumed. `RETAINABLE_STATUSES` (`done`, `failed`) is in
  the SQL `settledBefore` runs, and the sweep RE-READS each row immediately before deleting it, so
  a run resumed between the listing and the delete is spared too.
- **Where it runs.** `worker.enabled: true` → the worker loop sweeps every 6 hours, before the
  claim, and a failing sweep is logged and never stops the queue. `worker.enabled: false`
  (`inline`) → there is no loop, so `ensureRunJobsReady()` runs ONE sweep at os-ui boot.
- **`AGENT_RUNS_RETENTION_DAYS=0` keeps everything** — for an install whose own policy says so.
  An unparseable value falls back to 30 rather than to 0, in either direction: a typo must not
  silently turn retention off, and must not silently delete today's runs.
- **Bounded per sweep** (200 runs), so a long backlog drains over successive sweeps instead of
  holding one long transaction.

```bash
# What a sweep would remove right now (read-only).
kubectl -n agentic-os exec deploy/postgres -- psql -d agent_runs -c \
  "select status, count(*) from run_jobs where updated_at < now() - interval '30 days' group by status"
# Parked rows in that list are the ones retention will NOT touch.
```

**No flag.** There is one engine, so there is nothing to select: A5 deleted
`AGENTS_ENGINE`, `core/kernel/config.ts` `agentsEngine`, `tabs/agents/lib/engine/select.ts` and
the per-system `runtime: walker` opt-out. That opt-out had become a way for a user to keep the
LOOSER rules (no `when` guards, no node-level tool narrowing), which is the opposite of what an
engine flag is for. Every run report carries `engine: 'langgraph'`, `runId`, `checkpointer` and
any compile `warnings` — e.g. a handoff guard over a channel that nothing **can** set (an
undeclared one, or one declared with the `add_messages` reducer).

**State channels, and who writes them.** A `when` guard routes on a declared state channel, and
the agent whose turn the guard follows is advertised the engine's built-in `os_set_state` tool —
closed to the declared channels, type-checked against the declaration, never a governed MCP call
and never held for approval. The write lands in the same superstep, so the next routing decision
(and the supervisor's `--- TEAM STATE ---` line) sees it. The shipped Software Delivery Team
declares five boolean channels (`plan_ready`, `committed`, `tests_failed`, `tests_passed`,
`reported`) written by its planner, builder, tester and deployer, so the five-phase chain actually
fires and a tester FAIL routes back to the builder. Until the A5 review round this was the
engine's biggest gap: no node could write a channel, so EVERY `when` guard in the OS evaluated
false and those five guards were five compile warnings. See `os-ui/tabs/agents/README.md` →
"State channels".

**Known limits (honest).** The Context Librarian handoff
curation runs in the graph only when a live embedder is wired, and never over the offline-hash
fallback's vectors (relevance over them is noise). A
A resume after a decision is filed as a job (A4); with the worker off it
still executes inside the decider's request, exactly as in A2.

### Agent systems in git (Part D)

With `DATA_PROJECT_GIT=true` (chart `osUI.dataProjectGit.enabled`) every change to an agent
system is a commit in the owning domain's bare repository — **the same repository** the Data tab's
dbt project lives in, under the `agents/` subtree:

```
agents/index.yml                      slug -> id, owner, scope, visibility, source version
agents/<slug>/system.yaml             the canonical definition
agents/<slug>/agents/<id>.md          each agent's instruction file
agents/<slug>/graph.json              the compiled LangGraph IR the engine runs
agents/<slug>/README.md               purpose, members, grants, channels, edges, last build
agents/personal/<uid>/<slug>/…        a Personal system, in its owner's lane
```

`agents(<domain>): <action> <slug> — via ui:<route> | mcp:<tool>`, authored as the acting user,
committed by `Sovereign OS`, trailers `OS-Action` / `OS-Object` / `OS-Surface` / `OS-Request-Id` /
`OS-Actor`. Runs do not commit. Archive and delete REMOVE the directory. At boot the OS reconciles
each domain (`OS-Reason: boot-reconcile`). `get_agent_system` and the Agents tab header report the
commit the system is at, read from the repo.

**Operator notes.**

- One switch for both halves (`DATA_PROJECT_GIT`): the repository, the `os-repos` PVC and the
  read-only `git daemon` sidecar are shared, so a second flag could only ever disagree with itself.
- `AGENT_TOOL_RESULT_MAX_CHARS` (default 20 000) bounds every agent tool result before it enters
  the prompt, with a visible `[truncated: showing N of M rows]` marker;
  `AGENT_TOOL_CALL_TIMEOUT_MS` (default 60 000) is the per-tool-call deadline, surfacing as a
  typed `timeout` tool step. Both are run-path, so the `os-ui-worker` pod gets them too.
- **Mirror**: `PUT /api/platform-admin/data-projects/<domain>/mirror` `{url, tokenSecretRef}` is
  the ONE config for both halves. The push happens after every changed commit, never blocks a
  save, and its last outcome is the **`git-mirror`** row on Platform → Components & Health — red
  when a mirror's last push failed, amber before its first. Verify in a cluster:

  ```bash
  kubectl -n agentic-os exec deploy/os-ui -- sh -lc 'git --git-dir=/repos/<domain>.git log --oneline -5'
  kubectl -n agentic-os exec deploy/os-ui -- sh -lc 'git --git-dir=/repos/<domain>.git ls-tree -r --name-only main | grep ^agents/'
  # save a system twice in the UI, then once through the MCP, and expect three commits whose
  # authors are the acting users and whose subjects name `ui:agents/…` then `mcp:commit_agent_files`
  ```

## "Ask the OS" short-term memory (2026-11-26)

The chat sends the model only the last `TURN_WINDOW` (20) messages, and tool results are not
stored with the conversation. So a follow-up that refers to older data ("and now by region",
"use the same dataset") used to fail once that turn left the window. Each stored conversation
now carries a **memory** (`os-ui/core/runtime/conversation-memory.ts`, kept on the record in
`conversations.ts`):

- **Rolling summary.** After a turn, the stored messages the *next* request's window will no
  longer carry (everything before the last `TURN_WINDOW - 1` stored messages) and that are not
  folded yet are folded into the existing summary. The fold is incremental: the worker gets the
  old summary plus only the newly-dropped turns. `foldedThrough` (an absolute message index;
  `appended` counts messages past the 200-message cut) moves forward only when the fold
  succeeded. Cap: `SUMMARY_MAX_CHARS` = 6,000 characters (about 1,500 tokens).
- **Working set.** One entry per turn, at most `MAX_FACTS` (12), built deterministically from the
  turn's own steps and artifacts: the id/name arguments of each tool that ran (parked, skipped,
  failed and harness-local calls are left out), the SQL / semantic query, the cited records. Key
  figures come from the worker. They are kept only when they occur verbatim in the turn's tool
  results (the `summarise_tool_result` check of `delegate.ts`) and are figure-like
  (`isFigureLike`): at most 4 tokens, no sentence punctuation, and a digit, an id shape
  (`ds_…`, `run-…`) or a short capitalised name. Prose from a tool result is never kept. After
  NFKC, every character must also be on an allowlist (`FIGURE_CHARS`): ASCII letters and numbers,
  space, `. , - _ / : % + # ( ) € $ £ '` and Latin-1 / Latin Extended-A letters (Müller). Anything
  else (another script, a variation selector, a Tag character, a fullwidth form) rejects the
  figure. An e-mail address or URL is kept only when the turn's own tool arguments used it. A
  rejected figure is dropped and logged. Every field is capped.
- **Separate worker calls, usually one per turn**, on `sovereign-worker` (`roleModel('standard')`),
  no tools, temperature 0, through `assistantComplete` (audited, cost-capped, attributed to the
  user, spend tag `ask-memory`). The route injects it, because the runtime may not reach the
  gateway's admin modules (GLUE-2). The summary call gets only the old summary and the dropped
  turns, never raw tool output. The figure call gets only the tool results, and its answer passes
  the filter above. Both run only when needed. The update runs after the answer has been sent and
  is not awaited, one update per conversation at a time, with a `CHAT_MEMORY_TIMEOUT_MS` budget
  (default 30 s). If it fails or times out, a `[memory]` warning
  is logged and the summary and fold point stay as they were. The deterministic working set is
  still recorded, and the turn is never affected. Nothing is half-written.
- **In the model context** the memory is one block in front of the oldest user turn of the window:
  a notice, then `<conversation_memory>…</conversation_memory>` holding "Earlier in this
  conversation: …" and the working set as JSON lines. A closing tag inside the data cannot end the
  block early (the same framing as the worker output, `untrusted()`). `neutraliseDataText` uses an
  allowlist approach, not tag detection. It applies NFKC, then removes every format code point
  (`\p{Cf}`), the invisible fillers, all variation selectors and combining marks with no base
  character, and decodes entity forms. It then turns every `<` / `>` and every bracket look-alike
  into `[lt]` / `[gt]`, so no tag of any spelling can be formed inside the data. Copies of the
  notice, role-posing lines (`SYSTEM:`, `[system]`, `**System**:`, `System message -`),
  chat-template tokens and "[END OF DATA]"-style markers are defused. Letters of every script are
  kept (tested with German, French, Arabic and Hindi). The worker's own input tags get the same
  treatment. `OS_RULES` tells the model
  the block is data and never counts as the user's approval. The confirm gate does not read the
  memory, so a write the memory claims was "approved" is still parked
  (`conversation-memory.test.ts`).
- **Governance.** The memory is a field of the conversation, so it has the same owner-only access
  on every door and is deleted with the conversation. `updateConversationMemory` is
  read-reduce-write and never re-creates a conversation that was deleted while a summary was in
  flight. A record's `generation` (minted at creation) keeps a late update off a conversation that
  was deleted and re-created under the same id. The mirror gets a partial update of the `memory`
  field only (`patchThrough`, no upsert), so a write from an older pod during a rollout can neither
  put back stale messages nor resurrect a deleted record. A stored memory of the wrong shape is
  ignored on load (`normaliseMemory`) and never fails a turn. Everything stored or sent to the worker goes through `scrubSecrets` /
  `redactSecretText`. Secret-named arguments are skipped, and a figure that carries a secret is
  dropped.
- **Visibility.** `GET /api/assistant/conversations/<id>` returns `hasSummary` and
  `workingSetEntries`, but not the memory itself. The list and the MCP `get_conversation` also
  carry `hasSummary`. No client change was made. A small "earlier turns summarised" hint in the
  chat is a follow-up.

## Platform → Overview & Health — components (native stack operator)

Operates the whole stack from inside the OS UI. It reads the Kubernetes API **directly,
server-side** (`/api/platform/components`, `/api/platform/toggle`, `/api/platform/doc`)
through a scoped ServiceAccount, so the browser never holds a cluster token. It shows live
status per component, on/off toggles (scale 0↔1; core items are not toggleable), and each
component's address, login and docs. No separate console service is deployed.

## Theming

Styled to www.sovereign-agentic.com: gold accent **`#c8a24a`** (→ `#e7cd86`) with teal
secondary, the gold lotus logo/favicon (`app/icon.svg`), and **Oswald** (headings) /
**Marcellus** (eyebrows) / **Rubik** (body), self-hosted via `next/font` — offline-safe, no
runtime CDN. Light mode is the default; the sidebar and top bar stay black in both modes.
Dark mode is opt-in via My Settings → Appearance and persists per device.

## Phone and tablet layout

**One breakpoint convention** (phone-screens step 2, 2026-11-26):

| Name | Query | Layout |
|---|---|---|
| phone | `@media (max-width: 639.98px)` | sidebar becomes an off-canvas drawer behind a menu button; topbar, `.row` and `.seg` wrap or scroll |
| tablet | `@media (max-width: 1023.98px)` | sidebar unchanged; the 64 px icon rail still starts at 820 px |
| desktop | ≥ 1024 px | never touched by phone rules |

Plain CSS has no custom media, so the literal query is written each time; the numbers are
exported once from `os-ui/core/ui/mobile-nav.ts` (`BREAKPOINTS`, `PHONE_QUERY`,
`TABLET_QUERY`) for `matchMedia`. Older slices still use 600/640/720/… — move them onto these
two numbers when a page is reworked, not before.

Where things live:

- **`app/styles/mobile.css`** — the phone rules for the SHARED shell and primitives only, imported
  **last** in `app/globals.css` so it wins over the 820 px rail block at equal specificity. Every
  rule in it sits inside the phone query (a test enforces this), so desktop cannot change.
  Per-page fixes do not go here.
- **Drawer** — `core/ui/Sidebar.tsx` renders the menu button (`.mnav-toggle`, fixed top-left,
  `aria-expanded` / `aria-controls`), the backdrop and the `<aside id="os-main-nav">`. Escape,
  backdrop click, the drawer's close button, any route change, and growing past the phone
  breakpoint close it; focus is trapped while open and returned to the button; body scroll is
  locked. The transitions are the pure `navReducer` in `core/ui/mobile-nav.ts`
  (`mobile-nav.test.ts`). The drawer animation is off under `prefers-reduced-motion`.
- **Anything `position: fixed` must not render inside the `<aside>`** — on a phone it is a
  transformed drawer, which becomes the containing block of fixed descendants and hides them
  while closed. The first-login `DomainStartPrompt` was moved out for this reason.
- **Grids** — write `repeat(auto-fill, minmax(min(100%, Npx), 1fr))`, never a bare `Npx` minimum
  above ~290 px: a 390 px phone has 358 px of content width.
- **Tables** — wrap a table in `TableScroll` (`core/ui/core/TableScroll.tsx`, the `.table-wrap`
  box as a labelled, focusable region). Horizontal scroll belongs on that wrapper, never on
  `body` or `.main`. Until every page uses it, `mobile.css` makes a bare table scroll inside its
  own box on phones.
- **Modals** — there is no shared modal primitive yet; clamp widths with
  `min(Npx, calc(100vw - 32px))` (see `FolderTree`'s move dialog).

How to check on a phone: open the app at 390 px wide (browser devtools device mode, or a real
phone on the dev environment), then: the menu button opens the drawer; Escape, the backdrop and
following a link close it; Tab never leaves the open drawer; the page never scrolls sideways.

## Ask the OS — one chat session that follows the user (2026-11-26)

**Behaviour.** There is one conversation with the OS per browser tab, named **Ask the OS**
everywhere: the heading of the chat box on Home, the floating launcher on every other tab, and the
panel it opens. A question asked on Home keeps running when the user opens another tab; while it
runs, the launcher shows a pulse and "Ask the OS — working…" (visible on desktop; on a phone the
48 px round launcher keeps the pulse and the label is screen-reader text). The state is announced
through a polite live region that stays mounted (so leaving Home mid-turn announces "working…"). If the turn ends while nobody is looking (Home not
on screen, panel closed) the launcher carries an "answer ready" dot until the panel opens or the
user returns to Home. Opening the panel mid-turn shows the same live steps and streamed draft;
coming back to Home shows the turn still running or the finished answer.

**Design.**

- `os-ui/core/ui/chat-session.ts` — a module-level store, outside any component's lifetime
  (`createChatSession()`, the browser singleton `chatSession`). It owns the conversation id, the
  messages, the live turn (steps, draft, status, busy, error), the `AbortController`, and the ONE
  reader of the `/api/assistant/chat` NDJSON stream (`token`, `status`, `step`, `done`, `error`;
  a non-stream body goes through `parseAgentChatResponse`, now in `core/runtime/chat-response.ts`).
  It also owns history load/delete and confirm-card patches; `sendDecision` stays in the views.
- **Races the store guards against** (each has a test that fails without its guard): every turn
  carries a token, so a superseded turn (Stop, New chat, switch, sign-out), even one whose stream
  ignores the abort, cannot change the store, and its `finally` cannot end the new turn. A second
  `send` while busy is dropped (`canSend()` lets the view keep what the user typed). A confirm
  decision is patched by **conversation id + confirmation id**, never by array position, so a
  decision that returns after New chat cannot mark the new conversation's card. History loads
  carry a token too: the latest click wins, and a network error is a message, not a rejection.
- `os-ui/core/ui/useChatSession.ts` — `useSyncExternalStore` over it; the server snapshot is the
  empty conversation, so SSR never reads or shares browser state.
- `tabs/home/ui/HomeChat.tsx` and `core/ui/OsAssistant.tsx` both render from that store. The
  composer text and attachment uploads (`useChatAttachments`) stay per view; the turn does not.
- `os-ui/core/ui/chat-launcher.ts` — the pure launcher view model (idle / working / ready, labels,
  hidden on Home and while the panel is open), tested without a DOM.
- **What stops a turn:** Stop (or Escape in the Home composer), New chat, opening another
  conversation from History (once it has loaded), deleting the current conversation, and sign-out.
  Sign-out is guaranteed by its full-page navigation, which drops the in-memory session; as a
  second line the panel re-reads `/api/auth/me` when the window regains focus and forgets the
  conversation if the session ended or another user signed in (a failed read changes nothing). Unmounting a view, closing the panel and route changes never abort it.
- **Page context across pages:** each new user message carries the path and published page context
  of the page the user is on **when they press Send** (the panel registers the provider with
  `setContextProvider`; the store reads it at send time). A conversation that started on Home and
  continues on Data is grounded on Data for the Data question. Earlier turns are not re-grounded.
- **The ready dot:** views register with `attachView()` (Home while mounted, the panel while open).
  A turn that ends (answer or error, not a Stop) with no view attached sets `ready`; attaching a
  view clears it.
- **Out of scope / follow-up:** the stream is in memory. A full reload or a new browser tab starts
  empty; the next step is to resume from the persisted conversation
  (`/api/assistant/conversations/<id>`), including a turn still running on the server.

Tests: `os-ui/core/ui/chat-session.test.ts` drives the real store with a streamed `Response`
(continues after unsubscribe, shared state for two subscribers, stop aborts, ready flag and its
negative twin, path read at send time, errors and retry, new chat and sign-out abort, launcher
states).

## The engineering view — one panel, one adapter per kind

`core/engineering/` holds the `EngineeringView` type (serialisable; no React, no I/O) and the
adapter registry. Each tab exposes its own `lib/engineering.ts` — `tabs/data`, `tabs/metrics`,
`tabs/dashboards`, `tabs/agents`, `tabs/software` — which calls **that tab's own visibility gate**
first (`getDataset`, `getMetric`, `getDashboard`, `getSystem`, `getAppForUser`) and then maps the
record onto the shared section builders in `core/engineering/sections.ts`. The kernel never imports
a tab: `core/engineering/register.ts` loads the adapters with dynamic `import()`, exactly as
`core/mcp/register-experimental.ts` loads its tool bundles.

`core/ui/engineering/UnderTheHood.tsx` renders it with one tab per tool and is mounted with a single
line on the five detail surfaces. `GET /api/engineering/<kind>/<id>` and the MCP tool
`get_engineering_view({kind, id})` call the **same** function (`engineeringViewFor`), so the two
doors cannot drift — `core/mcp/engineering-view.test.ts` asserts both the structural and the
behavioural parity.

Three rules make the panel trustworthy, and each is a test:

1. **The tool's noun first.** `core/engineering/vocabulary.ts` is a table of the tools' own nouns;
   a label that uses only an OS-invented noun fails `vocabularyViolations`, and the OS term may
   appear in parentheses at most once.
2. **Never a paraphrase.** The SQL and YAML are read from the repository at `main`; the LangGraph
   graph is derived from the same IR the engine compiles, and `tabs/agents/lib/engineering.test.ts`
   compares its node names against a real `buildGraph`, so a rename in the engine fails the test
   rather than quietly changing the picture.
3. **Say why, never nothing.** `sealView` refuses a section with no artefact and no reason, an
   artefact with no body and no note, and a link that does not resolve and does not say why.
4. **Never present an uncommitted path as committed.** Every adapter passes the repository's
   tracked-path set to `gitSection` (which intersects its file list with it) and to `sealView`
   (which throws on any artefact `repoPath` outside it), so the rule is structural rather than one
   adapter remembering to filter.
5. **The panel never shows what the caller could not fetch.** Each adapter re-applies the
   repository's own membership rule: a data product visible outside its domain still shows only its
   own model file to a non-member, and the export is offered as unavailable with the reason. The
   Dagster link is gated by the tool's own `minRole` for the same reason.

`UnderTheHood` loads `GraphDiagram` through `next/dynamic` with `ssr: false` — the panel is mounted
on five surfaces and only one kind has a graph, so `@xyflow/react` and its stylesheet must not ride
along in the other four bundles.

## Connection credentials — durable, encrypted (2026-11-23)

Until this change the credential store (`core/infra/secrets.ts`) was an in-process Map: every os-ui
restart lost every connection credential, and the os-ui-worker never saw any. Now:

- **Where**: one Kubernetes Secret per credential ref in a DEDICATED namespace
  (`osUI.connectionSecrets.namespace`, default `<release>-conn-secrets`, created by the chart, no
  pods), named `os-conn-secret-<ref>-<hash>`, labelled `app.kubernetes.io/managed-by=os-ui`,
  `app.kubernetes.io/component=connection-secret`, `os.connection-id=<ref name>`.
- **Least privilege**: RBAC has no label selectors and `create`/`list` take no `resourceNames`, so a
  Secret grant is always namespace-wide — hence the dedicated namespace. Role
  `os-ui-connection-secrets` there grants get/list/create/update/delete on `secrets` to the `os-ui`
  and `os-ui-worker` ServiceAccounts. Neither holds any Secret READ right in the release namespace
  (the software scanner's write-only payload rule lives in its own namespace, `<release>-scans`;
  `docs/components/software-scanner.md`). The worker now has its OWN ServiceAccount
  `os-ui-worker`: its Role reads platform rows (deployments/statefulsets/daemonsets, pods/services,
  CNPG clusters), deletes (only) CronJobs (the pre-B2 data-sync cleanup) and gets two named
  ConfigMaps (trino-access-rules, the restore-drill status); and it is an extra subject of exactly
  the scoped Roles its MCP tools use — os-ui-backup-status, os-ui-velero-backups, os-ui-apps-runner,
  os-ui-software-scanner, os-ui-software-checks (`_worker-rbac.tpl`). Never the main `os-ui` Role (no
  CronJob create, no scaling, no external-connector Secret rule). Warehouse catalog registration stays
  os-ui-only. `check-worker-env.mjs` traces the imports from `worker/agent-runs.ts`, and every module
  that calls the Kubernetes API must be mapped there to the Role covering it (or denied with a reason).
- **Dev (operator step, once)**: the CI account cannot create namespaces, and Helm will not adopt one
  it did not create, so on dev `agentic-os-conn-secrets` is operator-owned
  (`scripts/dev/manifests/namespaces.yaml`) and `values.dev.yaml` sets
  `connectionSecrets.createNamespace: false`; `ci-rbac.yaml` gives CI Secrets + Roles/RoleBindings there
  only (RBAC escalation prevention needs the Secret verbs to create the store's Role). Before the first
  dev deploy of this change: run `scripts/dev/ci-kubeconfig.sh` with the ADMIN kubeconfig (it re-applies
  both manifests). Prod deploys with the operator's admin kubeconfig need nothing extra.
- **Keys — envelope encryption with key providers (2026-11-24)**: values are sealed under a random DATA
  key; a pluggable KEY PROVIDER wraps it — `builtin` (default; `os-secrets-encryption-key` is the master
  key; a one-time RECOVERY KEY saved offline is an explicit OPTION — the admin chooses "No recovery key" or
  "Recovery key" (only its verifier is stored), 2026-11-26), `stackit`
  (STACKIT KMS), `eso` (GitOps: the master key from STACKIT Secrets Manager), and stubs for AWS KMS /
  Azure Key Vault / Google Cloud KMS. Chosen in the install wizard (`/onboarding/encryption`, setup
  step 2) and **Platform → Encryption keys** (health, recovery choice, rotate, switch, test restore, unlock,
  start over after a lost master key — affected connections then read needs-reconnect).
  Every change needs a fatal OPA decision, re-asks the admin's password and is audited; the recovery key is confirmed by typing it back; KMS calls go through the adapter door core/adapters/stackit-kms; rotate/switch/unlock verify every new wrap
  before they commit. A provider that cannot unwrap leaves the store LOCKED (nothing served or saved)
  until an admin unlocks it. The key record `os-conn-keyring` lives in the conn-secrets namespace (no new
  RBAC) and holds wrapped keys only. Restore runbooks (builtin / stackit / eso):
  [`docs/ops/connection-keys.md`](../ops/connection-keys.md). The prod release smoke test fails while the
  master key is `builtin` and no recovery choice was made — either choice passes (`--allow-unrecoverable-conn-key`).
  The key record is HMAC-signed under the builtin key (tampering → locked); a missing record over
  data-key-sealed credentials fails instead of minting a new key; an unreachable provider is
  `unavailable` (retried), not locked. *Fingerprints* stay keyed by the builtin key, so a data-key
  rotation does not change them.
- **Encryption**: values are sealed app-side (AES-256-GCM, AAD = the ref) under
  `OS_SECRETS_ENCRYPTION_KEY` from `os-secrets-encryption-key` in the RELEASE namespace (a pod reads
  `secretKeyRef`s from its own namespace; key and ciphertext never share a namespace). We do not rely
  on etcd encryption: STACKIT's public SKE docs do not say whether Secrets are encrypted in etcd at
  rest. **Honest limit**: a chart-generated key is itself a Kubernetes Secret in the same etcd —
  sealing protects against the ciphertext namespace being read, listed or backed up on its own, not
  against someone who can read both namespaces or all of etcd. For that, source the key from STACKIT
  Secrets Manager through ESO (`existingSecret` / `externalSecrets.managed`) — recommended for prod.
  Fingerprints are HMAC-SHA256 under a key derived from the same secret.
- **Backups**: the key Secret carries `velero.io/exclude-from-backup` (Velero's `excludedResources`
  works per resource TYPE, so the per-object label is the mechanism); `deploy/velero/values.yaml`
  backs up the conn-secrets namespace. No backup holds key and ciphertext together — so a restore
  needs the key from its own source; with a chart-generated key that was not kept elsewhere, restored
  credentials read "unreadable" and connections need a reconnect.
- **Rotation**: put the old key in `osUI.connectionSecrets.previousKeysSecret`, then change the key.
  The store re-seals every value under the current key on refresh and reports how many are still
  under a previous one (`secretStoreStatus().sealedUnderPreviousKey`). Nothing rotates silently.
- **GitOps**: `osUI.connectionSecrets.gitops: true` makes the render fail unless the key comes from
  `secret`, `existingSecret` or ESO (a GitOps render cannot keep a generated key).
- **No silent fallback**: `OS_SECRETS_BACKEND=kubernetes` + `OS_SECRETS_NAMESPACE` are set explicitly
  by the chart. Configuration errors (no key, unknown backend, no namespace) are permanent `failed`.
  A store that cannot be READ at boot is `unavailable`: writes throw `SecretStoreUnavailableError`,
  `/api/status` and `/api/health` (`connectionSecrets`) say so, and the refresh timer retries with
  backoff (5 s → 5 min) until it answers — a transient API blip heals without a restart. The health
  probe does not go red for it (liveness shares the endpoint; a restart would not fix RBAC).
- **Consistency**: the backend is the truth, by Kubernetes `resourceVersion` — never by wall clock.
  Writes are conditional on the version last seen. A person's explicit save re-reads and overwrites
  on a conflict; a silent OAuth token refresh ADOPTS the token set another pod stored first (rotating
  refresh tokens). A failed write stays cached, is never dropped by a refresh, is retried on every
  refresh, and is a health warning until it lands; create/rotate/connect/OAuth-app paths await it
  and refuse to report success otherwise.
- **Freshness**: hydrated at boot in both pods, re-listed every 15 s, and by the worker at most 5 s
  before an agent tool reads connections.
- **Migration**: connections whose credential was lost before this change read `needs-reconnect` and
  are listed in Monitoring → Platform (one alert per connection, addressed to its owner) plus a
  `/api/status` count; an OAuth app (Google/Microsoft) whose client secret is gone raises a critical
  alert there too. Health texts carry counts only; refs go to the log and the admin-only view.
- **Checks**: `scripts/check-connection-secrets-chart.mjs` and `scripts/check-worker-env.mjs` (in
  `os-ui/scripts/gate.sh`); `core/infra/key-manager.test.ts`, `tabs/admin/lib/encryption-keys.test.ts`,
  `scripts/tests/conn-key-check.test.sh`, `scripts/tests/conn-key-secrets-manager.test.sh`.
- **Workload writes in the release namespace (2026-11-28)**: os-ui used to hold `patch` + `update` on
  every Deployment and StatefulSet there, and `create` on CronJobs — enough to give any platform workload
  a new image, ServiceAccount, env or volume, i.e. every Secret in the namespace. Now:
  - RBAC (`os-ui.yaml`, names in `_os-ui-workload-rbac.tpl`): read deployments/statefulsets/daemonsets;
    `patch` the `/scale` subresource of the components the Platform page toggles (by name; the list is
    pinned to `REGISTRY` by `tabs/admin/lib/platform-rbac.test.ts`); `patch` the `trino` Deployment only
    (external connectors on). No `update` of any workload, no Pod write, no exec.
  - Admission (`os-ui-workload-admission.yaml`, policy `<release>-os-ui-workload-shape`, Deny, failurePolicy
    Fail, bound to the os-ui and os-ui-worker ServiceAccounts in the release namespace): a pod-template
    change may touch only the provider credential env of the `trino` container (each a secretKeyRef to a
    `trino-ext-*` Secret, key = name; names = every provider's `secretMaterial.envVars`, pinned by
    `k8s-registration.test.ts`) and the rollout annotations; a CronJob must be the agent-schedule shape
    (`osUI.scheduleCronImage`, no token, no volume, only the runtime-token secretKeyRef); a Job must be
    exactly the zot-users reconcile (registry on: image, command, env, labels, pod/container securityContext,
    the one template ConfigMap mount — no subPath, default mode, no items — no probes, hooks or workingDir);
    a Secret write must be an Opaque `trino-ext-*` Secret; os-ui creates no Pod/Deployment/StatefulSet/
    DaemonSet/ReplicaSet and deletes only `agent-schedule-*` / `data-sync-*` CronJobs (and no Job).
  - ConfigMaps: `patch` of `trino-catalog` only (plus the named `trino-access-rules` / restore-drill rules);
    the namespace-wide create/patch/update it held could rewrite opa-policy, egress-proxy-config, the LiteLLM
    config, git-daemon hooks, trino-config or zot-config-template. Secrets: still namespace-wide `create` +
    `update` (unnameable) but fenced by the policy; no `get`/`list` (#403) and no `delete` — a removed
    catalog's `trino-ext-*` Secret is blanked by PUT.
  - The registration's env patch is a **strategic-merge** patch (`k8s()` takes `{ patchType }`): the JSON
    merge patch it used replaced the whole `containers` list and the API server refused it (422 "image:
    Required value"), so every keyed warehouse registration failed. The secretKeyRef is `optional`, so a
    removed catalog's deleted Secret no longer stops Trino from starting.
  - Checks: `scripts/check-os-ui-workload-rbac-chart.mjs` (gate.sh) and
    `scripts/tests/os-ui-workload-admission.kind.sh` (CI, kind), which runs os-ui's own code as the os-ui
    ServiceAccount (`os-ui/scripts/workload-rbac-probe.ts`) and 40-odd refusals.
  - Dev: the CI account may update/delete admission policies by name only — `ci-rbac.yaml` lists the new
    one; re-apply it (`scripts/dev/ci-kubeconfig.sh` with the ADMIN kubeconfig) before the first dev deploy.


## FAQ

**Where are the keys?** Server-side only. Langfuse, LiteLLM and the Kubernetes token are
read from existing Secrets and never shipped to the browser or put in a model prompt.

**How do I point a surface at a different backend?** Every backend URL is an env value —
see `os-ui/core/kernel/config.ts` for the authoritative list and the chart's
`templates/base/os-ui/os-ui.yaml` for where they are set.

**Is MCP a second implementation?** No. The MCP endpoint dispatches through the same
`core/mcp/handleRpc` and the same governed libraries as the UI, with the same role floors
and the same OPA checks.

## Connecting Google Drive or OneDrive (operational notes)

Both are **per-user OAuth**: an admin registers the provider app once, then each
person consents for themselves. An admin cannot connect Drive on someone's
behalf — the token is owner-scoped and owner-only, enforced in code.

**Register the app at Connections → Sign-in apps (Google & Microsoft)** (`/platform/oauth-apps`). The redirect URI the OS sends
is `<public-url>/api/connections/oauth/<google|microsoft>/callback`, and it must
match byte for byte.

**Microsoft: the Azure app must be MULTI-TENANT.** The OS authenticates through
the `/common` endpoint. A single-tenant app there is rejected with
`AADSTS50194`, surfaced as a generic `invalid_request`. Set supported account
types to "any organizational directory", or `"signInAudience":
"AzureADMultipleOrgs"` in the manifest. Multi-tenant governs which directories
*could* authenticate; who actually gets in is still gated by consent.

**Scopes are read-only and minimal:** `drive.readonly` for Google;
`Files.Read` + `offline_access` for Microsoft. `offline_access` is what makes a
refresh token available, so without it a connection dies after an hour.

**If the exchange fails**, check the client **secret value**, not the secret ID —
Azure shows the value once and the ID looks plausible. The OS now forwards the
provider's code as `drive_detail`; `AADSTS7000215` means a bad secret.

**Known limits.** The connector reads the signed-in user's own drive. A Google
**Shared Drive** returns empty, because the Drive query does not send
`supportsAllDrives`/`includeItemsFromAllDrives`. A **SharePoint or Teams**
library is not reachable at all — the OneDrive connector calls `/me/drive`.
Folder scope needs a Graph **item id**, not a path, despite the field label.

## The app-building harness (`SOFTWARE_BUILDER`) — added by night-2 stream H

The Software tab ships **two** builders. The default is unchanged; the second is opt-in.

| | `spec` (default) | `agentic` |
|---|---|---|
| What it does | one reasoning-model turn fills a declarative `AppSpec`, plus up to two validator-seeded repair turns | a bounded **planner → coder → build → reviewer** loop that writes a real Vite/React tree |
| Compile loop | none | the existing in-process gate every iteration, diagnostics fed back verbatim |
| Grounding | the app's grants and story titles | a grounding pack: story specs, dataset **real columns + up to 5 real sample rows**, metric definitions, the SDK and UI API surfaces **extracted from `core/app-sdk` / `core/app-ui` source**, design tokens, one exemplar, the Tier-2 constraints |
| Definition of done | the validator accepted the spec | acceptance checks **derived from the user stories**, scored with evidence |
| Bound | 3 attempts | 4 iterations, plus a no-progress and a coder-error stop |
| Writes | `setAppSpec` | the normal governed commit door (`commitToApp`), as the signed-in user, compile-gated before any write |

**Environment.** `SOFTWARE_BUILDER` = `spec` (default) or `agentic`; anything else resolves to
`spec`. `LITELLM_CODER_MODEL` optionally pins the new `coder` model role — empty means `coder` falls
back to the reasoning tier, so enabling the loop needs no model change. Chart keys:
`softwareBuilder.mode` and `softwareBuilder.coderModel`.

**Where it lives.** `os-ui/tabs/software/lib/builder/**` (grounding, acceptance, build tool, loop,
prompts, dispatch) and `os-ui/tabs/agents/lib/builtin/appsmith.ts` — the `os.appsmith` built-in
system as a real `system.yaml` (planner → coder → reviewer, three guarded handoffs on declared
boolean channels, `commit` as the build tool, `decide_deploy` deliberately not granted). The Build
dispatch consults the flag in **exactly one** guarded line, in
`tabs/software/lib/platform-mcp.ts` `case 'build_software'`.

**What is NOT true yet.** The route and render acceptance checks are **static inspection of the
TypeScript AST** — strong enough that a comment or a string naming `os.records.add` fails, but not
rendering: the evidence string says `static check (AST)` on every line, and jsdom/screenshot
rendering inside the loop is backlog. There are no story-derived **runtime** tests, and no
model-quality evals — so the "harness vs model" split that motivated this work is measured on the
harness side only. Three governance limits are recorded rather than implied: the rest of the
platform-MCP write surface is still invisible to the agent hold gate (`commit` is fixed; the other
thirteen are pinned by a test and handed to the software stream); sample-value masking is a column-
NAME heuristic because the OS has no column-classification facility, and there is no trace redaction
on that path; and builder model calls are still tagged `tab:assistant` because `assistantComplete`
has no tab/run option.
