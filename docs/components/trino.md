# Trino — the engine every data product executes on, as the acting principal

**What it is:** Apache Trino (Apache-2.0), one coordinator-as-worker pod, Iceberg connector against
the Polaris REST catalog, object storage underneath (the bundled MinIO on the laptop, dev and production today; STACKIT Object
Storage on the managed STACKIT profile). Every read and every write of a governed mart goes through it. There is no second door:
no embedded DuckDB on a governed table, no direct object-store read from the UI.

Chart: `charts/sovereign-agentic-os/templates/extensions/lakehouse/trino.yaml`, values `trino.*`.

## The one rule: Trino's session user IS the OS principal

Nothing in this stack queries Trino as a shared service identity. Every path sets the Trino session
user to the identity the OS resolved server-side from the signed session, so Trino's own governance
— the OPA plugin's row filters, column masks and the hard deny on a foreign `personal_*` schema —
applies to the acting person, not to a proxy.

### Who runs as whom

| Path | Code | Connects as | Trino session user (the governed identity) |
|---|---|---|---|
| OS read: `query_data`, dataset preview, profile, DQ probe, metric explore, catalog | `core/infra/governed.ts` `queryRun` → query-tool `/query` | the service bearer (os-ui → query-tool) | `readPrincipalFor(sql, user)` — the caller's **first domain**, flipped to the caller's **uid** when the SQL touches their own `personal_<uid>` lane (even the owner is denied their own personal table under a domain principal) |
| OS write: Silver / Gold CTAS, publish, sync slices | `core/infra/governed.ts` `executeRun` → query-tool `/execute` | the service bearer | `identity.principal` = `user.domains[0] ?? user.id`; `execute_guard.py` re-validates the statement allowlist and the role floor before Trino sees it |
| **dbt in a Dagster run pod** (engine rebuild B1–B3) | generated `profiles.yml` + `dbt-trino` | `user: {{ env_var('TRINO_USER', 'dbt-runner') }}` | **`impersonation_user: {{ env_var('OS_PRINCIPAL') }}`** — the schedule's principal, the maintenance schema's owner, or what the OS passed on an explicit launch, injected per run through the `dagster-k8s/config` run tag |
| **dlt landing of a database sync** (WP-49) | the repo's `data/dagster/definitions.py` (dlt `sqlalchemy` destination over the `trino` dialect) | — | the run's principal (`DESTINATION__SQLALCHEMY__CREDENTIALS__USERNAME`, set from the job's `os/principal` tag) |
| Dagster sensors (`os_quarantine`, `os_principals`) | `repo.py` | — | **never touch Trino**: they read the Dagster instance and the OS repo index (runtime bearer) |
| repo-sync sidecar | `repo-sync.sh` → `os_projects.dbt_parse` | — | **never touches Trino**: `dbt parse` renders the repo under an allowlisted environment with `OS_PRINCIPAL=repo-sync` as a render-only placeholder |

**Authentication (WP-14).** With `trino.auth.enabled` Trino serves TLS on 8443 and authenticates
clients with the PASSWORD file authenticator; `svc-os-ui`, `svc-os-worker` and
`svc-dagster-runner` may act for someone else only as OPA's `ImpersonateUser` rules allow
(`policies/trino_impersonation.rego`). The client-by-client order is in
[trino-cutover.md](trino-cutover.md).

`profiles.yml` contains **no credential value** — only `env_var()` calls. The run pod's environment
supplies them; the repository is readable by anyone who can clone it.

## Access control: TWO chained system access controls

Trino accepts a list of system access controls and **every one of them must allow**, so adding a
second can only narrow the policy. With `trino.accessControl.enabled` (default **true**) the chart
writes:

```properties
# trino-config → config.properties
access-control.config-files=/etc/trino/access-control-opa.properties,/etc/trino/access-control-file.properties
```

| File | What it decides | Where it comes from |
|---|---|---|
| `access-control-opa.properties` | `access-control.name=opa` — row filters by domain, column masks by sensitivity, the foreign `personal_*` deny | `policies/trino.rego`, the same OPA that governs agent tools |
| `access-control-file.properties` | `access-control.name=file`, `security.config-file=/etc/trino/access-rules/rules.json` — **impersonation** and **schema ownership**, the two things the OPA plugin cannot express | `rules.json` (below) |

### `rules.json` — generated, never hand-written

One shape, two renderers, one test that keeps them equal
(`core/infra/trino-rules.test.ts` → "the chart bootstrap IS this generator…"):

1. **The chart's bootstrap** (ConfigMap `trino-access-rules`, rendered by Helm). It bounds
   impersonation by the SHAPE of an OS id and leaves ownership exactly as it is without the file —
   `{"owner": true}`, full privileges. Closing ownership here would deny every CTAS the OS already
   runs on a fresh install, before the OS has said anything about membership.
2. **The OS's reconciled file** (`core/infra/trino-rules-server.ts`, enabled by
   `TRINO_ACCESS_RULES=true`). os-ui enumerates domains and users (`tabs/admin/lib/users.ts`) and
   PATCHes the same ConfigMap key. Trino re-reads the file within `security.refresh-period`
   (default 30 s) — **no pod restart, no roll**. The volume is mounted as a directory, not a
   `subPath`, because only a whole-ConfigMap volume is refreshed by the kubelet.

   **When the env var is set, exactly.** `TRINO_ACCESS_RULES` renders under
   `trino.enabled AND trino.accessControl.enabled AND trino.opa.enabled` — character for character
   the gate the `trino-access-rules` ConfigMap itself renders under. It is deliberately **not** gated
   on `osUI.dataProjectGit`: the two flags are independent (B4 turned `dataProjectGit` on by
   default, but an operator may still opt out of it for a release, and the schema-ownership rules
   must keep applying), an install with access control off used to log "ConfigMap does not exist" on
   every boot (L-5), and before the gates were aligned a default install shipped the permissive
   bootstrap with nothing ever reconciling it (review B3-review-H-1).
   `scripts/check-trino-rules-chart.mjs` renders four value sets and asserts the two gates agree.

   **Three triggers** (`startTrinoRulesReconciler`, review B3-review-H-2/H-3):

   | Trigger | When | Why it exists |
   |---|---|---|
   | boot | once, as the process starts | the bootstrap file is open until the first pass lands |
   | event | every user / domain / membership write | the kernel `directory-changed` event (`core/kernel/events.ts`) that `tabs/admin/lib/{users,domains}.ts` emit from their one write-through; debounced (2 s) and serialised, so a bulk import is ONE reconcile |
   | periodic | every `trino.accessControl.reconcileIntervalMinutes` (default 10), jittered | A hand edit, or a GitOps renderer (no `lookup`), can put the bootstrap back and emits no OS event. (`helm upgrade` no longer does: once the OS has stamped `os.sovereign/rules-sha256`, the chart renders the live rules back, so Helm 4's server-side apply sees no field conflict on `.data.rules.json` and nothing is reset — `scripts/tests/trino-access-rules.kind.sh`.) This pass is a GET plus a byte compare when nothing drifted. |

   A write path never imports the reconciler and `core/` never imports a tab: the stores emit, and
   `instrumentation.ts` is the only subscriber.

   **When it fails** the reconciler retries 3× with exponential backoff (capped at 30 s), records a
   typed outcome (`ok`/`code`/`detail`/`at`) and publishes it on **Platform → Components & Health**
   as the `Trino access rules` row — red when the last attempt failed, and red when the last
   SUCCESS is older than twice the repair interval (the loop itself is gone). A failed reconcile is
   not cosmetic: it means the permissive bootstrap is what Trino is enforcing.

   **The chart's seed writers.** The post-install Jobs that build the demo each create and fill ONE
   schema: `dbt-build` as `dbt.trino.user` in `dbt.trino.schema`, and `northpeak-marts-init` as
   `marts.trino.user` in `marts.schema`. They run after os-ui has booted and reconciled, so on a
   **fresh install** the enumerated file would deny their `CREATE SCHEMA IF NOT EXISTS`. This
   happened on the first dev install (2026-11-20). The chart passes them as `TRINO_SEED_WRITERS`
   (`user:schema,…`, rendered only for enabled Jobs). The generator makes each writer the owner of
   **exactly that one schema**, with table privileges in it and nothing else, placed after the
   personal-lane rules so that a writer can never be granted a `personal_*` schema. **A writer never
   owns a real domain's schema.** When a domain already owns that schema, or one is created later
   (every directory write reconciles again), the writer rule is not written, and only the domain's
   principals own the schema. A seed Job that writes into a real domain runs as that domain's
   principal instead. **That is the chart default:** `dbt.trino.user` and `marts.trino.user` are
   `sales`, the domain principal of `sales`, so a fresh install builds the demo with no writer
   exception at all. The writer rule matters only when an operator points a seed Job at a schema
   that no domain owns. Proof: a real
   Trino on kind evaluates the generated file (`scripts/tests/trino-seed-writers.kind.sh`). It
   shows that the Jobs may create and fill `sales` and nothing else, and that they are denied
   without the writers (the negative twin).

What the enumerated file says (`core/infra/trino-rules.ts` `buildTrinoRules`, first match wins):

```
impersonation:
  dbt-runner → ^(amir|bea|cleo|finance|sales)$   allow      # exactly the OS's principals
  dbt-runner → .*                                 DENY
  (.*)       → $1                                 allow      # anyone may be themselves
  .*         → .*                                 DENY       # and nobody else
schemas:
  (amir|bea|sales) → ^sales$          owner: true           # a domain schema: the domain + its members
  amir             → ^personal_amir$  owner: true           # a personal lane: its owner only
  <catch-all>                         owner: false
tables:
  (amir|bea|sales) on ^sales$          SELECT INSERT DELETE UPDATE OWNERSHIP
  anyone on ^sales$                    SELECT                 # row filters + masks stay OPA's job
  amir on ^personal_amir$              SELECT INSERT DELETE UPDATE OWNERSHIP
  anyone on ^personal_amir$            (none)                 # never re-open a foreign lane here
  <catch-all>                          SELECT
```

Properties the tests assert, not the comments:

- the dbt service user can become an OS principal and **nothing else** — not `root`, not `trino`,
  not `sales2`, not `admin; drop`, not a deactivated user;
- **no other user** can become another identity at all;
- a `finance` member cannot own the `sales` schema, and a personal lane has exactly one writer;
- the file is byte-stable (input order does not change it) and **carries no secret** — it is a
  ConfigMap, visible to anyone who can read it, and nothing but identifiers and regexes goes in.

Schema naming, for the avoidance of doubt: the OS's schemas are `personal_<uid>` and the
**sanitized domain name** (`store-fqn.ts` `domainSchema`) — there is no `<domain>_silver` /
`<domain>_gold` pair. Layers are table prefixes (`silver_orders`, `gold_order_customer`), not
schemas.

### What is NOT true yet (read this before trusting impersonation)

The chart does **not** set `http-server.authentication.type`, so **Trino does not authenticate
clients**. The session user is therefore *asserted* by the client, not proven — and an
`impersonation` rule distinguishes an authenticated `original_user` from a claimed `new_user`. Until
authentication is enabled, the rules file is a correct, tested, deployed **narrowing** that has
nothing to bite on for the impersonation section: what actually keeps the claim honest today is the
network boundary (NetworkPolicies, and the service bearer between os-ui and query-tool) plus the
fact that every principal is resolved server-side from the signed session and never from a request
body. The schema-ownership rules DO bite immediately, because they match on the session user.

### Enable real impersonation — the procedure

**This is a deploy decision with a new secret in it.** Nothing below is on by default and nothing
below is done by the OS; an operator does it, in this order.

**How `profiles.yml` actually gets its `password:` key — this is NOT a Jinja guard.** An earlier
version of this page described a `{% if env_var('TRINO_AUTH_METHOD', 'none') != 'none' %}` block
inside the file. There is no such block, and there could not be: `method:` has to AGREE with
whether `password:` is present at all, and dbt-trino's `none` method rejects a `password` key
outright, so the decision cannot be deferred to the parsing pod. The generator makes it instead
(`os-ui/tabs/data/lib/dbt/project.ts`, `renderProfiles`):

- `method:` is written as a **literal** from `config.trinoAuthMethod` (`TRINO_AUTH_METHOD`,
  default `none`) — deliberately not `{{ env_var(...) }}`, because only the generator knows what it
  emitted (deviation B4-review E-3);
- when that method is `none`, the function **returns the document unchanged** and there is no
  `password:` line anywhere in the file;
- otherwise it splices exactly one line after `user:`, at the same indentation:
  `password: "{{ env_var('TRINO_PASSWORD') }}"` — with **no `''` default**, so a missing secret
  fails loudly instead of connecting as nobody.

Everything else (`host`, `port`, `user`, `impersonation_user`, `http_scheme`, `catalog`) stays an
`env_var()` call, resolved in the pod. Only `env_var()` ever appears as a VALUE — a literal
password in a repo anyone in the domain can clone is not a path the generator offers.

1. **Pick an authenticator.** Add to the Trino coordinator's `config.properties`
   (`templates/extensions/lakehouse/trino.yaml`):
   `http-server.authentication.type=PASSWORD`, plus a `password-authenticator.properties`
   (`password-authenticator.name=file`, `file.password-file=/etc/trino/password.db`). `JWT` or
   `OAUTH2` work the same way for the rules file; PASSWORD is the smallest step.
2. **Allow it over the cluster-internal protocol.** Either terminate TLS on the coordinator
   (`http-server.https.*`) and set `TRINO_HTTP_SCHEME=https` everywhere, or — in-cluster only, with
   the NetworkPolicies in place — set
   `http-server.authentication.allow-insecure-over-http=true`. Trino refuses PASSWORD over plain
   HTTP without it.
3. **Create exactly two credentials** in a Kubernetes Secret (never in values.yaml, never in the
   repo): one for `trino.accessControl.serviceUser` (`dbt-runner`) and one for the OS's query path
   (the query-tool's `TRINO_USER`). Hash them into the password file with `htpasswd -B -C 10`.
4. **Mount them, then REGENERATE THE PROJECT.** `TRINO_PASSWORD` from that Secret into (a) the
   Dagster **run pod** — add it to the code location's `env` in `values.yaml` so
   `includeConfigInLaunchedRuns` propagates it — and (b) the **query-tool** Deployment.

   `TRINO_AUTH_METHOD` goes somewhere else, and this is the step that is easy to get wrong: it is
   read by **os-ui and os-ui only**, not by the run pod, not by the query-tool and **not by
   `os-ui-worker`**, because os-ui is the only process that GENERATES `profiles.yml`. Setting it on
   the run pod changes nothing at all — the pod reads a file that was already written. Setting it on
   the worker changes nothing either, and for a sturdier reason: the worker mounts **no `os-repos`
   volume** and is not even given `DATA_PROJECT_GIT`
   (`templates/base/os-ui/_os-ui-env.tpl` — the PVC is ReadWriteOnce, so it can only be attached to
   one Deployment), so it cannot regenerate or commit anything. The chart has no value for
   `TRINO_AUTH_METHOD` today, so set it as an environment variable on the **os-ui** Deployment the
   same way any other os-ui env var is set.

   **And it only takes effect on the next regeneration, which is a COMMIT.** `profiles.yml` is a
   file in each domain's data-project repository, produced by `generateProject` and written by
   `commitDataProject`. Changing the env var does not rewrite the committed file; the next
   regeneration does, and it commits only because the tree hash moved. Two ways to trigger one,
   in order of preference:

   - **Restart os-ui.** The boot reconcile (`tabs/data/lib/dbt/boot-reconcile.ts`) regenerates and
     commits every discovered domain's project, which is exactly this. Since you are changing a
     Deployment's env in this step anyway, the rollout IS the trigger — but **it can legitimately
     do nothing**, so confirm it in the log (`[data-projects] boot reconcile`) rather than
     assuming. Two outcomes are not a regeneration:
     `boot reconcile SKIPPED — the dataset registry is 'failed'|'pending', not 'hydrated'` (the
     durable mirror was not readable, so the reconcile refuses to act on a registry it could not
     verify — restart again once the mirror is up), and a per-domain `failed` line. A domain that
     appears in neither `committed` nor `failed` had nothing to change — which, right after this
     step, means its `profiles.yml` did **not** get the new method and something is wrong.
   - **Any dataset write** in a domain regenerates and commits that ONE domain's project. Use this
     only to fix up a single domain; it leaves the others on the old `profiles.yml`.

   Until a regeneration lands, the repositories still carry `method: none` with no `password:`,
   and every dbt run will fail authentication the moment step 1 is live. Verify before moving on:
   `git -C <repo> show HEAD:profiles.yml | grep -E 'method:|password:'` must show your method and
   exactly one `password: "{{ env_var('TRINO_PASSWORD') }}"` line.
5. **Check the user alignment first.** The run pod's `TRINO_USER` MUST equal
   `trino.accessControl.serviceUser`, because that is the only `original_user` the generated
   impersonation rule lets become an OS principal. A mismatch is invisible today (nothing
   authenticates) and a hard denial the second you finish step 1 — exactly the trap review
   B3-review-H-5 found, with `TRINO_USER: dbt-sales` against `serviceUser: dbt-runner`.
   `scripts/check-trino-rules-chart.mjs` now fails the gate on that mismatch.
6. **Verify.** `dbt-runner` must be able to become `sales` and must NOT be able to become `root`
   (see "Verify it in a cluster", step 4). Until step 1 is done, both succeed, because there is no
   `original_user` to match.

### What is NOT true yet (the engineering view's Trino tab)

The "Under the hood" panel has **no Trino tab yet**. The compiled SQL the OS runs, the catalog and
schema, the principal it impersonates and a bounded "preview as me" are specified (checklist T10)
and deliberately not built: a preview button that forgets the query budget is a live incident. Until
it lands, a KPI's and a dashboard's panel say in their own words that the number is produced by
compiling the measure to SQL and running it **as you** on Trino, and the SQL itself is visible in
the Metrics explorer rather than in the panel.

## Verify it in a cluster

```sh
# 1. The chained access controls are what Trino loaded.
kubectl -n agentic-os exec deploy/trino -- cat /etc/trino/config.properties | grep access-control
kubectl -n agentic-os exec deploy/trino -- cat /etc/trino/access-rules/rules.json | head -20

# 2. The OS reconciled the file (look for the boot line, then the ConfigMap).
kubectl -n agentic-os logs deploy/os-ui | grep 'trino access rules'
kubectl -n agentic-os get cm trino-access-rules -o jsonpath='{.data.rules\.json}' | python3 -m json.tool | head

# 3. A refresh really is picked up without a restart: patch the ConfigMap, wait
#    security.refresh-period, and watch the decision change — no pod age change.
kubectl -n agentic-os get pod -l app.kubernetes.io/component=trino -o wide

# 4. Impersonation, once authentication is on: dbt-runner may become `sales` and must NOT
#    become `root`.
#    (Without authentication both succeed, because there is no original_user to match — see above.)
```

## Known limits (follow-ups, not news)

- **A governed READ runs as the caller's first domain, not as the person.**
  `readPrincipalFor(sql, user)` resolves to `user.domains[0]` for anything outside the caller's own
  `personal_<uid>` lane. So two people in the same domain are indistinguishable to Trino on a
  domain-schema read, and a person in two domains reads as whichever one sorts first in their
  membership list. Row filters and column masks are therefore evaluated for the DOMAIN, not for the
  individual. This is pre-existing (it predates the engine rebuild) and it is a **follow-up**, not
  something B3 changed: making the read run as the uid needs per-user grants in `trino.rego` and a
  per-user Trino credential, which is the same deploy decision as the impersonation procedure
  above. The WRITE path has the same shape (`identity.principal = user.domains[0] ?? user.id`).
- The impersonation section of `rules.json` is inert until authentication is enabled (above).
- Column-level lineage is not derived from the manifest (deviation B3-6).

## If the rules were never reconciled

The chart installs a PERMISSIVE bootstrap `rules.json` so Trino starts; the OS replaces it from
real domain membership (`core/infra/trino-rules-server.ts`). Until the FIRST successful reconcile,
that bootstrap is the live file: impersonation is bounded only by the shape of a principal id, and
table ownership is OPEN. Such an install is governed by **OPA alone** — row filters and column
masks still apply, the file-based ownership layer does not (B4-review E-2).

This is visible, deliberately: Platform → Components & Health shows the `Trino access rules` row
**RED** (not amber) until the first success, with what is open and what to check. It used to be
amber, which read as a warm-up state — and a reconciler that never reaches the cluster stays in
exactly that state forever. Every failure code is retried, `no-cluster` and `no-configmap`
included, because at boot those are usually RBAC propagation and Helm's object ordering rather
than verdicts; the jittered periodic pass remains the long-horizon retry.

What to check when the row stays red: the os-ui Role grants `get` + `patch` on the
`trino-access-rules` ConfigMap (`resourceNames`-scoped), the ConfigMap exists, and
`trino.accessControl.enabled` + `trino.opa.enabled` are both on.

## FAQ

**Can a user run arbitrary SQL?** Reads: yes, through `query_data` / the Data tab, and Trino→OPA
governs every row and column — `guard_read` in the query-tool additionally refuses anything that is
not a single read-only statement. Writes: no free-text path. `/execute` accepts only the statement
shapes `execute_guard.py` allowlists, and the writes that matter are dbt models the OS generated
from structured specs. `/execute` itself is NOT gone (B4 kept it deliberately): besides the build
CTAS it carries `apply_quality_fixes`'s MERGE, physical deletes, the warehouse import, the
promote/publish CTAS and — the sixth path, missing from earlier revisions of this list
(B4-review L-6) — the **sync SLICE EXECUTOR**: with `DATA_PROJECT_GIT` off, and for any sync the
Dagster path does not cover, `tabs/data/lib/sync-run-server.ts` compiles one slice per run from
`sync-sql.ts` (a `delete`+`insert` for a cursor window, a `merge` for upsert keys, a full replace
for full-refresh) and sends it through `/execute` as the dataset OWNER, never a service principal.
That is why `execute_guard.py`'s allowlist includes those shapes and why the owner's identity is
resolved live (409 when it cannot be). Deleting the build CTAS specifically waits on the row-set
parity run in kind (checklist D15), because the honesty gate registers a version only after a real
apply+verify.

**Why does a build read as the builder and not as a service account?** Because a CTAS contains
reads, and a build that could read more than its author would be a privilege escalation with extra
steps. `connect_kwargs` in the query-tool is factored out and unit-tested for exactly this
invariant: the session user is the caller's principal, never the tool's identity.

**Resource groups?** `trino.resourceGroups.config` is Trino's own resource-group document
(file manager, https://trino.io/docs/476/admin/resource-groups.html), rendered unchanged. Groups
are selected by the client's `source`:

| Source | Group | Limits (concurrent / queued) |
|---|---|---|
| `os-ui/<domain>/<surface>` (query-tool, set by os-ui) | `global.domains.<domain>.<user>` | 2 / 40 per user (sized for a dashboard's fan-out), 8 / 200 per domain, 30 / 1000 for all domains |
| `query-tool/mcp` (the query-tool's MCP tools) | `global.other` | 2 / 20 |
| `dbt-trino-<version>`, `dagster/<domain>/…`, `os-seed/…` | `global.system` | 6 / 100 |
| anything else (untagged) | `global.other` | 2 / 20 |

The domain and user groups are created on demand from the named capture and `${USER}`, so a new
domain needs no edit. `<domain>` is the target domain sanitised like its Iceberg namespace
(`core/infra/trino-source.ts`); a caller with no domain gets `_none`, and a name longer than 48
characters is shortened to a prefix plus an 8-character hash. No os-ui query falls through to
`global.other`: the query-tool refuses an untagged `/query` or `/execute` with 400.

**Until WP-35** most Data-tab reads run as the domain principal, not the person, so the "per-user"
group `global.domains.<d>.<d>` is shared by those reads of the whole domain. Metrics and
dashboards already run as the viewer. The source is a scheduling input only; who may read what is
decided by OPA on the session user.

`trino.sessionProperties.rules` is the file session-property manager's document: domain-group
reads get `query_max_run_time=60s`, `query_max_execution_time=45s` and
`query_max_scan_physical_bytes=20GB` server-side; `global.system` gets 2 h. Writes are not bounded
here. These are defaults, which a client may override while OPA allows `SetSystemSessionProperty`
(the deny is WP-14).

Proof: `tests/lakehouse/limits.int.test.mjs` on the chart's Trino (`bash tests/lakehouse/up.sh`)
reads `system.runtime.queries.resource_group_id`, the QUEUED state of an over-limit query and
the session properties from QueryInfo.

## Licences

Trino: Apache-2.0. The Trino→OPA access-control plugin ships with Trino. `dbt-trino`, `dagster-dbt`,
dbt Core, Dagster: Apache-2.0. See `THIRD-PARTY-LICENSES.md`.
