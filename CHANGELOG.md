<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# Changelog

All notable changes to **Sovereign Agentic OS** are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project aims to follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This is **pre-beta** software: APIs, values, and surfaces may change between
`alpha`/`beta` pre-releases without notice.

## [Unreleased]

Entries after tag `os-ui-v0.9.38` (`3e5178422`).

- **FIX — pilot feedback from a self-hosted kind + Ollama (CPU) install, values and UI only (os-ui + chart).** (1) **Tool consoles behind a compressing upstream** (`/tools/langfuse/` gave `ERR_CONTENT_DECODING_FAILED`): Node's fetch decodes gzip/deflate/br/zstd, but the tool proxy forwarded the upstream `Content-Encoding` and the compressed `Content-Length`. It now asks upstreams only for codings fetch decodes (`Accept-Encoding: gzip, deflate, br`; Node 22.13's undici does not decode zstd), drops both headers when fetch decoded the body, and drops every hop-by-hop response header (`os-ui/core/infra/tool-proxy.ts`). (2) **LiteLLM no longer registers the MCP server `sovereign_query`** (`http://query-tool:8000/mcp`). query-tool is control-plane only by design: its NetworkPolicies admit os-ui and os-ui-worker, and its MCP tools run as the shared `query-agent` Trino user rather than the caller, so the gateway was never meant to reach it and only logged "Timeout while listing tools from sovereign_query". Governed SQL stays where it was (os-ui's data tools, as the caller). The chart test now fails if any LiteLLM MCP entry targets a Service whose ingress policy does not admit the gateway. (3) **Ollama embedding models** are registered and tested as `ollama/<tag>` (LiteLLM's `ollama_chat` cannot embed); chat models keep `ollama_chat`. (4) **The gateway rolls when `llmProviders.localModels` / `noProxy` change** (stale NO_PROXY sent local-model calls to the egress proxy, 403, until a manual restart): new post-install/upgrade/rollback hook `litellm-config-roll` writes a checksum of `litellm-egress-env` and the credentials Secret into the LiteLLM pod template (get + patch on that one Deployment; the subchart's own `checksum/config` already covers `proxy_config`). The first upgrade with it rolls the gateway once. (5) **Settings no longer shows "Agent core (Timeout)"**: the probe of `sample-agent:8000` (gone since the engine rebuild) and the dead `SAMPLE_AGENT_URL` config are removed; `/api/agents` reports the in-process engine. (6) **New value `osUI.llmChatTimeoutMs`** → `LLM_CHAT_TIMEOUT_MS` in os-ui and os-ui-worker, a whole number of ms from 1 to 2147483647, Node's timer maximum (render fails otherwise; a YAML number of a million or more renders as digits) and not above LiteLLM's `router_settings.timeout` (120 s by default, which cut slow models first). `docs/components/litellm.md` "Timeouts for slow models". (7) **Add a provider** takes optional max input / output tokens, written to the model's `model_info` (`max_input_tokens`, `max_output_tokens`, `max_tokens`); all 7 languages. (8) **Settings identity:** `OS_PROFILE` is rendered from `global.profile`, and new value `osUI.deploymentDomain` sets `OS_DOMAIN` (display only). `OS_TENANT` is deliberately not a value: it keys the tenant record and every audit row. Tests: `os-ui/core/infra/tool-proxy.test.ts`, `os-ui/tabs/admin/lib/llm-provider-register.test.ts`, `os-ui/tabs/admin/lib/services.test.ts`, `os-ui/tabs/admin/lib/mcp-registry.test.ts`, `scripts/tests/llm-providers-chart.test.sh`.
- **NEW — configurable branding from the Helm values (chart + os-ui).** `osUI.branding` sets the product name, short name, tagline, sign-in text, logo and icon (inline SVG ≤ 64 KB or a `configMapRef`), primary and accent colours (light/dark) and `locked`. With nothing set nothing renders and the OS looks exactly as before (chart render and mail output pinned by tests). Set, the chart renders ConfigMap `os-ui-branding`, mounts it read-only at `/etc/os-branding` on os-ui only, and adds a `checksum/branding` pod annotation; `values.schema.json` (new, partial) refuses non-`#rrggbb` colours, over-long strings, an oversize logo and unknown keys (no logo URLs). os-ui (`core/kernel/branding.ts`, `branding-model.ts`) falls back to the built-in value on any bad input and logs `[branding] …`; a logo is checked against an allowlist of static SVG elements and the SVG/XLink namespaces only (script, `<foreignObject>`, `<a>`, `<image>`, animation, any other prefix or namespace, event handlers, `javascript:`, external `href`/`url()`, `image-set()`, `@import`, backslash escapes and DOCTYPE/ENTITY are refused), and logos are only served by `/brand/logo.svg` and `/brand/favicon.svg` (sandbox CSP, `nosniff`) via `<img src>`. Name and logo reach the tab title, icon, sign-in/recover/bootstrap pages, sidebar, onboarding, About, verification and notification mail (escaped), the MCP OAuth page (escaped), MCP `serverInfo.title`, instructions and the `WWW-Authenticate` realm (ASCII-safe); `serverInfo.name` and all other ids stay. The seven catalogs use `{product}`/`{shortName}` instead of the literal name (a test fails if it comes back); the internal hint `tenant.localization.hint` is removed. Colours: os-ui derives the gold/teal token family from the brand, keeps brand text ≥ 4.5:1 and button text ≥ 3:1 (warns and adjusts, never rejects), and the remaining raw gold literals in the stylesheets, password meter and home illustrations now use tokens (`--on-gold`, `--on-gold-ink`, `--teal-on-dark` added). The tenant override is hydrated before mail, `/api/branding` and the MCP OAuth page render, so it holds right after a restart. Platform → Tenant settings → Branding now takes effect (display name, new accent picker) unless Helm `locked: true`, where it is read-only and the PATCH answers 409. Under a custom brand a fixed "Built on Sovereign Agentic OS" line shows (sidebar, sign-in, About). Not branded: PDF export, model prompts. Ops: `docs/ops/branding.md`; chart check `scripts/check-branding-chart.mjs` (in the gate).
- **FIX — the Data tab notices a missing layer table before promote or re-materialize, and says so plainly (os-ui; #422).** Found on dev on 2026-11-29: after the dev Polaris catalog lost its entries, a dataset still showed Bronze, Silver and Gold as built, and promote then failed with Trino's raw `SCHEMA_NOT_FOUND` error. Now one governed probe (`SELECT 1 … LIMIT 1`, run as you) checks the source table first (`os-ui/tabs/data/lib/table-presence.ts`). It tells four states apart and never mixes them: the table is missing, you may not read it, another error, or present. A missing or unreadable table stops the promote before anything is built or pushed. The answer is a coded message, `data.tableMissing` or `data.tableAccessDenied`, with HTTP 409 or 403 from every route that publishes (one shared mapping, `publishRefusalReply` in `os-ui/core/policy/effects.ts`) and as a typed error from the MCP tools `approve_promotion` and `build_gold_join` (re-materialize). Any other error shows the engine's own message. A personal dataset's owner also sees a per-layer state when the dataset opens: it is worked out each time it is read and never written back, so a short catalog hiccup cannot un-build a dataset (the stored `built` flag is unchanged). A built layer whose table is missing shows the message with a **Rebuild** action that uses the existing build steps; a missing domain copy of a governed dataset (`data.domainCopyMissing`) offers re-materialize. The new text is in all seven languages.
- **Dev only: the SeaweedFS side-by-side trial is switched on for the m2i.4 dev node, and ClickHouse's dev limit goes from 3Gi to 2816Mi (values; #423).** `values.dev.m2i4.yaml` sets `objectStorage.seaweedfs.enabled` and `objectStorage.seaweedfs.trial.enabled` to `true`. The memory comes from ClickHouse's limit on that node (measured use on 29 Nov about 1.4Gi; owner decision 2026-11-29). `values.dev.yaml` alone (the g2i.8 dev profile) keeps both flags off. MinIO stays the live object store, and production and STACKIT values are unchanged. After the dev deploy, the trial is run by hand with `scripts/ops/seaweedfs-trial.sh`; see `docs/components/seaweedfs.md`. Live on dev since about 20:25 UTC on 2026-11-29: the `seaweedfs` Deployment runs next to MinIO (the `minio` Service still selects MinIO) and ClickHouse's limit is 2816Mi (checked read-only). First trial run on dev, 2026-11-29 ~20:31 UTC: S3 conformance 16/16; Polaris 1.1.0 STS AssumeRole against SeaweedFS proven (vended credentials work inside the table location, `AccessDenied` outside it); the Trino 476 proof passed (CTAS of 1,500,000 rows with a 29.8 MB multipart data file, INSERT, optimize, expire_snapshots, remove_orphan_files; final count 1,515,000). The pyiceberg step failed on a chart bug (`PYICEBERG_ROWS` rendered as `3e+06`), fixed in PR #425 (open). The volume-growth, vacuum and Velero-hook steps wait for the re-run.
- **FIX — an install that ran Polaris in-memory gets its tables back after the relational-jdbc upgrade (chart, incident 2026-11-29; #421).** Making `relational-jdbc` the default (89e555e33, #414/#415) started installs that had run `in-memory` (the local/kind profile, `scripts/os up` pilots, dev) with an EMPTY JDBC catalog: their Iceberg tables stayed in `s3://lakehouse/wh/<namespace>/<table-dir>/` but were no longer registered, so os-ui showed datasets as built while promote/materialize failed with Trino `SCHEMA_NOT_FOUND`. Production ran relational-jdbc all along and is unaffected. New post-install/post-upgrade hook `polaris-catalog-recover` (weight 12, after `polaris-catalog-init`, before `dbt-build`/`northpeak-marts-init`; data-runner image; root principal and object-store keys by secretKeyRef; restricted pod security; component `polaris-recover` admitted by the Polaris and object-storage ingress policies) registers every missing table at its newest metadata file through Polaris `registerTable` — **only on the release that switches Polaris from in-memory to relational-jdbc** (Helm `lookup` of the live Polaris Deployment; `polaris.catalogRecovery.previousPersistenceType` for tools without lookup) and **only once** (marker `<bucket>/_polaris-catalog-recovery/<catalog>-<createTimestamp>.json`, pending/done; the pending marker stores the plan, and a pending one resumes ONLY that plan on the next upgrade — never a re-plan, so a table dropped after a partial recovery stays dropped; `scripts/ops/polaris-recover-catalog.sh --mark-done` closes a stuck one). A report never fails the Job: read/scan errors are `WARN` lines and exit 0 (a broken table cannot block an upgrade); a hook failure before the pending marker exists leaves none, and the next upgrade only reports. When the lookup finds the live Deployment it decides, and a disagreeing `previousPersistenceType` fails the render. Every other run — fresh and durable installs, a lost metastore under a fresh Postgres — only reports what it would register and points at the operator script, so a table dropped later (without purge, its files stay) never comes back. It never drops, overwrites or re-points a registered table (another pre-cutoff dir of its name is reported `SHADOWED`); dirs without metadata, duplicate names, two generations in one dir and inconsistent or tied metadata versions are skipped and reported; only tables written before the catalog's `createTimestamp` are registered, and the hook refuses a later `writtenBefore`. **A failed register on the switch release fails the hook and blocks that upgrade** until fixed or `polaris.catalogRecovery.enabled=false` (the rollback). Values `polaris.catalogRecovery.enabled` (default `true`), `.dryRun`, `.writtenBefore`, `.previousPersistenceType`. Operator path for every later recovery, dry run by default: `scripts/ops/polaris-recover-catalog.sh --context <ctx> [--apply] [--written-before …]`. **UPGRADE:** still on in-memory — nothing to do, the switch release recovers; already on relational-jdbc without the hook (dev, pilots that upgraded) — run the script (dry run first). Verify with the script's dry run (`would-register=0`). See `docs/ops/install.md` → "Upgrading an install that ran Polaris in-memory".
- **FEAT — a smaller assistant prompt and an effective reasoning retry for slow local models (os-ui + chart).** Found with a pilot running Gemma 4 12B on CPU via Ollama: a trivial turn sent >5,000 input tokens of tool definitions, and a model that spent its budget thinking failed after a retry it ignored. (1) **New value `osUI.assistant.tools: {mode, allow, deny}`** → `ASSISTANT_TOOLS_MODE` / `_ALLOW` / `_DENY` in os-ui and os-ui-worker. `compact` (default, unchanged, ~5.7k tokens of tools), `minimal` (6 find/read tools, no tab tools up front, one-sentence descriptions, ~0.9k tokens; the rest one `enable_tools` call away) or `full` (every role tool, ~44k). `mode` applies to the assistant (Home and in-tab chat); `allow`/`deny` also to its save-as turn and the tab agents (agent chat, app chat), apply after the role filter and only remove (a call to a removed tool is refused, `tool_disabled`); `enable_tools` is mandatory. An unknown mode fails the render; an unknown tool name is warned about at boot. (2) **The reasoning-budget retry turns thinking OFF for on/off models**: LiteLLM 1.109.1 maps `low` to Ollama `think: true`, so the retry now sends `reasoning_effort: none` (→ `think: false`) and raises `max_tokens` toward the model's `max_output_tokens` (clamped to what the window leaves next to the input, never below the previous cap) for `ollama/` / `ollama_chat/` models (not `gpt-oss`) or any model with `model_info.supports_reasoning_effort: false`. Models that honour levels keep the `low` retry unchanged. The exhausted error names the settings to change. Docs: `docs/components/assistant.md`. Tests: `os-ui/core/runtime/chat-tools-policy.test.ts`, `os-ui/core/runtime/reasoning-budget.test.ts`, `scripts/tests/assistant-tools-chart.test.sh`.

### Operations

- **Production runs 0.9.38 since 2026-11-29.** The `agentic-os` release was upgraded to os-ui 0.9.38 (Helm revision 455), and ingress-nginx was upgraded with the production overlay `scripts/dev/ingress-nginx-values.prod.yaml` from #403: controller memory limit 512Mi (dev stays at 256Mi), and the reserved public IP is kept because the overlay pins it (`lb.stackit.cloud/external-address`).

## [os-ui 0.9.38] — 2026-11-29

Tag `os-ui-v0.9.38` (`3e5178422`). Deployed to production on 2026-11-29 (see Unreleased → Operations).

- **SECURITY — os-ui can no longer rewrite platform workloads in the release namespace (chart + os-ui).** Its Role held `patch`/`update` on every Deployment and StatefulSet there and `create` on CronJobs, with no admission policy — enough to give any platform workload a new image, ServiceAccount, env or volume and so read every Secret in the namespace. Now it patches only the `/scale` subresource of the components the Platform page toggles (by name) and the `trino` Deployment (external connectors on), and a ValidatingAdmissionPolicy (`<release>-os-ui-workload-shape`, Deny, failurePolicy Fail) admits from os-ui/os-ui-worker only the Trino credential env + rollout annotation, the agent-schedule CronJob shape, the zot-users reconcile Job (registry on) and Opaque `trino-ext-*` Secret writes; its ConfigMap writes are reduced to `trino-catalog` by name (it could rewrite opa-policy, egress-proxy-config, the LiteLLM config and more). **FIX:** live warehouse registration of a keyed provider (Snowflake, Databricks, Fabric, Postgres, MySQL, SQL Server, MongoDB) always failed — its Trino env patch was a JSON merge patch that replaced the containers list (422); it is now a strategic-merge patch, and the credential ref is optional so a removed catalog no longer blocks Trino's start. New value `osUI.scheduleCronImage`. Dev: re-apply `scripts/dev/manifests/ci-rbac.yaml` (admin) before the first deploy.
- **SECURITY — the software scanner runs in its own namespace, fenced by an admission policy (chart + os-ui).** os-ui started its Trivy scan Jobs in the release namespace, and its Role there allowed creating Jobs and reading `pods/log`. A Job that mounted any platform Secret (or read it through `envFrom` / `secretKeyRef`) and printed it would have let os-ui, or anyone who could steer the Job spec, read every platform Secret through the pod log. Scans now run only in `osUI.software.scanner.namespace`, default `<release namespace>-scans` (`agentic-os-scans`). Setting the release namespace fails the render, and os-ui refuses to scan in the platform namespace before any Kubernetes call. The Role `os-ui-software-scanner` (Jobs, pods/`pods/log` read, Secret create/delete only, no Secret get/list) moves there, bound to os-ui and the worker. Nothing grants os-ui Job create or `pods/log` in the release namespace any more with default values; agent-schedule CronJobs are unchanged. A new ValidatingAdmissionPolicy `<release>-software-scanner-shape` (`Deny` binding, every request in the namespace) admits only the scanner's exact shape: one container; the Trivy image by digest; emptyDirs plus the Job's own payload Secret; no `envFrom` or `valueFrom`; no ServiceAccount token; runAsNonRoot, seccomp RuntimeDefault, no privilege escalation, read-only root, all capabilities dropped; no host access or ports; CPU and memory limits. Secrets there are admitted only as Opaque `os-scan-*` payloads owned by a Job. The policy also forbids fan-out: parallelism/completions at most 1, backoffLimit set and at most 1, no priorityClassName; a ResourceQuota (`osUI.software.scanner.quota`, 3 pods by default) caps concurrent scans: at the cap os-ui launches nothing and the scan is `unavailable` with "Scanner busy — N scans already running (at most 3 at once …); try again in a few minutes" (also when a racing Job never gets a pod). os-ui now deletes each scan Job as soon as its log is read (and on failure or timeout), `ttlSecondsAfterFinished` drops from 600 to 60 s as the backstop, and the Job quota (30) is only a safety net, so finished scans never block the next deploy. The namespace is default-deny (scan pods get DNS, plus public 443 for the Trivy DB in `mirror` mode) and Pod Security `restricted`. The scanner namespace may not be the release, apps runner, App Builder env, build, connection-credential or a cluster namespace (render fails; os-ui refuses). **Every "public 443" egress rule now leaves out more:** a new shared helper `soa.network.nonPublicCidrs` (scanner, egress proxy, direct-HTTPS workloads) excludes RFC1918, 100.64.0.0/10, 169.254.0.0/16, **240.0.0.0/4** (the SKE API server endpoint) and the configured `networkPolicies.apiserver.cidrs`/`extraCidrs`; before, the direct-HTTPS workloads lacked 169.254.0.0/16 and none excluded 240.0.0.0/4 (`check-egress-routing.mjs` now asserts it for all of them). `osUI.software.scanner.image.digest` is now required and set by default (the Trivy 0.58.2 digest already pinned for builds). New switches `createNamespace` / `createOsUiRoles` follow `softwareRunner.environments`. Tests: `scripts/tests/scanner-namespace-chart.test.mjs` (helm renders), `scripts/tests/scanner-admission.kind.sh` (real API server: os-ui's own Job is admitted, 22 variants are refused, binding twin), and os-ui unit tests for the namespace resolution. **Dev operator steps before the first dev deploy with this** (admin kubeconfig): apply `scripts/dev/manifests/namespaces.yaml` (adds `agentic-os-scans`), `scanner-roles.yaml` (new, generated and drift-checked) and `ci-rbac.yaml` (the CI account gets only NetworkPolicies and the ResourceQuota there, plus the policy by name). **Prod:** no operator step; the chart creates the namespace on upgrade and removes the old Role from `agentic-os`. `docs/components/software-scanner.md`.
- **Course-ready limits: the agent worker runs several runs at once, and reasoning models get a real output budget (os-ui + chart).** On the 2026-11-27 training course the os-ui-worker executed ONE run at a time, so participants' runs waited in the queue for up to 35 minutes (13:19–14:13 UTC) while the node idled at 8 % CPU and the model gateway never exceeded 8 concurrent calls (no 429, no 5xx); and 8 of the day's 10 failed runs stopped with "the model spent its whole output budget on reasoning", because the worker cannot read the LiteLLM catalog (no admin key, by design) and fell back to built-in output caps of 8 000 (`sovereign-strong`) / 4 000 (`sovereign-worker`) tokens — 13 % of strong and 8 % of worker calls ended exactly at the cap. Now: the worker runs `osUI.worker.concurrency` slots (`AGENTS_WORKER_CONCURRENCY`; chart default 6, dev 4, code default 1), each claiming with `FOR UPDATE SKIP LOCKED` under its own lease identity `<pod>/<pid>#<slot>` so a slot never mistakes a sibling's re-claim for its own lease; only slot 0 reaps leases and sweeps retention; SIGTERM aborts every slot's run at its next superstep and re-queues it as before. The worker's `agent_runs` pool grows with it (10 + 2 per extra slot). Worker resources 512Mi/1536Mi → 768Mi/2Gi (prod; ~395 MiB idle + ~100 MiB per running run measured). The built-in output reserve is 16 384 tokens for `sovereign-strong` and 8 192 for `sovereign-worker` — exactly the `max_output_tokens` of the chart's seeded role models (`stackit-qwen3-vl-235b`, `stackit-gpt-oss-20b`), so a fresh install never sends a `max_tokens` its model refuses; it applies whenever the catalog has no `max_output_tokens` for the mapped model (always in the worker). A larger model mapped to a role gets its real cap through `osUI.modelContextWindows`. A reasoning RETRY no longer guesses a cap above the reserve for a model whose max output is unknown (it was four times the reserve, which such a model could refuse with a 400). The worker's `terminationGracePeriodSeconds` 420 → 900 s, so one 300 s reasoning call plus a retry plus a tool call finishes before SIGKILL (RollingUpdate surge 1: the new pod claims at once). A run refused with `RunInFlightError` because a sibling slot in the same pod still executes it (a reaped lease) is re-queued after 5 s instead of failed. os-ui's CPU limit 500m → 2 (it was throttled in 11 % of its CPU periods over the course day; CPU limits are not gated). Capacity gate: prod memory limits 83.0 % → 83.9 %, dev 84.8 %, dev m2i4 84.4 % (all under 85 %). Analysis and the remaining plan: `docs/ops/2026-11-27-course-load-incident.md`.
- **Install anywhere: running on a server behind your own reverse proxy (os-ui + chart + images + docs; pilot feedback).** (1) **No silent sign-in bounce.** A sign-in over plain HTTP on a non-localhost host (e.g. `http://<server>:8080`) used to reload the sign-in page with no message and no log line, because the browser drops the `Secure` session cookie. The login route now detects it (browser scheme from `Origin`, else `X-Forwarded-Proto`, else the request URL; `localhost`/`127.0.0.0/8`/`::1` excluded), and also an `Origin` that is neither `OS_PUBLIC_URL` nor an alias; it logs ONE `[auth] WARN …` line per cause and origin (at most every 10 minutes; at most 20 lines per 10 minutes in total; origins clipped to 200 characters) naming the fix, and returns `sessionWarning`. The cookie is still set. The sign-in page confirms with `/api/auth/me` and, when it answers 200 with an explicit `user: null`, shows why and what fixes it (new `home.signin.cookieNeedsHttps` / `cookieWrongOrigin` / `cookieNotKept`, all 7 locales) (`core/kernel/session-transport.ts`, `core/auth/signin-session.ts`). (2) **Chart values without the chart's Ingress:** `osUI.publicUrlAliases` (list or comma string → `OS_PUBLIC_URL_ALIASES`, merged with the Ingress's second host; a non-origin entry fails the render, since os-ui would drop it silently) and `osUI.insecureSessionCookie` (→ `OS_SESSION_COOKIE_INSECURE=true`, default false, NOT FOR PRODUCTION, with a NOTES.txt warning); `osUI.publicUrl` is documented as working without the Ingress. Gate: `scripts/check-public-url-chart.mjs`. (3) **egress-proxy 0.1.1:** the unmodified Alpine tinyproxy binary moved from `/usr/bin/tinyproxy` to `/opt/egress-proxy/egress-proxy`, so a host AppArmor profile that attaches by path no longer confines it under kind (it crash-looped with a misleading "Could not open config file" on Ubuntu). The STACKIT and dev profiles keep their pinned 0.1.0 digest until the image is published. (4) **Docling image build behind a proxy or mirror:** build args `HF_ENDPOINT` and `HF_HUB_DISABLE_XET`; Docker's predefined `HTTP(S)_PROXY`/`NO_PROXY` pass through; Hugging Face's official host list (incl. the Xet hosts) in `docs/components/docling.md`. Docs: `docs/ops/reverse-proxy.md` (publicUrl, cookies, Origin check, required proxy headers, SSE/timeouts, nginx example), `docs/ops/troubleshooting.md` (sign-in bounce, AppArmor, why the chart does not set `appArmorProfile: RuntimeDefault`).
- **MinIO is pulled from the PRIVATE org registry, same digest (chart + CI).** `objectStorage.image.repository` moves from the public personal package `ghcr.io/aborek/sovereign-os/minio` to the private `ghcr.io/data-masterclass/sovereign-os/minio`; the digest `sha256:1887982b…bb23a7` is unchanged. The `minio` Deployment now carries `global.imagePullSecrets` (`registry-pull-secret` on dev and prod), like os-ui. The image is copied byte for byte by a new dispatch-only `mirror-minio` job in `build-images.yml` (`skopeo copy --preserve-digests`, fails unless the copy resolves to the pinned digest). CI `test-lakehouse` and `test-dagster-identity` log in to GHCR to pull it. `scripts/deploy.sh` now resets `objectStorage.image` (repository, digest) to the chart default when it derives prod values from the live release, which pins the aborek repository (`scripts/tests/deploy-minio-image.test.sh`). The laptop profile (`values.local.yaml`, no pull secret) pulls the same digest anonymously from its upstream, `cgr.dev/chainguard/minio`. **Owner step:** make `ghcr.io/aborek/sovereign-os/minio` private or delete it only after prod's minio pod shows the `ghcr.io/data-masterclass/sovereign-os/minio` image (`kubectl get deploy minio -n agentic-os -o jsonpath='{.spec.template.spec.containers[0].image}'`).
- **App Builder: a dedicated, tainted build pool that scales to zero (dev infra + chart + install scripts; not applied).** The dev cluster gets an SKE node pool `builds` (`deploy/envs/dev`: `g2i.2`, minimum 0, maximum 1, taint `soa.dev/build=true:NoSchedule`, label `soa.dev/pool=builds`, no system components, same zone and OS as `workers`); it has no node while no build runs, and a Pending build brings one up (about EUR 0.117/h while it exists, about 1.5 h per build). `values.dev.yaml` selects it (inert until the App Builder switch is on). Three blockers that would have left a build Pending forever on any dedicated pool are fixed: the build-image pod on dedicated nodes runs at its own PriorityClass `soa-build-pool` (-10, never preempts; cluster autoscalers ignore pods below -10, and `soa-build-low` is -200); `scripts/tekton/install.sh` turns Tekton's Affinity Assistant off (`coschedule: disabled`, it pinned every pod sharing the workspace to one platform node); `scripts/spo/install.sh` lets `spod` tolerate the taint so the Localhost seccomp profile exists on the build node. The chart check fails if anything but the build-image pod tolerates `soa.dev/build`. Owner applies the pool with `-target=stackit_ske_cluster.dev` only; `docs/components/app-builder-build.md` "Dedicated build pool with scale-to-zero".

Pull requests in this release (titles as merged):

- #376 feat(encryption-keys): recovery key becomes an explicit choice in Platform
- #377 docs(software): App Builder design spec and implementation plan
- #378 feat(i18n): wave 1 foundation — seven languages, per-user language, AI answers in it
- #379 fix(prefs): read preferences by id; never cache an empty store after a failed startup read
- #380 feat(i18n): wave 2 — Connections and Platform in seven languages
- #381 feat(i18n): wave 2 — Home/Ask the OS, Files, Knowledge in seven languages
- #382 App Builder W0: contracts, switch, extension points, template v2
- #383 fix(key-manager tests): seen-marker tests use an injected clock (main CI red)
- #384 feat(i18n): wave 3 — Data, KPIs and Dashboards in seven languages
- #385 feat(i18n): wave 3 — Agents, Governance, Monitoring, Workflows in seven languages
- #386 App Builder F: go-live rules
- #387 App Builder E: app identity token
- #388 App Builder A: stories in git
- #389 App Builder C1: build platform
- #390 feat(i18n): wave 4 part 1 — coded server messages, auth, policy, notifications, core chrome
- #391 feat(i18n): wave 4 part 2 — tab route messages (data, KPIs, dashboards, agents, knowledge, files, connections)
- #392 App Builder C1 follow-up: keeper Secret, reserved tags, all build-pod containers
- #393 App Builder D: Postgres per app
- #394 fix(os-ui-worker): ship the i18n catalogs in the worker image
- #395 chore(licence): narrow MPL-2.0 exception for the App Builder image (owner, 2026-11-27)
- #396 App Builder B: classifier and build loop
- #397 fix(agents): agent runs may never change an app's Prod env; Dev env changes are held
- #398 feat(app-builder): dedicated tainted build pool on dev that scales to zero
- #399 fix(chart): os-ui Secret access in its namespace is write-only with external connectors on
- #400 App Builder C2: releases and Dev/Prod
- #401 fix(agents): scheduled runs fail — bundler mangled the trigger command
- #402 App Builder H: dev switch-on, e2e journey, licence fold
- #403 fix(platform): prod Valkey and ingress memory 512Mi, Valkey capped (--maxmemory)
- #404 MinIO: pull from the private org registry, same digest
- #406 fix(files): no silent in-memory fallback — a failed object-storage write fails the upload
- #407 fix(security): software scanner runs in its own namespace, fenced by an admission policy
- #408 chart: memory rebalancing from measured usage (course 2026-11-27)
- #409 docs(ops): course load incident 2026-11-27 — findings and plan
- #410 Install anywhere: server/reverse-proxy sign-in (no silent bounce), AppArmor-safe egress-proxy, Docling build behind proxy
- #411 feat(agents): course-ready limits — parallel worker runs, 16k reasoning output reserve, os-ui CPU
- #412 feat(monitoring): capacity warnings with concrete recommendations (admin)
- #413 fix(install): scripts/os up on a fresh, firewalled server (pilot feedback)
- #414 fix(chart): pilot install — Dagster DB Secret, trino-access-rules single owner (Helm 4), kind NodePort policy
- #415 fix(polaris): durable metastore by default, bounded JVM heap, marts-init ensures its catalog, failed hooks inspectable
- #416 fix(install): #413 follow-ups — values-diff knows ingress.hosts, lean kind e2e build
- #417 fix(test): local-images renders name the NodePort sources (main red after #414)
- #418 fix(security): os-ui may no longer rewrite platform workloads in the release namespace
- #419 fix(notifications): same-millisecond notifications list newest first (unbreaks main CI)
- #420 feat(object-store): SeaweedFS side-by-side dev trial behind a flag (MinIO B, phase 2)


## [os-ui 0.9.37] — 2026-11-26

Pull requests in this release (titles as merged):

- #371 feat(os-ui): Ask the OS keeps running in the background across tabs
- #372 fix(agents): recognise a CTE with a column list in the SQL grant check
- #373 fix(connections): clear 'sign-in app not set up' state on account rows
- #374 feat(chat): short-term memory for Ask the OS (rolling summary + working set)
- #375 fix(agents): scheduled runs can fire; record run trigger; AT-g acceptance for schedule + API runs


## [os-ui 0.9.36] — 2026-11-26

- **Connections: ONE Outlook connector — the Microsoft 365 account connection can draft and send mail, behind an admin switch and the confirm card; the pasted-token Outlook template is retired (os-ui).** A Microsoft 365 account connection has a new switch, **Allow drafting and sending mail**, off by default. Only a domain admin (an administrator for a Company connection) can turn it on, and only with per-user sign-in. When it is on, the sign-in also asks for the delegated `Mail.ReadWrite` and `Mail.Send` scopes, and the Home chat offers `mail_draft` (a draft in the user's own Drafts, or a reply draft) and `mail_send` (a new mail, or a reply in the thread). Both are writes: the confirm card shows the whole message (To, Cc, Subject and the full plain-text body), and nothing reaches Microsoft until the user presses Run. Each call runs on the caller's own sign-in only; a sign-in that predates the switch, or a Graph 403 that names a missing permission, answers **Reconnect to allow sending**; any other 403 is reported as Microsoft's own refusal; a 429 is reported honestly; a timeout or 5xx says the outcome is unknown and to check Sent Items and Drafts; nothing is retried. A reply is built deterministically (createReply, then a PATCH that sets exactly the confirmed recipients and our HTML-escaped text above the quoted original, then send), and its card names the thread. The switch turns off by itself on promotion, demotion, a domain move or a shared credential. Input is checked before any request: plain text, no attachments, at most 10 recipients, valid addresses, a 20 000-character body. The audit records the action and *sent as <UPN>*. With the switch off, neither the scopes nor the tools exist. The old `outlook` template (a pasted access token) is removed with its client, executor and install guide; a stored connection on it would be refused with a plain reason, never run through the offline mock (none exists on dev or prod). The Microsoft Graph helpers Teams and Entra share moved to `tabs/connections/lib/graph.ts`. **Owner step before turning the switch on:** add the delegated `Mail.ReadWrite` and `Mail.Send` permissions to the Entra app registration and grant admin consent; see `docs/components/connections-accounts.md`.
- **Platform → Policy data: a refused OPA policy-data update is visible, explained and acknowledged in the UI, and alerted when it lasts (os-ui + chart).** A refused os-data compile used to appear only as an os-ui log line ("needs an admin acknowledgement of <hash>"), with counts only, and acknowledging it needed a raw API call. A refusal now names exactly which grant principals, governance principals and tables it would remove and add (first 200 of each, exact totals, ids only). Each removed `user:<id>` is annotated read-only from the directory: deactivated on Access, disabled, no longer in a domain, unknown, or still active. The new admin-only **Policy data** section shows the current revision, "In sync" or "Refused since <time>", the reasons and the threshold, the lists, and an Acknowledge button. Acknowledging needs a reason of at least 10 characters and an in-page confirmation that names everything removed, and it POSTs the hash that was shown; a 409 asks for a fresh review. `GET`/`POST /api/platform-admin/opa-bundle` now both require the admin role **and** a fatal OPA admin decision (a deny is audited). Every acknowledgement request is audited with a confirmed write before it takes effect (no trail → 503, not acknowledged), then its outcome (`acknowledged` / `ack-failed`). An acknowledgement is dropped as soon as other content is compiled or the refusal ends, so content that comes back is reviewed again. Refusals (one row per incident, changed content at most every 10 min), acknowledgements and recoveries go into the audit store (`opa-bundle.*`) and are listed on the card. A refusal older than the new chart value `opa.dataBundle.refusalAlertMinutes` (default 15, env `OS_OPA_REFUSAL_ALERT_MINUTES`) is raised in Monitoring and once in every admin's notification bell, and clears when a compile passes. Runbook: `docs/components/opa.md`.
- **FIX — the OS chat waits out a busy model instead of showing the gateway's raw error (os-ui).** The Home chat and the Ask-the-OS drawer called the model with no retry, so a rate limit showed the user `LiteLLM 429: {…RateLimitError…}` including an internal model name. The chat now uses the agent engine's retry (`withRateLimitRetry`, moved to `core/runtime/rate-limit.ts`) with a short budget: at most 2 retries and about 20 s of waiting in total, Retry-After honoured in full, as seconds or an HTTP date (one longer than the budget ends the wait at once instead of re-sending early), jitter. Only rate limits (429) and overloaded providers (503 "overloaded", 529, or an overload reported mid-stream before any text arrived) are retried, and only the model call itself — a tool that already ran is never run again, and a call whose answer had started streaming is never re-sent. While it waits, the stream carries a `status` event shown as a quiet "The model is busy — retrying…" line in both chats (the drawer now reads the live stream). When the model stays busy the user sees "The model is busy right now. Please try again in a minute."; every other failure reads as a plain sentence too (model budget used up, a Governance cost limit, the model ran out of room, could not reach the model, could not complete the request) — no provider JSON, model or role name, chart key or network error is shown, and the detail goes to the server log only. The agent engine's defaults are unchanged; it too now treats an overloaded provider like a rate limit, and an overload that does not clear no longer tells the user to raise the key's rate limit. No LiteLLM model or fallback changed.

Pull requests in this release (titles as merged):

- #336 docs(plans): per-person DB permissions, Connections Phase 5 via LiteLLM MCP, per-admin LiteLLM sign-in
- #355 feat(connections): a real authenticated Test for MCP and account connectors
- #358 fix(access): deactivated users stay deactivated after a restart
- #359 fix(chat): wait out a busy model briefly instead of showing the gateway's raw 429
- #360 feat(admin): Platform → Policy data — see and acknowledge a refused OPA policy-data update
- #361 feat(chat): drop, paste or attach files — routed to Data, Files or Knowledge, OPA-checked and audited
- #362 fix(platform): every tab and switch visible — grouped wrapping tabs, Tool consoles switch up front, Open button, LiteLLM opens its console
- #363 fix(smoke): check Langfuse at its /tools/langfuse base path
- #364 feat(connections): Outlook draft and send in the Microsoft 365 connection — admin switch, confirm card, old template retired
- #365 test(chat): fix chat-attachment-sinks failing on Node 22 (root after() ran mid-file)
- #366 test+ci: fix the remaining late top-level awaits in tests and guard against them (TEST-TOP-LEVEL-AWAIT)
- #367 fix(platform): dev node list via operator-owned RBAC; off-by-config is a neutral note
- #368 fix(dev): budget check clears a leftover test key before and after the run
- #369 ci(e2e-kind): register chart repositories; Helm 4 like dev and prod
- #370 feat(os-ui): phone screens step 2 — shared shell and primitives at 390 px


## [os-ui 0.9.35] — 2026-11-25

- **Dagster: a deploy no longer loses every schedule when the code location and the webserver roll together; the post-deploy schedule count reads the prefixed webserver (deploy tooling + Dagster image source).** Root cause of the dev failure `SCHEDULES_DROPPED: 0 schedule(s), 1 before` after the /tools/dagster change: the fresh code-location pod boots on an empty checkout and shows its domains only after repo-sync's `reloadRepositoryLocation`; its ONE reload ran 2 s before the new webserver was Ready, reached the old (unprefixed) webserver, which answers a POST to `/tools/dagster/graphql` with HTTP 405 (reproduced on dagster-webserver), and was never retried. A second variant hit the recovery restart: the reload ran 1 s before the pod was Ready, the webserver's ReloadCode RPC got UNAVAILABLE, and Dagster still answered `WorkspaceLocationEntry` with the error inside it (`locationOrLoadError: PythonError`, verified on dagster 1.13.31), which repo-sync counted as success. repo-sync now counts only a LOADED `RepositoryLocation` as a reload, keeps a failed reload pending and retries it every pass until the webserver confirms it (`scripts/tests/repo-sync-reload-retry.test.sh`); this takes effect with the next Dagster image build. `scripts/lib/dagster-layout-check.sh schedules` tried only the root `/graphql` (404 under the prefix): it now tries the chart's prefix first and the root second (the count before that upgrade comes from the old webserver), and an unanswered read fails instead of counting 0; `scripts/deploy.sh` reports `DAGSTER_SCHEDULES_UNREADABLE_AFTER` for it instead of `SCHEDULES_DROPPED`.
- **Tool consoles at `<domain>/tools/<tool>`: off by default, admin-only, behind the OS sign-in, every switch audited (os-ui + chart).** Platform → **Tool consoles** lists every console of the `/tools` proxy with a switch, its status (available / not set up on this install / not available yet, from a live probe), its address and what it shows. The switch is `settings.toolConsoles.<key>.exposed` (default OFF), written only by `PATCH /api/platform-admin/tool-consoles` after the governance decision, with an audit row `tool-console.expose` naming the actor, the tool, ON/OFF and the environment (reverted if the row cannot be written); the generic settings PATCH refuses the field. The proxy answers **404** for a console that is off (admins included), **403** to a non-admin when it is on, and sends a signed-out page load to sign-in; the LiteLLM public Model Hub stays open to every signed-in user as before. Short addresses `/litellm`, `/dagster`, `/langfuse`, `/opensearch` 308 to `/tools/<key>/` for an admin while the console is on, else 404. **Dagster** runs both webservers with `--path-prefix /tools/dagster` and a second, **read-only** webserver (`dagster.dagsterWebserver.enableReadOnly`) that the console proxies to; NetworkPolicy `dagster-webserver-read-only-ingress` admits only os-ui. Every in-cluster Dagster address now carries the prefix (`osUI.dagsterUrl`, both `DAGSTER_GRAPHQL_URL`s, the regenerated Dagster overlays), gated by `scripts/check-dagster-path-prefix.mjs`; the readiness probe follows the prefix; **Dagster has no side door any more**: `ingress.hosts.dagster` is a pure 308 to `osUI.publicUrl` + `/tools/dagster/` (backend os-ui, no basic-auth Secret; nothing without a public URL) and no NetworkPolicy admits an ingress controller to a Dagster webserver; "Open in Dagster" points at `/tools/dagster` for admins while the console is on (builders no longer get a Dagster UI link). The LiteLLM admin session cookie is `Secure; SameSite=Strict` (not HttpOnly: the LiteLLM UI reads it), stripped from Model Hub and non-admin requests, and expired on OS logout; the switch and its audit row are both awaited durable writes; absolute upstream redirects no longer double the prefix; dot segments are refused (400). MLflow is now admin-only and off like every console. WebSocket live updates do not pass the proxy. Dev: webserver memory limit 448Mi (both pods fit the 85 % budget); the m2i.4 overlay keeps the read-only webserver off. Langfuse, Trino and OpenSearch Dashboards under `/tools` are pending. `docs/ops/tool-consoles.md`.
- **LICENCE — the LiteLLM gateway runs our own image, without the proprietary `litellm-enterprise`.** The chart's `litellm.image` is now `ghcr.io/data-masterclass/sovereign-os/litellm-oss:1.109.1-soa.4` (pinned by digest): LiteLLM 1.109.1 installed from the MIT wheel with its `proxy` extra spelled out (the extra itself requires the proprietary package), the same Prisma client/CLI and layout as the upstream `litellm-database` image it replaces, one documented patch to MIT core (a lazy `soundfile` import). Same LiteLLM version and schema, so no migration. Every enterprise import site in core is guarded and degrades to the unlicensed behaviour (table in `docs/components/litellm-oss.md`). The built image is licence-gated (`scripts/license-gate-image.mjs`, in `license-gate.yml` and before every push). Four copyleft packages ship under a reviewed, written owner exception (2026-11-24, this image only, exact versions, re-review by 2027-05-24): `psycopg` (LGPL-3.0, required by LiteLLM's migrations) and the MPL-2.0 `certifi`/`orjson`/`tqdm`, unmodified, dynamically imported and replaceable; their licence texts, exact sources and how to replace psycopg ship in the image (`/usr/share/licenses/litellm-oss/`). Any other non-permissive package fails the gate. The Prisma CLI is installed from an integrity-pinned lockfile. **Operator:** the gateway pod now pulls a private org package with `registry-pull-secret` (`litellm.imagePullSecrets`); rollback is image-only: `VALUES_OVERLAY=deploy/overlays/litellm-upstream-image.yaml`.

Pull requests in this release (titles as merged):

- #324 Agents: warn the builder about grants they cannot use (save, build, MCP, run)
- #334 fix(connections): durable, encrypted connection-credential store (Kubernetes Secrets)
- #337 fix(connections): audit records the acting user and whose credential ran each call
- #338 fix(agents): run report "Wrote N" counts the declared outputs the output saver saved
- #339 fix(mcp): tool × role surface matrix, valid examples on every tool, workflows guide resolves, app delete matches the UI; docs/mcp + generated tool reference
- #340 fix(ci): stop CI failing for environment reasons: root causes and real fixes for 15 flaky failures
- #341 feat(connections+chat): per-user Notion, Microsoft 365, OneDrive and Google Drive in the Home chat; email to knowledge, Excel to dataset
- #344 feat(governance): personal data before Company certification (admin setting: block / confirm / off)
- #345 feat(connections): pluggable key providers for connection credentials — recovery key, STACKIT KMS, ESO (stacked on #334)
- #346 feat(litellm): our own gateway image from the MIT wheel, without litellm-enterprise
- #348 Tool consoles at /tools/<tool>: off by default, admin-only, audited; Dagster read-only behind the proxy
- #349 test: fix the test-monitoring flakes (crash-loop read, drive-sync store write) and make trace-secrets-perf load-proof
- #350 Dagster: retry a failed code-location reload; read the schedule count under /tools/dagster
- #351 docs(compliance): container image licence audit 2026-11-24
- #352 fix(langfuse): worker EE queue consumers off; correct the licence record
- #353 fix(domains): new domain shows in the dropdown at once; delete plan no longer falsely blocked or hidden
- #354 fix(chat): tool names keep their hyphens; an unknown tool name lists the valid ones
- #356 chore(dagster): pin the Dagster image 0.4.2 (built from main with #350)


## [os-ui 0.9.34] — 2026-11-24

- **Gateway: dev and production models live in LiteLLM's database, made by hand per environment; parity is checked (deploy config + tooling; no os-ui change).** Owner decision (23 Nov 2026): every model (STACKIT, Lyceum, …) is created by hand in each environment's LiteLLM with that environment's own provider key; nothing in git defines a model for dev or production. `scripts/deploy.sh` layers `deploy/gateway-no-config-models.yaml` (an empty `model_list`) last on both, so no config list survives (the chart's laptop seed, production's old 7-name list, dev's private-overlay copy); `scripts/check-gateway-config-models.mjs` gates it in CI. Migration without outage: `scripts/gateway/migrate-config-models-to-db.mjs --env dev|prod [--apply]` creates a database row for each live config model, copying the `os.environ/` key REFERENCES (measured on LiteLLM 1.109.1: a database row resolves them from the container's environment), never a key; idempotent. The deploy refuses (`GATEWAY_PREFLIGHT_FAILED`) while a role alias, a virtual key or a config model names a model with no database row. `scripts/check-gateway-parity-live.mjs` compares dev's and production's live catalogs (provider model, api_base, limits, prices, supports_* flags, role aliases — never keys); the production release stops on a difference or an unreachable dev (`--no-gateway-parity` / prod.yml `skip_gateway_parity` to skip knowingly; prod.yml reads dev through the new `DEV_PARITY_KUBECONFIG` secret); the smoke test prints the diff. The Lyceum egress host comes from git as `llmProviders.platformHosts`, joined to the operator's `allowHosts`. Found by the read-only checks: production's `sovereign-strong` / `sovereign-worker` aliases pointed at `deepseek/deepseek-v4.1-flash`, a name no production model had (repointed by the owner to `lyceum-deepseek-v4.1-flash`). The preflight and parity check fail closed: an unreadable alias list or a kubectl error other than NotFound stops the deploy, prices are read from model_info or litellm_params, and a model row that only shares an alias's name is reported as a conflict. The one-time overlay `deploy/overlays/gateway-model-info.stackit.yaml` is removed.

Pull requests in this release (titles as merged):

- #329 feat(agents): large agent editor — double-click or Edit opens one agent big
- #330 fix(models): first role mapping retries with backoff + 'model roles not mapped' signal + smoke alias check
- #332 refactor(gateway): models live in each env's LiteLLM database; dev/prod parity is checked
- #333 feat(governance): a Company-scope artifact of any kind is visible in every domain
- #342 security: chat output never auto-loads external images
- #343 fix(opa): align test with the ungoverned-domain-table rule (unblocks main)
- #347 fix(agents): key-sync save-hook test awaits real completion (flaky on main)


## [os-ui 0.9.33] — 2026-11-24

Pull requests in this release (titles as merged):

- #326 feat(agents): one model per agent — model: strong | standard | auto, Auto decided once per Build
- #327 feat(agents): focused agent-run prompts — tools once and compact, per-agent preamble, clean output contract; vendor sampling per model
- #328 fix(folders): notes/files saved into a new folder show in the rail; folders an agent definition names exist on save
- #331 fix(stores): os-ui sees what the agent worker writes (cheap 'changes' mirror refresh)
- #335 security: Trino — ungoverned tables in a domain schema are readable only by that domain


## [os-ui 0.9.32] — 2026-11-23

Pull requests in this release (titles as merged):

- #284 docs(plan): data ownership for Dagster, dbt and Trino
- #285 feat(monitoring): a commit dbt refused is an alert with dbt's own text
- #286 Gateway: continuous per-system key reconcile with drift alert; shared key Job is create-only
- #287 feat(monitoring): data quality per rule, Files and Knowledge views
- #288 feat(langfuse): admin-controlled masking switch (PII / all content) for traces
- #289 Gateway: LiteLLM is the single model source (no OS seed, enable switch or cap)
- #290 feat(data): dbt warn is a warn; per-rule severity and time kept; scheduled DQ results read back on a timer
- #291 feat(monitoring): KPIs and Dashboards views
- #292 feat(software-factory): nextjs-web golden path, sandbox gates, MCP doors, e2e proof
- #293 feat(monitoring): Trino catalogs shown as data sources, read live
- #294 feat(trino): a hand edit of the access rules is repaired and reported
- #295 feat(monitoring): schedules and sensors paused in Dagster are shown, never changed
- #296 feat(monitoring): tables created directly in Trino that no dataset registers are flagged
- #297 feat(software-factory): go-live 1 part 1: push re-derives app registry, build gate, per-sha check records
- #298 fix(mcp,agents): workflows and knowledge notes are two artifacts, with their own tools and grants
- #299 feat(monitoring): Drive sync on a Dagster schedule, per-run history, owner alerts, and a Drive section in Files
- #301 feat(home): chat-first Home on the governed assistant (PR 1 of 2)
- #302 feat(monitoring): Software view — scan, pod health, error share; CI/CD said to be unrecorded
- #303 feat(monitoring): Workflows view — draft, live, stale; approvals with wait times; runs said to be unrecorded
- #306 fix(ask): the Ask-the-OS drawer sends a W3C trace id (one turn = one trace)
- #307 feat(software-factory): per-commit checks on Tekton (PR i of 2)
- #308 feat(home): chat history, Save as, streamed answers (PR 2 of 2, stacked on #301)
- #309 fix(assistant): every interactive turn goes through the confirm gate
- #310 test(dagster): the write-surface guard also sees anonymous and quoted mutations
- #311 feat(gateway): switch every OS model call to the three role names
- #312 feat(licences): owner licence policy of 2026-11-22, one config file, one gate
- #313 fix(assistant): tab assistant, Build chat and Team panel confirm before they write
- #314 fix(governance): run the os_governance migrations as the owner; OPA persistent volume writable; smoke-check OPA
- #315 feat(mcp): fast, simple everyday questions - core toolset, load_toolset, compact lists, find
- #317 fix(models): reasoning models: catalog limits, reasoning-exhausted retry, reasoning_effort
- #318 feat(chat): Notion MCP in the chat, and copy-into-knowledge on request
- #319 feat(lead): compact chat tool set (-80% per turn), untrusted worker output, and the lead switch in the agent engine and builder (stacked on #316)
- #320 fix(agents): run view crashes on runs saved before the workflows kind
- #321 fix(trace-masking): OS-minted ids survive masking (intermittent tracing-e2e join failures)
- #322 fix(agents): a system key allows exactly the tools a run offers (one source of truth) + stale-key re-stamp
- #323 fix(governance): dataset/file audience changes are always versioned + audited (incident 2026-11-23)
- #325 fix(agents): agent runs have no strong→worker hand-off; a tool call written as text is never the answer


## [os-ui 0.9.31] — 2026-11-22

Pull requests in this release (titles as merged):

- #278 fix(dagster): run pod identity in the launcher config; deactivating an owner ends their run grants
- #279 fix(dagster): launcher lock-down takes no pod config from run tags; overlay generated from values.yaml
- #280 fix(dagster): sync schedules select only the owner's generated models; lane alert in Monitoring
- #283 chore(dagster): pin the Dagster image 0.4.1


## [os-ui 0.9.30] — 2026-11-22

Pull requests in this release (titles as merged):

- #266 feat(monitoring): Agents · Data · Platform panels from the components' own APIs
- #267 fix(dagster): the code location reloads domain commits (dagster code-server start)
- #268 fix(dev): ClickHouse on a volume; smoke test checks Langfuse reads its ClickHouse tables
- #269 feat(layout): 0.4.0 is layout-aware; migrate one domain first; dev turns native layouts on for sales
- #270 fix(network): admit the API server address Gardener injects (Dagster run launches on SKE)
- #271 chore(dev): apply the approved sales layout migration
- #272 fix(tiles): the title keeps at least 14rem; badges wrap below
- #273 fix(agents): outputs are filed in the agent system's domain
- #274 chore(dev): trino cut-over (a): postgres.governance + opa.dataBundle on dev
- #275 fix(agents): personal lane holds the native LangGraph module, decided per system domain
- #276 feat(langfuse): operators' browser route on its own host (basic auth, off by default; dev on); run rows open their own trace
- #277 fix(dev): governance admin role is set with a SCRAM verifier, not a plaintext password
- #281 fix(opa): bundle volume uses RollingUpdate maxSurge 0 (the dev upgrade was refused on Recreate)
- #282 fix(smoke): accept the Langfuse operator route only behind basic auth


## [os-ui 0.9.29] — 2026-11-21

Pull requests in this release (titles as merged):

- #179 WP-05: observability stack (OTel Collector, VictoriaMetrics, VictoriaLogs) and honest Platform health
- #197 Admin: delete domain (dry-run plan, backup gate, audited resumable run) + Polaris purge on drop
- #239 WP-15: Dagster runs act as the owner, bounded by run grants checked at run start
- #253 ops: secret rotation round 2 — datastores, LiteLLM master key, agent key (rehearsed on kind)
- #254 Dagster: run pods no longer inherit the runtime bearer
- #255 Dagster: dbt runs with an allowlisted environment
- #257 fix(dev): ClickHouse memory 1Gi/3Gi on dev
- #258 fix(dagster): opt-in run-launcher lock-down (dagster-k8s allow-lists for run tags)
- #259 Dagster: run-pod shape for Pods and Jobs written by the Dagster ServiceAccounts (ValidatingAdmissionPolicy)
- #260 fix(ingress): ASCII-only auth-realm for the Dagster ingress
- #261 Ingress: alias redirect in the URL form ingress-nginx 1.15 accepts; admission test covers every route with its auth Secrets
- #262 chore(dagster): pin the Dagster image 0.4.0
- #263 fix(agents): the system key allows every declared output's write tool
- #264 fix(metrics): the KPI tile shows its title like the Data tile


## [os-ui 0.9.28] — 2026-11-21

Pull requests in this release (titles as merged):

- #218 Platform: upgrade ingress-nginx to a supported patch release; annotation allow-list for app Ingresses


## [os-ui 0.9.27] — 2026-11-21

Pull requests in this release (titles as merged):

- #98 fix(agents): per-system model keys are random, stored encrypted, and really used by runs
- #178 WP-56: git bundles after every commit and automated restore drills (off by default)
- #217 OPA: token authentication and system.authz for its API
- #221 Network: default-deny ingress for platform services, one allowlist per service
- #231 Fresh install: the seed Jobs may create exactly their one Trino schema
- #232 LLM providers follow-up: SSRF guard after DNS, gateway egress NetworkPolicy, HTTPS twins
- #234 fix(security): same-origin enforcement for API routes
- #235 test(eject): AT-f on MetricFlow (saved queries + vl-convert) and agents from the npm registry
- #236 chart: refuse published default secrets on a non-laptop install (render-time guard)
- #237 WP-30: guardrails as committed OPA data in the os-data bundle (platform policy os.guardrails, fail closed)
- #238 chart: osUI.dashboardsNative switches DASHBOARDS_NATIVE (default off)
- #240 deploy: the Dagster layout preflight no longer aborts a first install
- #241 WP-50 alerts: alert rules as native dbt saved queries in git, evaluated by MetricFlow as the owner
- #242 WP-52 follow-up: create_dashboard chooses a validated domain, defaults to home, never platform
- #243 WP-53e: agent-module rollout fixes — host inputs in the bundled server, worker reads repos
- #244 WP-16: status from dbt and Dagster through repo-sync's verdict and manifest feed
- #245 fix(software): scope pin follow-ups — overrides, resolutions, Dockerfile installs, nested .npmrc
- #246 fix(dev): the model-key proxy speaks HTTP/1.1 to STACKIT
- #247 fix(models): STACKIT model ids need the provider prefix; dev uses prod's model mapping
- #248 fix(knowledge): guardrail modules read their own data path; the Rules panel ticks only on real enforcement
- #249 fix(middleware): keep process.cwd() out of config.ts (Edge runtime)
- #250 fix(security): same-origin check for the MCP consent; configured origins only
- #251 fix(test): pg-boss tz schedule test no longer depends on today's date
- #252 fix(software): vite-os seed type-checks (vite/client env types)
- #256 test(opa): guardrail push-path test uses the OPA API token (fixes test-opa on main after #217)


## [os-ui 0.9.26] — 2026-11-21

Pull requests in this release (titles as merged):

- #90 fix(software): pin the @sovereign-os npm scope so it can never resolve from a registry
- #168 Refuse development secret defaults in production (defence in depth): boot guard and deploy preflight
- #213 WP-11: OPA loads its data as bundles (os-data + long-polled os-grants), persisted across restarts, with parity and propagation proofs
- #222 WP-54 follow-up: own Secrets are app-<slug>.<name>; review the pinned commit from git; stale approvals refused
- #224 Provider-agnostic LLM setup on LiteLLM's own provider APIs (Azure, OpenAI-compatible, Ollama, Mistral, STACKIT)
- #227 WP-10 follow-up: Secret deletion guard fails closed and guards rollbacks; Helm 4 required; whitespace values refused
- #229 fix(files): drive sources link their connection, survive a restart, and index real OneDrive content
- #230 fix(auth): OAuth starts and the OS UI alias host use one canonical origin
- #233 fix(ci): dev deploy resolves chart dependencies like ci.yml


## [os-ui 0.9.25] — 2026-11-20

Pull requests in this release (titles as merged):

- #174 Data: Dagster definitions in the domain repo, dlt Bronze, every layer a dbt model (WP-49)
- #194 ci(dev): read-only ghcr login before deploy.sh (runner label read)
- #195 ci: registry logout right after the deploy step (dev + prod, always)
- #196 rotate-secrets verify: empty migration variable, readers measured against their Secrets' change time
- #198 rotate-secrets verify: env resolved like Kubernetes (duplicates, envFrom); readers' Secrets from their spec
- #199 WP-37: dataset versions are Iceberg snapshots, tags and branches
- #200 WP-17 (M4): Dagster image 0.4.0 — dbt-core 1.12.7, dagster 1.13.31, MetricFlow 0.214.0 (Apache-2.0)
- #201 rotate-secrets verify: discover the readers of the rotated Secrets from every workload
- #202 WP-51: native lifecycle refs (live/testing/version tags), scoped tokens, published clone URL
- #203 Connections: warehouse connections as Trino catalog files in git; Trino loads the committed bytes (WP-50)
- #204 WP-54: apps deploy their own committed Dockerfile + k8s/ manifests (platform registry, digest only)
- #205 Knowledge: shared workflows and the domain manual as an OKF v0.3 bundle in git; store rebuilt from git (WP-50)
- #206 WP-52: dashboards as dbt saved queries + exposure + Vega-Lite v5, drawn from git (flag DASHBOARDS_NATIVE)
- #207 rotate-secrets verify: the known readers as a minimum; fail on live unowned Pods/Jobs reading a rotated Secret
- #208 Data: rule 8 config grammar needs separators and known keys; domain identifier collisions refused (WP-49 follow-up)
- #209 WP-51 follow-up: live tags hold the definition; agent loader, app-deploy and repo-sync read live/* from git
- #210 rotate-secrets verify: fail on a CronJob run still running with a rotated Secret
- #211 feat(dev): dev hostname dev.sovereign-agentic.com
- #212 WP-10: platform Secrets through External Secrets from STACKIT Secrets Manager (off by default)
- #214 WP-14 Trino T2: TLS, password service users, OPA sidecar, impersonation decided by OPA
- #215 Admin: reserve "platform" as a domain id (refused at create)
- #219 Admin: refuse reserved domain ids by repository name and schema; list live clashes read-only (#215 follow-up)
- #220 fix(connections): Index → Files on a personal drive runs the live Files connector
- #223 fix(models): a provider registered in Models & Providers works without a Helm change
- #225 feat(dev): dev hostname dev.agentic.datamasterclass.com
- #226 Dev first-install fixes: Dagster pull secrets, data-runner image ref, dagster-postgresql, measured m2i.4 budget
- #228 fix(dev): enable the same tabs as production on dev


## [os-ui 0.9.24] — 2026-11-20

Pull requests in this release (titles as merged):

- #184 Secret rotation: LiteLLM's complete re-key, all 21 encrypted columns, cluster binding, every default secret
- #186 WP-53d: AGENT_GRAPH_MODULE_DOMAINS — module path per domain
- #188 data-runner: built in CI to the org registry, pinned by digest, deploy-order safe, one column-name rule
- #189 fix(metrics): metrics read the table get_dataset names; Trino SQL errors are typed
- #190 rotate-secrets verify: count only serving pods (Running, current ReplicaSet) as restarted readers
- #191 rollback: refuse rolling the data-runner below the column-name build while mapped names exist
- #192 fix(data): one lane table per dataset; a governed dataset is read only from its domain copy
- #193 data-runner: capability from the pinned image's OCI label at deploy time (fail closed)


## [os-ui 0.9.23] — 2026-11-20

Pull requests in this release (titles as merged):

- #180 WP-53b: what AGENT_GRAPH_MODULE needs before flag-on — folder allowlist, migrations, id preflight, live events, spans, summarisation, call limits
- #182 dbt generator: emit all user-supplied text in literal-safe positions; strict identifier validation (defence in depth)
- #183 Dev environment on STACKIT + CI/CD: dev on every merge, approved prod release of the same digest
- #185 WP-53c: read-only id preflight, prompt-cap check, failed runs answer with the failure, route+summary trace join in real Langfuse
- #187 data: refused uploads never touch Bronze; git round trip keeps exactly the author's text


## [os-ui 0.9.22] — 2026-11-20

Pull requests in this release (titles as merged):

- #166 Secret rotation: LiteLLM salt key in the chart, rotate-secrets.sh and the run-book
- #170 feat(git): user, domain and platform repos, data/dbt layout, generated READMEs, flagged migration (WP-55)
- #175 Trino: per-domain and per-user resource groups by X-Trino-Source; lakehouse harness (WP-13)
- #181 fix(os-mirror,opa): a failed hydration search is not an empty store; wait for it before restoring governed tables


## [os-ui 0.9.21] — 2026-11-20

Pull requests in this release (titles as merged):

- #154 CI: glue-discipline rules GLUE-1 … GLUE-10 (AST, fingerprint ratchet, merge-blocking) — WP-01
- #160 WP-07: Postgres os_governance schema, hash-chained audit_events and pg-boss
- #164 Gateway: LiteLLM 1.109.1 with langfuse_otel, one generation per call nested by traceparent (WP-32, replaces #104)
- #167 tracing-e2e: wait for Langfuse to finish ingesting before asserting
- #169 feat(git): repo-layout.ts, the one source of repository names and paths (WP-55, part 1)
- #171 WP-53: agent systems as native LangGraph modules (graph.mjs + run.mjs), loaded after a hash check — flag off
- #172 LiteLLM: restrict ingress to OS components; keep development secret fallbacks out of the client bundle (defence in depth)
- #173 fix(opa): restore all runtime OPA state after an OPA restart
- #177 git-http: reject encoded path separators and dot segments (defence in depth)


## [os-ui 0.9.20] — 2026-11-20

Pull requests in this release (titles as merged):

- #156 Docling: pin v1.38.2, limits, API key, ingress policy, Apache-2.0 table model
- #158 Dagster M0: parse each failed commit once; domain repos run on plain dbt
- #159 OpenSearch: one client, own image with repository-s3, snapshots off-cluster, orphan cleanup (WP-21)
- #161 test(e2e): acceptance harness on kind, red first (WP-02)
- #162 Langfuse: one writer per kind of observation, on the OTel SDK v5 (WP-31)
- #165 chart: Dagster 0.3.2 from the org registry, pinned by digest


## [os-ui 0.9.19] — 2026-11-20

Pull requests in this release (titles as merged):

- #152 WP-47: capacity gate, limit trims, priority classes
- #153 OPA: policy tests in CI, OPA 1.22.4, decision logs (WP-06)
- #155 Agents: held writes pause on one LangGraph interrupt each, resume by interrupt id (WP-26)


## [os-ui 0.9.18] — 2026-11-20

- **OpenSearch: restrict ingress to the OS components that use it (defence in depth).** A NetworkPolicy now admits `:9200` on the bundled OpenSearch only from os-ui, os-ui-worker and the snapshot register Job / CronJob, plus `:9200`/`:9300` between OpenSearch pods. Behind `networkPolicies.opensearchIngress` (default `true`); rendered only with `opensearch.enabled`. `scripts/check-opensearch-ingress-policy.mjs` asserts the peer list in the gate.
- **Files: a delete is confirmed before you are told it worked.** Deleting a file now waits for the shared file store (OpenSearch) to confirm, with up to three attempts; if it cannot, the delete is reported as failed and the file, its history and its stored copy stay exactly as they were, so it can be retried. A confirmed delete also removes the file's chunks from the search index (live search no longer quotes a deleted file) and its stored bytes, and an edit racing the delete cannot put the file back. Folder delete uses the same delete for every file in it (it previously left the files' bytes and search chunks behind) and stops, keeping the folder, at the first file that could not be deleted.
- **FIX — Monitoring and `list_runs` list the agent runs that happened, with their real status.** The runs list read only the 25 newest Langfuse traces of any kind plus the answering process's in-memory trace ring, so a run executed in `os-ui-worker` appeared only once Langfuse had ingested it and only while it was among the tenant's 25 newest traces. Agent runs are now read from the run store (`run_jobs` and the outcome of each run's `done` frame; new `RunJobStore.listRuns`), with the viewer's scope applied in the read (creator: own runs · builder/domain admin: own and their domains' · admin: all) and `filterScope` still applied after it, newest first, each with `status` (queued · running · done · failed · parked · interrupted · incomplete; a run whose agent failed reads `failed` even when its job row says `done`) and its health (failed red; parked, interrupted, incomplete amber). Langfuse and the ring still list governed tool-call traces and remain the drill-down (`get_run_trace`); an agent-run trace is not listed twice. `list_runs` takes optional `systemId` and `status`, and `GET /api/monitoring` takes `?systemId=` / `?status=` for the runs lens; the response adds `status`, `startedBy`, `links.systemId`, `runStore` and `filters`, and no existing field changes. When the run store does not answer, `list_runs` returns `runStore: { available: false, code: 'run_store_unavailable', reason }` and the runs lens shows one "Agent runs could not be listed" item, instead of an empty list or demo fixtures.
- **FIX — an agent system edited while one of its runs is executing in the worker keeps the edit.** The run worker's bookkeeping (in-flight marker, per-node checkpoint, last-run report, activity stamp) used to write its WHOLE in-memory copy of the system to the OpenSearch mirror, including the `system.yaml`, name and last build it had read when the run started. An edit saved in os-ui during the run was then put back to the old version by the worker's next write, and an os-ui restart (which hydrates from the mirror) lost it; the same writes could also bring back a system deleted during the run, and an os-ui edit in turn erased the worker's in-flight checkpoint from the mirror. Now every write is a partial update of the fields its writer owns (`osMirror.patchThrough`, an OpenSearch scripted `_update`): run bookkeeping writes only `activity` / `runCheckpoint` / `lastRun` / `lastActivity` and never creates a record; a definition change writes only the definition fields (the whole record only on create/install). Test: `tabs/agents/lib/store-two-process.test.ts` (os-ui and the worker as two processes over one fake OpenSearch).
- **Agents — a system's declared outputs ("Where the results go") are now saved by the engine when a run finishes.** Until now a declared output only granted Write access and a tool; whether anything was saved depended on the model calling that tool with the right path, and the Dataset and Knowledge tools could not file into a folder at all — so a successful run left its result in the Run panel and nowhere else. Now (`tabs/agents/lib/output-saver.ts`, wired in `build/run-service.ts`) the engine takes the final answer of the agent that produces each output ("written by", else the last agent) and files it, as the running user, through the same governed tools and folder check as any agent call: a **File** output is a markdown file `<system>-<yyyy-mm-dd-hhmm>-<run tag>.md` (UTC; the run tag keeps names unique, so nothing is overwritten); a **Knowledge** output is a note in My knowledge (new MCP tool `save_knowledge_note`); a **Dataset** output is the ONE JSON list of flat objects in the result, landed as the Bronze of one dataset per output — a new version per run, which **replaces** the rows (the pipeline's only mode). A result with no valid table saves nothing to Data and says "no table in the result". A **Domain** target is written to the runner's My lane at the declared path and the promotion is filed with `request_promotion`; a domain admin decides it as before. A **read-only** team writes nothing in a run. The run reports each output (`outputs` in the Run panel, the stored last run, `run_agent_system`, `resume_agent_run`, `get_agent_run` and the scheduler's report): saved where, promotion requested, or not saved and why; a finished run with an unsaved output is "completed with unsaved outputs" and offers **Try saving again** / **Save now**, which is the same save and never writes a second copy. The agents' prompt now says the system saves the results and states the exact table format. A saved note is indexed so `search_knowledge` finds it — for its owner only (a Personal note stays owner-only in search too; edit re-indexes, delete purges). A run resumed after a crash finds what it already wrote — including rows: a Bronze built at or after the run's result is not landed again, and an older run never replaces a newer run's rows. The outcome is in the run's own event log (`outputs-saving`, the `done` frame, and `outputs-saved` for a later **Try saving again**), so a reload, `get_agent_run` and the Run panel show the same list on every pod. Also: `create_dataset` takes an optional `folder`; a system with a writable Data or Knowledge folder may create datasets and notes only inside it (the rule Files already had). **Not included:** the Dataset output cannot append.

Pull requests in this release (titles as merged):

- #114 fix(integrity): a running agent never overwrites your edits; runs listed from the run store; deletes are confirmed (replaces #113, #111, #110)
- #115 feat(agents): a run saves its declared outputs and says where each one went
- #122 ci(release): no release without green CI on the exact commit; release.sh + post-deploy smoke test
- #139 fix(data): a repeated quality rule no longer fails a domain's dbt parse; say when a scheduled sync is not running
- #141 combined: stores and worker (replaces #123 and branch fix/worker-refreshes-all-stores)
- #142 combined: agents and apps (replaces #124, #126, #127, #128, #129, #130, #131, #136, #137, #138)
- #143 combined: search and limits (replaces #135, #140)
- #144 combined: code quality (replaces #116, #118, #121, #132)
- #145 combined: honesty, claims and monitoring (replaces #117, #134, #119, #120)
- #146 chore: remove 35 verified-dead exports and the unreachable /api/chat route (behaviour unchanged) (replaces #125)
- #147 docs(headers): FEATURE / USER STORY / ARCHITECTURE header on 143 files (comments only) (replaces #133)
- #151 combined: network policies (replaces #149, #148, #150)


## [os-ui 0.9.17] — 2026-11-19

- **FIX — the agent Run panel no longer shows an earlier run's tool calls, context and result next to the latest run.** Runs execute in `os-ui-worker`, and the "last run" the system page loaded was read from the copy of the system record held in the **os-ui** process's memory — which the worker's bookkeeping never reaches. os-ui therefore kept serving the last run it had seen itself (typically the one it loaded at start-up), so a reload, the Evaluate step and the "Results & diagnostics" view showed that run's tool-call count, "Context actually used" list and result text for what looked like the current run. Separately, a panel copied the stored run once when it mounted and never again, so the lower (Evaluate) half of a screen kept its run while the upper half ran a new one. **Now:** `GET /api/agents/systems/<id>` returns the caller's **latest run of that system from the run store** (`run_jobs` + the `done` frame in `run_events` — the same rows the live stream and `get_agent_run` read; `tabs/agents/lib/build/latest-run.ts`), falling back to the system record only when the store holds no run for that user or cannot be reached. A run that is queued or executing is reported as in progress (with a "watch it finish" link) and no earlier result is offered in its place; a run that ended without a report is shown as failed with its reason. The panel names the run it shows — **"Last run · started <time> · run <id>"** for a stored run, **"This run · …"** for one just followed — in both the Run and the Evaluate half; pressing ▶ Run empties every per-run element (result, context card, counters, warnings, failure banner, trace metrics) in every panel of that system on the screen before the first event arrives; and a panel adopts a newer stored run when the page reloads its data. The PDF timestamps and the "Interrupted … Resume" notice now refer to the run on screen. History is unchanged: each run's own record still lists what that run read, including files deleted since. **Behaviour change:** the stored run shown is the signed-in user's own latest run (a run's contents are visible to its runner only), so a member opening a shared system sees their run rather than the owner's when they have one. **Operator note:** one new index is created at start-up, `run_jobs_system_idx (system_id, requested_by)` (`CREATE INDEX IF NOT EXISTS`). A panel that mounts with no local state (after switching tabs and back, a reload, another browser) therefore shows the completed run instead of an empty panel that had to be re-run, and a run still queued or executing is **re-attached automatically** and followed to its result. Not changed here: the engineering view and the `lastRun` field of MCP read-backs still read the system record.
- **FIX — a file deleted in os-ui is no longer served to agent runs by the worker.** `os-ui-worker` re-reads the file mirror before serving `list_files` / `get_file` / `search_files`, but only ever added or updated records, so a deleted file stayed readable there until the pod was replaced — an agent run read twelve files their owner had deleted hours earlier. The worker now drops a record when a **complete** mirror listing (every shard answered, no timeout, as many documents returned as the index reports — `osMirror.list`) no longer contains an id the mirror did hold, in **two listings in a row**. A failed, partial or truncated search drops nothing; a file the worker itself just wrote and whose mirror write has not landed is never dropped. Effect: a delete reaches a running worker after two refreshes (about ten seconds of use). **Limits:** propagation follows the mirror, so it takes effect once the mirror reflects the delete; and the listing covers registries of up to 2000 file records (above that the listing is never complete and nothing is dropped).
- **FIX — a builder stage shows ✓ when its work is done, not when it was clicked through.** Granting context in the agent builder did not turn the **Grant** stage green, for two reasons. Its condition was only "the system has a name" and never looked at grants. And the shared stage model (`os-ui/core/kernel/stages.ts`, used by the Agents, Software and Connections-expose builders) showed a ✓ only for a stage recorded in a per-session set, filled by pressing "next": leaving a stage by the rail recorded nothing, and every reload removed all ticks from a finished system. **The rule now:** a stage shows ✓ exactly when its completion condition holds for the artefact's current, saved state — on first open, after a reload, after jumping between stages, for a colleague. The session set, `markDone` and the Software builder's seeding of it are removed. **Agents:** Define = a name and a described deliverable; Grant = at least one enabled grant (an item or a folder, of any kind; Off/Blocked do not count); Design = an agent with a start point; Build = last build green; Run = the last run produced a result and did not fail or get interrupted; Evaluate = its checks pass. Grant gates nothing: a team that needs no context stays un-ticked with "No context granted yet". **A stage that is not done says why:** red ✕ when the last build or run failed, gold ! when the run was interrupted, the checks did not all pass, or every grant is a folder that matches nothing today (with the sentence that says where the items are). Each state is in the step's tooltip and accessible label. **Software:** Choose Context is no longer ticked on an app with no backlog; Build App means a story was really built (or a spec composed), not that the scaffolded source tree exists. **Connections → expose:** Catalog = tables picked from a snapshot; Organize = the catalog has been organized (it was "the stage was visited"); Review = the exposure is saved. Not covered: a build or run record does not store which definition it was made from, so Build ✓ and Run ✓ mean "the last build/run was good", not "of exactly the definition on screen".

Pull requests in this release (titles as merged):

- #109 fix(builders): a stage shows ✓ when its work is done, not when it was clicked through
- #112 fix(agents): the Run panel shows the latest run of the system; deleted files leave the worker (replaces #108)


## [os-ui 0.9.16] — 2026-11-19

- **Files: every uploaded file gets a description and a few tags, written automatically from its content.** Once a file's text is available — at once for a text file, after text extraction for a PDF/DOCX/PPTX/XLSX (also when the extraction finishes in the background), through the UI upload, the raw upload, the JSON upload and MCP `upload_file` — ONE call on the **standard** model writes a one-or-two-sentence description (at most 240 characters, in the document's own language) and 3 to 6 lowercase tags, reusing the domain's most used tags (up to 40 offered) where they fit. The call runs off the request path, through the gateway with the scoped key, **as and billed to the uploader** (`tab:files`, the file's domain; cost caps apply). The model sees the file name, folder, kind and the first 6,000 characters of text plus the last 1,000 when it is longer (`tabs/files/lib/auto-docs.ts` `AUTO_DOCS_LIMITS` holds every number). **A person's own text always wins:** a description supplied or edited by a user is never replaced; user tags are kept and generated ones only fill the room up to six; removing a generated tag ends tag generation for that file and the tag never returns. Per-field provenance (`user` | `generated`, with model and time) is stored on the file as `autoDocs`. **Never sent to a model:** a `restricted` file, and a file its owner keeps stored-only; a result that arrives after the owner restricted the file is discarded. **Nothing invented:** an unreachable model, a refused call or an answer that is not the required JSON after one retry leaves the upload exactly as it was, with a specific reason and **Try again** in the file's Details; there is no stand-in on any setting of `OS_OFFLINE_MOCK`, and a standard role that points at `sovereign-mock` is refused without a call. **Where you see it:** generated text carries a plain "suggested" marker in Details and on the file card until someone edits it; Details shows "Writing a description…" while it runs and offers **Regenerate** to whoever may edit the file; `get_file` returns `descriptionSource`. **Search:** the description is now matched by Files search and by the retrieval index's lexical half, like tags (it was not matched at all before, whoever wrote it). **Admin:** Platform → Re-index → **Describe files** has the workspace switch (`filesAutoDescribe` in tenant settings, default ON) and a backfill for files that have text but no description or tags: Plan reports the file count and an estimated token cost and writes nothing; a run works in bounded batches billed to the admin who starts it, skips restricted, stored-only-by-choice and person-described files, and can be stopped and started again. **Cost (estimate):** about 2,200 input and 150 output tokens for a file at the text cap, roughly 0.0004 per file at the chart's default `sovereign-default` price (0.15 / 0.25 per 1M tokens), about 0.40 per 1,000 files; a retried answer doubles it for that file. Not covered: files with no text (images, audio, video), files synced by a connector (no acting user to bill — the backfill covers them), and a re-uploaded version (use Regenerate). There is no MCP tool for the backfill.
- **Gateway content hygiene and budgets that can trigger (LiteLLM config; no version change).** (1) **No prompt content in the gateway's records.** `litellm_settings.turn_off_message_logging: true` is now the chart default, `general_settings.store_prompts_in_spend_logs: false` is pinned, and the run path sends `metadata.mask_output: true` (`core/runtime/runtime.ts`). Measured on 1.90.0 against a recording Langfuse endpoint: before, the gateway's generation carried the system and user prompt, the completion, the tool-call arguments and the tool definitions of every call, past the OS's own redaction; now it carries usage, cost, model, tags and trace ids, plus the static tool definitions. The setting alone leaves tool-call arguments in place on 1.90 — hence the mask. **`failure_callback: ["langfuse"]` is removed:** for a request the proxy itself refuses (rate limit, spent budget, model not on the key) LiteLLM logs the whole request body as model parameters, unredacted — the full prompt of every refused call reached Langfuse, on 1.90.0 and on 1.108.12 alike. The OS records refused and failed calls on its own span; the gateway no longer writes a generation for them. A caller holding a gateway key can still switch redaction off for its own request with a header; only the OS holds keys. (2) **Every alias carries `model_info`** — prices, limits, `supports_vision`, `supports_function_calling`. The model ids are custom, so LiteLLM's price map does not know them: until now every call was booked at **cost 0**, key spend never moved and **no budget could trigger** (measured: three 1,000+500-token calls, key spend `0.0`). Prices are STACKIT's price table (EUR per 1M tokens: gpt-oss-20b 0.15 / 0.25, Qwen3-VL-235B 1.50 / 1.75, Qwen3-VL-Embedding-8B 0.08), identical to `osUI.modelPricesJson`; LiteLLM labels its ledger "USD" and converts nothing, so amounts in its console are EUR. **UPGRADE ACTION for a cluster that carries its own `model_list` in its release values (production does):** the list is replaced whole by Helm, so apply the priced list once — `VALUES_OVERLAY=deploy/overlays/gateway-model-info.stackit.yaml ./scripts/deploy.sh --from-registry <version>` (compare it with the live list first). `VALUES_OVERLAY` is new: the supported way to change a release value through `deploy.sh`. **From that deploy on spend counts** against the shared key and every system key; watch the spend column in the first week. (3) **The shared key's budget resets.** Base default `maxBudget: 25` per `budgetDuration: "7d"` (was a lifetime 5); the STACKIT profile 250 per `7d`, which is what production already runs. The key-init Job now sends an empty `budgetDuration` as `null`, so the reconcile can also remove a window; an update never zeroes spend already counted. (4) The chart comment that said rate limits "queue gracefully" is corrected: LiteLLM answers **429** at once and does not retry it. Not changed, on purpose: `enable_pre_call_checks` (it would filter on LiteLLM's token estimate for open-weight models) and `stream_timeout` (nothing streams). Enforced by `scripts/check-litellm-model-info.mjs` in `gate.sh`. `LITELLM_SALT_KEY` is **not** added; the analysis and the operator procedure are in `docs/ops/litellm-salt-key.md`.

Pull requests in this release (titles as merged):

- #102 fix(gateway): no prompt content in the gateway's records; budgets that can trigger
- #105 feat(files): a description and tags written automatically for every uploaded file
- #106 fix(agents): folder grants are shown and saved in their own lane; a declared output gives its agent the tool to write it
- #107 feat(agents): every agent uses everything its team is granted; limits are a per-agent choice


## [os-ui 0.9.15] — 2026-11-19

Pull requests in this release (titles as merged):

- #96 fix(agents): resource grants are enforced when an agent calls a tool
- #99 fix(agents): invalid, cut-off, refused and empty model replies are handled as what they are
- #100 fix(agents): a proposed team builds and runs; the builder says what a run does not act on yet
- #101 fix(agents): a run ended by an agent failure is failed everywhere, not done
- #103 fix(files): list_files for /invoices finds /Invoices; a missing folder names the ones that exist


## [os-ui 0.9.14] — 2026-11-19

- **SECURITY — the model gateway (LiteLLM) and Langfuse are no longer reachable from the internet.** The STACKIT profile published both on their own hostnames (`litellm.<zone>`, `langfuse.<zone>`) with nothing in front of them but each tool's own login. `values.stackit-managed.yaml` no longer sets `ingress.hosts.litellm` / `ingress.hosts.langfuse`, and the chart now renders either route **only** with `ingress.restricted.<key>.expose: true` **and** a protection annotation under `ingress.restricted.<key>.annotations` (IP allowlist, external auth, basic auth or client certificates — the render fails without one). A hostname alone renders nothing, so a release whose values still carry the hostnames — which is what `scripts/deploy.sh` deploys — loses both routes on its next deploy with no values edit. Nothing in the OS used the public names: os-ui, the worker, the gateway, the key Job and the query tool call the in-cluster Services. **What changes for people:** admins keep the LiteLLM console through **Admin → LLM Gateway** (`/tools/litellm/ui`, the OS's authenticated proxy). The Langfuse console has **no** in-OS view (it cannot be embedded) and is now reached with `kubectl port-forward`; with no route the OS gets an empty `LANGFUSE_CONSOLE_URL`, so every "open in Langfuse" link disappears rather than pointing at a dead host (Run panel, `traceUrl` in the MCP run tools, Monitoring, Components, the engineering view — which no longer trusts a link stored with an old run). **What an operator sees on upgrade:** `agentic-os-litellm-ingress` and `agentic-os-langfuse-web-ingress` and their cert-manager Certificates disappear, **including any annotation added to them by hand**; the two TLS Secrets and DNS records remain and can be removed by hand (`ingress_subdomains` no longer lists them; use a targeted Terraform apply). Langfuse redirects to `langfuse.langfuse.nextauth.url` after sign-in: the STACKIT profile now sets `http://localhost:3000`, and a release still carrying the old public value must change it before the port-forward sign-in works. `deploy/stackit urls|open` follow. Enforced by `scripts/check-consoles-not-public.mjs` in `gate.sh`. See "Not reachable from the internet" in `docs/components/litellm.md` and `docs/components/langfuse.md`.

Pull requests in this release (titles as merged):

- #94 fix(security): the model gateway (LiteLLM) and Langfuse have no public route
- #95 chore(structure): make the structure ratchet green on main again
- #97 chore(clickhouse): grow the data volume from 10Gi to 30Gi


## [os-ui 0.9.13] — 2026-11-19

Pull requests in this release (titles as merged):

- #88 chore(litellm): raise the shared agent key's rate limits
- #91 fix(agents): a 12-invoice run no longer burns the token limit — prompt diet, scoped list_files, 429 wait, failed agent stops
- #92 fix(agents): Rebuild reconciles a system's LiteLLM key; caps from config, weekly budget, honest build rows


## [os-ui 0.9.12] — 2026-11-19

- **UI — the intro paragraphs are gone and "Under the hood" is opt-in.** The descriptive paragraph under the page header is removed on every tab and sub-view (titles, crumbs, buttons and live values stay). The "Under the hood" panel no longer renders by default on the five detail surfaces (agent system, KPI, dataset, dashboard, app): switch on **My Settings → Appearance → Show technical details** (`/settings`; off by default, remembered per device in `localStorage`, `core/ui/useTechnicalDetails.ts`). The component, `/api/engineering` and the `get_engineering_view` MCP tool are unchanged.
- **Which models may be sent images is now an explicit, admin-controlled list — and nothing sends one yet.** First step of letting a model look at an image directly; **no model call changes in this release**. `os-ui/core/models/capabilities.ts` adds `canReceiveImages(model)`, the one place that answers the question. The built-in list is the four gateway aliases the STACKIT profile points at Qwen3-VL-235B on STACKIT (EU): `sovereign-reasoning`, `sovereign-vision`, `sovereign-premium`, `sovereign-reasoning-fast`. Matching is exact and case-sensitive: an unknown model, a model that merely has "vl" or "vision" in its name, and a role name are all **no** — the `vision` tier that `routing.ts` guesses from a name is a display label and is not consulted. **Admin control:** the new chart key `osUI.imageAllowlist` (env `MODEL_IMAGE_ALLOWLIST`, a JSON array, rendered into both the `os-ui` and `os-ui-worker` pods) **replaces** the built-in list, so a model can be removed as well as added; `[]` means no model may be sent images; a value that cannot be read leaves the built-in list in force with a logged warning and a note on the admin page — there is no wildcard and no value that means "all models". Left unset (the default), the env is not rendered. **Where you see it:** Platform → Models & Providers shows an "Images: yes/no" tag on every model and the list in force; `GET /api/agents/models` returns `images` per model and `imageInput`. **Operator note:** the list names gateway aliases, not endpoints — if you re-point a listed alias in `litellm.proxy_config.model_list`, or add a router fallback from a listed alias to an unlisted one, update the list in the same change. Checked by `core/models/capabilities.test.ts` (which also fails if a second image-capability function appears anywhere in `os-ui`) and `scripts/check-image-allowlist-chart.mjs` (in `gate.sh`).

Pull requests in this release (titles as merged):

- #81 chore(docling): raise the memory limit from 2Gi to 4Gi
- #82 fix(files): extracted text and details one click away, above the viewer
- #83 chore(ui): remove tab intro text; make "Under the hood" opt-in
- #86 feat(models): explicit, admin-controlled list of models that may be sent images (replaces #84)
- #87 chore(ui): plain-language captions, no jargon subtitles, no stub Record button (replaces #85)


## [os-ui 0.9.11] — 2026-11-19

- **FIX — an uploaded PDF (or DOCX/PPTX/XLSX) now has its text read, stored with the file and indexed.** Three defects stacked: a binary upload carried `text: ''`; `createFile` turned every empty-text upload into `stored-only`; and the index pipeline returns before any parser on `stored-only` — so Docling was never called for an uploaded document, `get_file` returned `text: ""`, and an agent run rejected twelve invoices as "no readable content". Underneath, the Docling adapter posted JSON `{source: 's3://…'}` to `{DOCLING_URL}/convert`, a route docling-serve does not have (its API is `/v1/convert/file[/async]`, multipart field `files`), which on a deployed cluster also refused **every text file** from the vector index. Now (`tabs/files/lib/extract.ts`, `ingest/docling-client.ts`): the upload doors (multipart, `?upload=raw`, MCP `upload_file` with `base64Content`) send the stored **bytes** to `/v1/convert/file/async`, poll, and store the returned markdown **on the file record** before indexing it — one body for `get_file`, the preview, lexical search and the vector index; the original object is untouched. An upload response waits `UPLOAD_EXTRACT_WAIT_MS` (20 s) and otherwise answers with the file in an **Extracting text…** state while the conversion finishes in-process (`DOCLING_TIMEOUT_MS`, 10 min). **Honest failure:** a parser that is unreachable, times out, rejects the document or finds no text leaves the upload successful and the file **Stored only** with a typed `indexing.extraction.{code,reason}` shown in the preview and returned by `get_file`; there is no stand-in branch at all, so this holds on every setting of `OS_OFFLINE_MOCK`. `indexing.storedOnlyReason` (`restricted` | `opt-out` | `no-text`) now records WHY a file is stored-only, and only `no-text` is ever sent to the parser — a `restricted` file or an owner's opt-out never is, and text that arrives after the owner restricted the file is discarded. The document/table ingest adapters no longer call the network: they chunk the file's stored text (its own, or Docling's), so the `ENGINE_UNAVAILABLE` refusal for documents moved from the adapter to the extraction step, where it is a recorded reason on upload and a job-stopping typed refusal in a re-index; audio/video and image adapters are unchanged. **UPGRADE ACTION — recover existing documents:** Platform → Re-index → Files → Plan (`marked`) → Run, or `reindex_corpus {target:'files'}`: a file that is stored-only only because it had no text at upload is planned as `missing-representation` and its text is read from its stored bytes (records written before the reason existed are recognised by: document format + stored bytes + empty text + not restricted). One file can be retried from its preview (**Extract text**). No chart change: `DOCLING_URL` already defaults to `http://docling:5001`. **Cross-process:** agent runs execute in `os-ui-worker`, whose `list_files`/`get_file`/`search_files` read that process's own copy of the file registry — hydrated once, so it never saw a file uploaded in os-ui afterwards nor text extracted there. The worker now declares itself a reader at boot (`enableMirrorRefresh`) and the files store re-reads its mirror before serving, newer-wins by `updatedAt`, at most every 5 s; os-ui itself is unchanged. A file *deleted* in os-ui still stays visible to a running worker until it restarts. Extraction and indexing failures are now logged (`[files] …`) instead of swallowed. Not covered: images/audio/video (their OCR/ASR services are not deployed), legacy `.doc/.ppt/.xls`, and a re-uploaded *version* of a binary (that door never sent bytes).

Pull requests in this release (titles as merged):

- #80 fix(files): read an uploaded PDF's text via Docling, store it with the file, index it


## [os-ui 0.9.10] — 2026-11-19

Pull requests in this release (titles as merged):

- #75 feat(confirm-gate): tool classes in production — needsUserConfirm, fail-closed, consumed by nothing yet (1/2)
- #77 Software Team panel: Confirm button before a deploy request is filed
- #78 Agents: the person who started a run can withdraw its held call
- #79 feat(confirm-gate): gated executor, parked outcome and the confirmation store (replaces #76)


## [os-ui 0.9.9] — 2026-11-19

Pull requests in this release (titles as merged):

- #71 fix(hold): decide the nine-tool backlog — one refused, four always held, four My-scope
- #74 Governance: close the four-eyes gap in the legacy /api/agent/approvals route


## [os-ui 0.9.8] — 2026-11-19

Pull requests in this release (titles as merged):

- #70 fix(agents): stored teams with the old 'step complete' handoff run again


## [os-ui 0.9.7] — 2026-11-19

`os-ui-v0.9.7` is the first `os-ui-v*` git tag after 0.8.0: the versions in between were built and
deployed without a tag, so every entry written after 0.8.0 and contained in this tag is filed here.
Its pull requests are not listed, because the tag also contains everything merged before 0.8.0.

- **MIGRATION — the os-ui image moved to `ghcr.io/data-masterclass/sovereign-os/os-ui`, and `deploy.sh` defaults there.** CI (`build-images.yml`) pushes with the built-in `GITHUB_TOKEN`, which cannot write to the `aborek` user namespace, so the image moved to the org (option A; production switched 2026-11-19 with `--from-registry 0.9.6`). **Only os-ui moved** — `git-http`, `git-daemon`, `dagster`, `minio` and the rest stay at `ghcr.io/aborek/sovereign-os/*`, and `IMAGE_REPO` never touched them. The package stays private; no pull-secret or visibility change was needed because the cluster's existing `ghcr.io` credential can read both namespaces. What changes for an operator: (1) `IMAGE_REPO_DEFAULT` is the org namespace, so a plain `--from-registry <version>` against a release that still pulls os-ui from `aborek` is **refused** (`IMAGE_REPOSITORY_MISMATCH`) until it is run once with `IMAGE_REPO=ghcr.io/data-masterclass/sovereign-os`; (2) passing `IMAGE_REPO` is now an override **whatever its value** — it used to be ignored when it equalled the default, which made that advice impossible to follow; (3) a **local** build (`deploy.sh <version>`) now pushes to the org package and needs write access to it, or `IMAGE_REPO=ghcr.io/aborek/sovereign-os`, which also moves the release back to the old namespace. The supported path is a CI build plus `--from-registry`. `values.stackit-managed.yaml` pins os-ui to the org repository at `0.9.6@sha256:4b81a0d9…` (the previous `0.1.0` digest exists only in the old namespace). See CONTRIBUTING → "Images: build in CI".
- **The UPGRADE ACTION now has a door: an admin re-index for the Files and Knowledge indexes.** `OS_OFFLINE_MOCK` closed the tap; it could not clean the tank. Rows written before it — while Docling, the ASR/OCR services or the embeddings gateway were unreachable — are invented document text and **hash vectors**, and the CHANGELOG's remedy ("re-index both once the parsers and the embeddings gateway are reachable") was a sentence with nothing behind it. There are now three doors onto one pair of governed services (`tabs/files/lib/reindex.ts`, `tabs/knowledge/lib/reindex.ts`): **`POST /api/platform-admin/reindex`** `{target:'files'|'knowledge', mode:'plan'|'run', filter:'marked'|'all'}` (adminCtx-gated, audited, `GET ?target=` polls without writing), the MCP tool **`reindex_corpus`** (admin, same shape, `started`/`job` progress like `sync_dataset_now`), and **Platform → Re-index** (Plan → counts → Run → progress, with the Run button disabled and the reason named when a component is unreachable). `mode:'plan'` is a DRY RUN that writes nothing and works during the outage that caused the damage. A run re-parses and re-embeds through the SAME live path an upload uses (`indexAsset(..., {live:true, reembed:true, awaitMirror:true})`; `indexWorkflow`/`indexDomain` for Knowledge), is bounded per call (default 25 units, max 200), resumable from the job's cursor, idempotent, and holds **one running job per target** — a second call reports that job's progress rather than starting a twin. An unreachable parser or gateway is a typed `ENGINE_UNAVAILABLE` (503) **before anything is read**, and a unit whose re-parse or re-embedding came back as a stand-in is reported failed with its existing rows untouched. **HONEST LIMIT, stated in the payload and not just the docs:** neither index ever persisted the embed source, so a hash vector and a real vector are the same bytes in the same field — `filter:'marked'` can only find rows that still carry evidence (a persisted stand-in label, no vector at all, an index whose knn dimension no longer matches the configured one, or a stored unit with no row), and **a marked count of 0 is not a clean bill of health**. `filter:'all'` re-parses and re-embeds everything and is the only complete answer; it spends real gateway budget. Two safety fixes ride along: the Knowledge index writer now **adds and then prunes** what the add did not cover (it used to delete the scope first, so a failed bulk write left a workflow with no units at all), and `pruneChunksExcept` refuses an empty keep-set so it can never become delete-everything. A plan whose store lists no unit while the index holds rows is **blocked**, not reported clean — an unhydrated store looks exactly like a tenant that owns nothing. The honesty tripwire gained a fourth category, `REFUSERS`: a file that imports the predicate to `refuseOfflineMock(` and may never call `offlineMockAllowed(`. **Review round:** `reindex_corpus` is **closed to unattended agent runs** (refused at the agent tool door with the reason, and dropped from the schemas an agent is offered) and classified **company scope**, so any future door that reaches the hold instead routes it to a platform admin under every preset — an agent may not re-index a tenant corpus. The refusal of a stand-in now happens **inside** the index writers (`requireLive`), between the embedding and the first write, so a parser or gateway that falls over mid-run cannot overwrite good rows on a deployment that permits stand-ins. A stuck job can be **abandoned** (`mode:'abandon'`, audited, admin-only) — the only way out of a job whose process was killed mid-batch; Continue now gates on whether a batch is actually in flight rather than on the job's status, so an interrupted run can be continued; the operator picks the batch size and must confirm `all` with the unit and row counts in front of them; and a resume no longer re-plans.
- **MIGRATION — a deployed cluster refuses to fabricate (`OS_OFFLINE_MOCK`).** Every place the OS degraded to an invented answer gated itself on `config.deploymentProfile !== 'local'`, and `OS_PROFILE` is set **nowhere** in `charts/`, `values*.yaml`, `deploy/` or `scripts/` — so on a real cluster the honesty gate was inert. What that produced: hash-seeded KPIs; Bronze tables that were never written; in-memory "builds" reported ✓; a domain-table verifier that answered `true` because it could not check; connector syncs reporting "128 rows ingested"; a security scan that was *always* `offline-mock` yet gated deploy approval; **62% of the tenant's own envelope invented as spend, with a real "Spend at 62% of envelope" alert raised off it**; and — found in review — **documents that do not exist in the customer's Drive being indexed, invented text for documents the parser never read, and hash vectors written as embeddings**, which makes every similarity search over those rows rank by a hash — and, found in the re-review, **the identical embedder defect on the KNOWLEDGE corpus agents cite** (`hashEmbed` + `source:'offline-hash'`) and **an app tool answering "Sample record A" when its runner said nothing** (`seedToolResult`). The decision now belongs to ONE kernel predicate (`core/kernel/offline-mock.ts` `offlineMockAllowed()` / `refuseOfflineMock()`), keyed on **`OS_OFFLINE_MOCK=allow|refuse`** and defaulting to **`refuse` whenever `NODE_ENV=production`** — the variable the deploy actually sets, and the key `config.ts`'s own two fail-closed guards already use. A refusal is typed (`ENGINE_UNAVAILABLE`, 503), carries its own consequence sentence, and reaches an agent as `{error:{code:'ENGINE_UNAVAILABLE'}}`, never a row. The chart sets the flag **explicitly** in both the `os-ui` and `os-ui-worker` env from the new `osUI.offlineMock` values key (default `refuse`); `values.local.yaml` sets `allow`, because the laptop teaching flow is the one place a labelled worked example is the point. **There is ONE lever and no per-subsystem exemption** — deliberately. **Practical consequences on a deployed cluster with no live backend:** a metric over a down Trino returns `unavailable` and no rows; Data ingest / Build / publish / reconcile refuse instead of reporting success; an agent-system Build refuses; the Files **and Knowledge** ingest refuse rather than indexing placeholder documents or hash vectors (a 4xx from the embeddings gateway still throws `GatewayRejectedError` — a decision about your key is not an outage); an app tool whose runner is not running refuses instead of returning seed rows; tenant spend reports **null** figures (not zero) with `source: 'unavailable'` and raises no alert; a connector's "test" and "sync" refuse rather than returning a seed; and a **software deploy cannot be approved** until a real scanner (Semgrep / Trivy / gitleaks) is wired behind `securityScan(files, 'live')`, because `decide_deploy` approves only on `scan.passed` and a scan with no engine reports `mode: 'unavailable'`, `passed: false` and a reason (the approver UI shows "security scan NOT RUN" with that reason and disables Approve). Setting `osUI.offlineMock=allow` to unblock a deploy re-enables every fabrication tenant-wide — wire the scanner instead. **Scope of the guarantee, stated precisely:** `core/kernel/offline-mock-tripwire.test.ts` greps `tabs/**`, `core/**` and `app/**` for a marker SET (`offline-mock`, `mockClient(`, `mockAdapterFor(`, `mockEmbed`, `hashEmbed(`, `offline-hash`, `seedToolResult(`, plus a quote/space-tolerant `mode: "mock"` pattern) and fails if any file naming one is unclassified, if a decider does not call the predicate, or if a decider keys on the deployment profile again — so it guarantees coverage of that set, **not** of the concept "fabrication": a new stand-in must reuse a marker or be added to the set. Monitoring's demo fixtures remain governed by a **second** switch, `MONITORING_DEMO_FIXTURES`, which is already `NODE_ENV`-keyed off in production. **UPGRADE ACTION:** rows written before this change are already in the `files` and `knowledge` OpenSearch indexes and are **not retroactively identifiable** — an invented document and a hash vector look exactly like real rows. **Re-index both** once the parsers and the embeddings gateway are reachable. See `docs/superpowers/plans/2026-11-18-offline-mock-production-guard.md`.
- **The engineer's door, review round (stream E).** The pre-receive gate now takes its change list from the HOOK (`git diff-tree` + `git cat-file`), because git's object quarantine makes the pushed objects invisible to the OS process during `pre-receive` — the first version therefore refused every push; verified now by a REAL local `git push` through the real hooks. `/api/git/receive` requires the pusher's OS access token on every phase (`post` and `abort` were gated on a service bearer that is empty by default). `dbt_project.yml`, `profiles.yml`, `packages.yml` and `macros/**` are OS-owned (dbt executes them). A push may not empty an object's tree, and may not change `tier`/`visibility`. One exported repository lock (`git-store.ts` `withRepoLock`). HTTPS-only clone URLs, `force-ssl-redirect`, a 512m body cap, a per-IP limit on the auth endpoint, and a personal lane withheld when two principals' ids collide.
- **The engineer's door (stream E).** Authenticated git over HTTP at `/git/<domain>.git` served by git's own `git-http-backend` (`images/base/git-http`, a non-root sidecar on the os-ui pod); OS personal access tokens (Platform → Access tokens — hashed at rest, shown once, revocable, one identity); a `Clone this repository` affordance for every detail page; the receive gate (`core/infra/git-receive.ts` + `app/api/git/receive`) holding the same per-domain git-store lock for the whole receive, refusing non-fast-forward `main`, enforcing path ownership and running the UI's own validators; and post-receive ingest reconciling datasets and agent systems **from the files**, attributed to the pusher with `OS-Surface: git:push`. See `docs/components/git.md` → "Work from VS Code".

- **MIGRATION — read before upgrading (night-2 S2 + review L-1/L-2).** Two deliberate behaviour changes:
  1. **`serveMode` now defaults to `'spec'`.** Every legacy or nil app record used to normalise to `'image'`. A **deployed legacy app that relied on that default loses its live link**: `/apps/<slug>` now renders the honest "nothing to render yet" page instead of a container, because the OS will no longer serve a placeholder on your domain. Set the app's serve mode explicitly (`PATCH /api/software/<id>` → `serveMode: 'image'`) **and** give it a real image, or author an AppSpec. **An operator who was relying on the chart's `traefik/whoami:latest` teaching default must now set `softwareRunner.runnerImage` deliberately** — the chart default is empty, and `appImageRef` fails closed with a typed `MissingAppImageError` (409). That 409 is **library-internal**: `deployApp` catches it and returns an honest failed outcome with the reason (no Deployment, no Service, no Ingress, no URL), so no HTTP caller ever sees a bare 409 from it.
  2. **A git commit that fails now fails the write (review M-2).** `commitToApp` used to write the OpenSearch mirror even when the git commit threw, and answer 200 with `commit: null` — so a tree git had rejected came back from `read_app_files` as if it had been accepted. Git is the home of record, so a refused commit is now a **503 and nothing is written**. Practical consequence: with `DATA_PROJECT_GIT` on, the `os-repos` volume must be writable — if `/repos` is missing, commits fail loudly instead of silently saving to the cache. A **disabled** repository (`DATA_PROJECT_GIT=false`) or an app with no domain is not an error: those are stated on the commit step as "not recorded in git", with the reason.

- **Software: apps call agents, agents call apps, both read data as the end user (night-2 S7–S10).** The app SDK gains `os.agents.run(systemId, message)`, `os.agents.get(systemId, runId)` and `os.agents.decide(approvalId, decision)`, and all three post to the **same routes the OS UI posts to** — the agents run route (which files through `enqueueRun`), that run's durable event stream, and the one Governance inbox — same-origin with the ambient session, so an app acts **as the signed-in user** with no token exchange, no app principal and no key of its own. A run held on a write comes back as `state: 'parked'` with its approval id. The other direction: an app **declares** its agent-callable actions in `actions.yml` and an agent may call one only through the four-layer fail-closed intersection **capability ∩ declaration ∩ adoption ∩ grant**, with a domain-administrator consent step and a writing action **held** under the reads-on/writes-off preset. The whole triangle — app calls agent → agent writes a row through a governed tool → the app reads it back, with the record owner, the read-back row and the git commit's `OS-Actor` all naming the SAME user, plus two sessions of one app seeing different rows and both negative cases — is `tabs/software/lib/triangle.test.ts`. `ingestFromRepo('app', files)` re-derives the app registry from a push (and never creates an app from one), and `tabs/software/lib/engineering.ts` is the Software tab's "Under the hood" adapter, including an explicit statement of what the OS does **not** do.

- **Software: honest docs, two live traps closed, and apps in git (night-2 S1–S6).** Deleted every shipped claim of a component this stack does not have — the scaffolded README/Dockerfile "built by Sovereign Agentic OS CI → Harbor → Argo CD", the `.forgejo/workflows/ci.yml` every scaffold seeded, `tabs/software/lib/README.md`'s Forgejo/Harbor/Argo CD description of two modules that are not in the tree, the `config.ts` Forgejo/Harbor/Kaniko blocks and the dead `kanikoImage`/`softwareBuildEnabled`/`softwareBuildNamespace`, `forgejoConsoleUrl`/`argocdUrl`, the dangling `values.yaml` comment, and the Admin UI's "Argo CD reverts drift automatically" — with a tripwire test so none of it can come back. **Trap 1:** `serveMode` now defaults to `'spec'` and `appImageRef` fails closed with a typed 409 — a legacy record used to normalise to `'image'` and serve the chart's `traefik/whoami:latest` on the customer's own domain. **Trap 2:** a `demo-seed` result is now structurally unusable in any gate, review card or `verify_software` verdict (`seeded-evidence.ts`). **Git:** an app's source tree lives in the domain repository under `apps/<slug>/` via `commitSubtree` + `reserveSubtree('apps/')`, authored as the acting user with the four `OS-*` trailers (the OpenSearch mirror is demoted to a cache), the editor save commits too, and `push_app_files` — the one documented verb for "code in Claude, push to the OS" — returns `{commit, changed, gate, previewUrl}` with the compile gate running before any write and two identical pushes yielding one commit. `core/infra/git-store.ts` gains, additively, `annotatedTag` / `listTags(prefix)` / `resolveTag` / `logPath`.

### Added

- **Fixed a SQL-injection hole in dashboard panels.** A panel's `timeGrain` arrived raw from the
  request body and was cast, not checked, before the governed compiler interpolated it into
  `date_trunc('<grain>', …)` — so a panel carrying `month'), (SELECT … --` could have appended SQL.
  The five servable grains are now a runtime allow-list, asserted equal to the metrics
  `Granularity` union at compile time, and checked at BOTH doors (the query path and the `git push`
  reader) with the payload under test. A dashboard's audience tier is also no longer pushable, a
  push that would empty `dashboards/` is refused rather than applied, and the dashboards subtree
  gained a boot reconcile with the same hydration and destructive-delta guards as the data and
  agent ones.

- **A dashboard is code in git.** Every save — from the Dashboards tab or from `create_dashboard` —
  now commits `dashboards/<slug>/dashboard.yaml` plus a generated `README.md` and
  `dashboards/index.yml` to the owning domain's repository, authored as the acting user with the
  `OS-Action` / `OS-Object` / `OS-Surface` / `OS-Request-Id` trailers, through
  `reserveSubtree('dashboards/')` + `commitSubtree`. The format references **stable OS ids**
  (`metric:<id>` / `dataset:<id>`) and has no SQL field; generate → read → generate is byte-stable;
  a hand-edited file imports, and a reference the domain does not have is refused by name.
  `ingestFromRepo('dashboard', files)` is the contract for the `git push` door and
  `engineeringView('dashboard', id)` for the Under-the-hood panel.
- **Two dashboard honesty fixes.** A filter operator the governed path cannot serve (`>=`,
  `between`, …) is now a typed `bad_request` naming the member and the operator, at write time and
  before any query runs — it used to be dropped silently, rendering an UNFILTERED number as though
  it were filtered. And `create_dashboard`'s `vizType` enum now equals the full `VizType` union
  (it advertised four of seven, refusing `big_number`, `area` and `pie` to an agent while offering
  them in the UI), with a drift tripwire.

- **One chart surface, and the first vendored Apache Superset source.** `os-ui/core/ui/charts/`
  now owns the OS's single Apache-ECharts registration, theme bridge, formatters and `<Chart>`
  shell; the Dashboards, Data and Software-appspec call sites consume it and register nothing of
  their own (a grep ratchet fails on a second registration). Line, area and bar panels are built by
  a vendored slice of Superset's pure ECharts transformers under `os-ui/vendor/superset/`,
  Apache-2.0, pinned to upstream commit `c83fb2bb` — each file keeping its ASF header verbatim plus
  a `Modified from … @ <sha>` notice, recorded in `licenses/components.tsv`,
  `THIRD-PARTY-LICENSES.md`, `NOTICE`, `sbom.cdx.json` and the in-product licence list (which also
  gains the **Apache ECharts** row it had been missing). `scripts/check-structure.mjs` gains a hard
  `VENDOR-LICENCE-HEADER` rule.

- **The engineering view — "Under the hood" on five object kinds, and `get_engineering_view` over
  the MCP** (night-2 stream T). `os-ui/core/engineering/` holds the serialisable `EngineeringView`,
  the adapter registry (filled by dynamic import, so the kernel still imports no tab), the shared
  dbt / Dagster / LangGraph / git / Langfuse section builders and the data-driven vocabulary rule.
  One adapter per tab (`tabs/{data,metrics,dashboards,agents,software}/lib/engineering.ts`) calls
  that tab's own visibility gate and shows the REAL artefact: the dbt model SQL and `schema.yml` as
  committed with `dbt build --select <node>`, the Dagster asset key / job / schedule / last run with
  `dagster asset materialize --select …` and an "Open in Dagster" link to Dagster's own console
  (role-gated by the tool's `minRole`; the `/tools` proxy renders Dagster blank, which is why it
  declares `ownTab`), the
  compiled LangGraph graph (plan/act/tools/route nodes, conditional edges, `when` guards, channels,
  `interrupt()` points, checkpointer, `thread_id` = run id) as JSON **and** as an `@xyflow/react`
  diagram, the git file list with the head commit, and the Langfuse trace with what is redacted and
  why. `core/ui/engineering/UnderTheHood.tsx` renders it; `GET /api/engineering/<kind>/<id>` and the
  MCP tool call the same function, asserted by a parity test. The dbt project export is documented
  with a tar round-trip + offline parse-gate test.

- **Lifecycle — Studio → Test → Run, a second axis beside audience (night 2, stream V).** Every
  object now carries `{ draft, testing?, live? }` beside its unchanged `My · Domain · Company`,
  and the two never interact: a `My` object can be Live and a `Company` object can have a Draft.
  `go_live(kind, id, sha?)` pins a version and `retire(kind, id)` unpins — the only two new MCP
  tools — with one guard refusing a go-live whose dependency is not itself live, naming it.
  What OPERATES reads the pin: a scheduled agent run executes the pinned `system.yaml` from the
  repo (and is refused, loudly, if it cannot be read), and a dashboard's Run view renders the
  pinned spec, so **editing a live dashboard changes nothing for its viewers until someone goes
  live again**. One `Studio | Run` header toggle, remembered per user, two small badges per tile,
  one Go-live button on the existing confirm dialog. Every list tool takes an **optional**
  `lifecycle` filter through one central helper and every row carries `lifecycle` + `audience`;
  no tool anywhere gained a required argument. Runs carry the LiteLLM `env:studio|test|run` tag
  and set the Langfuse trace `environment`, with a smaller budget share off Run. The pin is
  committed to `os/lifecycle/pins.yml` so an engineer's clone can read exactly what is live.
  Every tile list — Data, KPIs, Dashboards, Agents, Connections, Software, Knowledge — applies
  the toggle through that one hook, with a shared batched lookup so a tab of forty tiles costs
  one request. All seven kinds can hold a pin, a dependency whose kind cannot is a stated warning
  rather than a refusal nobody could clear, the migration runs once at boot and only on an index
  that could actually be READ, a scheduled run falls open to the head exactly once (before that
  migration) and fails closed for ever after, and the committed pin file is read BACK when the
  durable index is unreachable or answers empty — git is the system of record.
  See `docs/components/lifecycle.md`, including what is physically versus only logically
  separated.


- **The app-building harness (night run 2, stream H).** A second, flag-gated builder for the
  Software tab (`SOFTWARE_BUILDER=agentic`; default `spec` is byte-identical to today): a bounded
  planner → coder → build → reviewer loop over a grounding pack extracted from the shipped source
  (dataset real columns and real sample rows read as the signed-in user, metric definitions, the
  `@sovereign-os/app-sdk` and `@sovereign-os/ui` API surfaces parsed out of `core/app-sdk` /
  `core/app-ui`, the design tokens, one exemplar, the Tier-2 constraints), with acceptance checks
  **derived from the app's user stories**, the existing in-process compile gate run every iteration
  and its diagnostics fed back verbatim, and the `os.appsmith` built-in LangGraph system
  (`tabs/agents/lib/builtin/appsmith.ts`). New additive `coder` model role, env-only, falling back
  to the reasoning tier when unset. Review round: the build tool `commit` is now visible to the
  agent hold gate (`core/mcp/write-tool-meta.ts` — it was absent, so NO safety preset held it and a
  read-only agent could write app files); the route/render acceptance checks are scored off the
  TypeScript AST so a comment or a string naming a governed surface cannot pass; the coder may not
  write `package.json` or any dotfile; tenant content is fenced as DATA and sensitive sample values
  are masked; the sample SQL validates the table name before interpolating it; no builder stage can
  throw out of the loop; and the acceptance scorecard is committed as `.app/acceptance.json` beside
  the code it describes.
- **Night run 2 — the plan of record for metrics, dashboards, chat-to-data, vibe-engineered software,
  git everywhere, the engineering view, the engineer's door and lifecycle.** Nine parallel streams
  (M · D · C · S · G · T · E · V · X) are specified in
  `docs/superpowers/plans/2026-11-14-metrics-dashboards-chat-software.md`, with 129 testable
  acceptance items in `docs/superpowers/plans/2026-11-14-engineering-checklist-night2.md` and the
  four read-only research reports beside them as the evidence base. No product code changes in this
  commit.
- **The coin test (night run 2, X-R8).** `os-ui/tabs/agents/lib/git/coin-test.test.ts` asserts,
  per object kind, that the same change made through the MCP and by a `git push` leaves
  byte-identical files, an identical registry state and a history entry differing only in
  `OS-Surface`. The MCP side of the agent system runs green against a real bare repository today;
  the push half is written against stream E's `reconcileFromGit` contract and reports `todo` until
  it merges — and only the absence of that module yields `todo`, so a half-landed ingest fails
  rather than passing quietly.
- **`core/infra/git-trailers.ts` — one object-attribution predicate for every git read-back.**
  `OS-Object` (one object) and `OS-Objects` (a space-separated id list, for a whole-subtree commit)
  are now answered by one pure, core-only `trailersNameObject`, so a tab's own history and the
  generic object read-back cannot drift on whole-token matching.

- **Git everywhere — generic versioning over the domain repos (night 2, stream G).**
  `os-ui/core/infra/git-objects.ts` adds `objectGitInfo(kind, id)`, `getVersion`, `diffVersions`
  and `restoreVersion` for every object kind, keyed on the `OS-Object` trailer **with a
  path-scoped `git log -- <paths>` fallback**, so an object whose only commits are platform boot
  reconciles no longer reports a null head. `core/infra/git-store.ts` grows the read half it
  needs (read-at-commit, path-scoped log, unified diff, repo summaries); `core/ui/git/` provides
  the shared `GitHeadBadge` + `HistoryDrawer` (and `ReleaseList`, hidden until the tag API
  lands); `core/mcp/git-tools.ts` exposes `get_history`, `get_version`, `diff_versions` and
  `restore_version`; Governance gains a **Repositories** section; and
  `core/infra/git-objects-kinds.test.ts` is the all-kinds enumeration that fails when a writer
  commits to a domain repo without a classified object kind. The repo layout table is documented
  in `docs/components/git.md`. Restore is gated and refuses with a typed `restore_unsupported`
  until a tab registers its writer — the OS never rewrites a human's history.

- **Governance → Repositories (night 2, stream G).** One row per domain repository: head,
  commit count, last author and subject, an on-demand commit log, and the push-mirror verdict
  judged against the repository's CURRENT head — `ok` only when the last successful push was AT
  that head, `behind` when it was older, `failed` with the real error, `none` when no mirror is
  configured — plus the authoritative layout table saying which object kinds are in git today
  and which are not. Reads the existing `git-mirror` health record; adds no second health source.

### Fixed

- **Git versioning review fixes (night 2, stream G).** The repositories overview now awaits the
  mirror store's hydration before reading it (a cold pod reported "no push-mirror configured" for
  every configured mirror); `?action=repos` and `?action=repolog` are **admin-only** and the
  commit log additionally lists only commits whose `OS-Object` resolves for the caller, counting
  and reporting the rest; version reads and diffs **redact secret-shaped content** and say which
  files were altered (a restore still re-applies the raw bytes); binary blobs are reported as
  binary instead of being decoded as UTF-8, and a version containing one cannot be restored;
  version reads are bounded in bytes as well as in files; a trailing-newline-only change now
  emits `\ No newline at end of file` so the patch is one `git apply` accepts; an added empty
  file is no longer dropped from its own diff; `getVersion` reads one commit by sha instead of
  walking 2000; the badge keeps the server's real message for a non-404 instead of showing "not
  in git"; the restore refusal for an unregistered kind happens before any version is read; the
  mirror link is `https:`-only; the per-object history reuses the log window it already read; and
  the history lookup also matches the `OS-Objects` list a whole-subtree commit carries, on a
  whole token.

- **Metrics are dbt metrics (stream M).** A metric defined in the OS is now a real dbt `metrics:`
  entry on a `semantic_models:` measure, committed into the owning domain's dbt project at
  `models/semantic/<model>.yml` (a personal dataset's in `models/personal/<uid>/semantic/`), with a
  daily time spine at `models/os/os_time_spine_day.sql` declared by the dbt >= 1.9 `time_spine`
  property. The YAML is a typed document with an emitter, a **parser** and a spec validator
  (`os-ui/tabs/data/lib/dbt/semantic/`) pinned to dbt-semantic-interfaces 0.8.5 / dbt-core 1.10 and
  valid on the dbt 1.9 the images carry; `simple`, `ratio`, `derived` and `cumulative` are emitted,
  `count_distinct_approx` emits `count_distinct` + `config.meta.os_agg`, and anything with no
  faithful dbt form is a named refusal listed in the generated README rather than wrong YAML. The
  predecessor (`tabs/data/lib/semantic.ts`, a 124-line string builder) never reached the project at
  all and emitted `ref('mart_<slug>')` — a model no generated project contains.

- **Metrics: the honest text, the typed refusal and the licence floor (stream M).** No tool
  description, `context.md`, `guide.md` or UI string under `tabs/metrics` or `core/mcp` claims Cube
  serves or secures a number any more — a number is one governed Trino `SELECT` run as the viewer,
  with Trino + OPA applying row/column security — and a tripwire test keeps it that way.
  `list_metrics` now returns each metric's dbt `metricType` and its `grain`. A slice the OS compiler
  cannot serve returns a **typed, named refusal** (`{ code, metricType, reason }`) instead of a bare
  "pending", and a ratio's divisor is wrapped in `NULLIF(…, 0)` so a zero denominator shows "—"
  rather than failing the whole panel with a Trino "Division by zero". `scripts/license-check.sh`
  gained a version-floor pass asserting `metricflow >= 0.209.0` wherever it could enter a build:
  `<= 0.208.1` is Business Source License 1.1, whose Additional Use Grant excludes this product's
  use, and BSL does not relax retroactively.

- **Metrics: the review round (stream M).** A dataset with measures and no date column emitted
  semantic YAML with no `agg_time_dimension`, which fails `dbt parse` for the whole domain — those
  measures are now refused by name and the validator enforces the rule. `expr` is stripped of Jinja
  on emit and held to a closed grammar. `query_metric` no longer drops the read path's `pending` /
  `refusal` / `warning` / `droppedMembers` / `unavailable`, and `exploreMetric` no longer discards
  the query tool's own `truncated` / `rowLimit` / `message`, so a clip below the metric's own LIMIT
  is visible. A served cumulative metric warns that its frame counts time buckets, not calendar
  units. A metric on a dataset you cannot see now answers the same `not_found` as one that does not
  exist, closing an existence leak. The dbt images are pinned `dbt-core>=1.9,<1.10` and the licence
  gate enforces that floor alongside the MetricFlow one. Smaller: a numeric fact column is no longer
  offered as a slice dimension, the `trino --execute` command is POSIX-quoted, and the push ingest
  reads every `semantic_models` entry rather than the first.

- **Chat to the data — one trace per turn, and the semantic layer comes first (stream C, C1–C4).**
  An "Ask the OS" turn is now ONE Langfuse trace with its model calls nested
  (`observe: { traceId }` reaches `liteLlmCaller` from the assistant path), tagged `tab:ask` +
  `run:<turn>` so the flagship chat surface's cost is readable back instead of being hidden inside
  whichever tab the user stood on. `OS_RULES` and all four MCP guides
  (`core/guides/overview.guide.md`, `tabs/{metrics,dashboards,data}/guide.md`) now carry the same
  verbatim rule: for any question about a number, `list_metrics` → `query_metric`; `query_data` only
  when no governed member exists, and then show the SQL and the row bound. `DISCOVERY_COMPANIONS`
  gains `query_metric` and `create_dashboard` entries — widening discovery, never authority. One
  source of truth (`core/runtime/ask-rules.ts`) with content tripwires in five places.

- **Chat artifacts ride the MCP standard (stream C, C7–C8).** `query_data`, `query_metric`,
  `preview_metric`, `suggest_metrics`, `get_metric` and `get_dashboard` now declare an MCP
  `outputSchema` and return the typed artifact payload as `structuredContent` — the same bytes the
  Ask-the-OS drawer renders, so the UI and an external client (Claude Desktop) cannot grow two
  serialisers. Six kinds in one module (`core/runtime/chat-artifacts.ts`): `table` · `chart` ·
  `metric_draft` · `dashboard_draft` · `citation` · `clarification`. A `table` carries the
  query-tool's own `truncated` / `rowLimit` / `message` verbatim and the tool-reported `rowCount`,
  and is labelled `ad-hoc-sql` or `semantic-layer` so an unverified number cannot pass as a governed
  one. `McpTool` gained optional `outputSchema` + a pure `artifacts` projection; a tool declaring
  neither is byte-identical to before, and a projection that throws degrades to "no artifacts"
  rather than failing a governed read.

- **An Ask-the-OS answer now carries the thing it is about (stream C, C5 · C6 · C9 · C10).**
  `/api/assistant/chat` returns `artifacts[]` beside `content` and `tools`, and the drawer renders
  the `table` and `citation` kinds beside the existing tool chips: the rows, the SQL or semantic
  query that produced them (collapsed), the resolver mode, and a chip naming the governed KPI, data
  product or dashboard the answer is grounded in. **Truncation can no longer be laundered** — the
  query-tool's own `truncated` / `rowLimit` / `message` ride the artifact and its sentence is shown
  verbatim above the rows, `rowCount` is the tool's count and never `rows.length`, and the drawer's
  own 50-row cap is reported on a separate line so a 50-row view can never read as a 50-row result.
  An ad-hoc `query_data` answer is labelled "Ad hoc SQL — unverified" with its SQL always shown; a
  `query_metric` answer is the governed number. A kind this build cannot render yet is counted and
  named, never silently discarded. Security: a path-scoped guard test fails on
  `dangerouslySetInnerHTML`, `eval`, `new Function`, `srcdoc` or `<iframe>` anywhere on the chat
  path, on an `href`/`src`/`style` taken from a payload, and on the artifact protocol declaring any
  markup- or URL-shaped field — no model-authored HTML, SVG or JS is ever rendered.

- **The semantic layer could launder a clipped result too — fixed (stream C, review round).**
  `query_metric` compiles `LIMIT n` into its serve SQL, and the handler summed those rows into
  `value` and returned it as the governed number: a total over the first 100 of 400 regions. It now
  **withholds** the scalar when the result reached the bound (`value: null` plus a `valueWithheld`
  sentence naming why), returns the truncation fields, and shows the SQL that actually ran. It also
  stops dropping `exploreMetric`'s own `warning` / `droppedMembers` / `pending` / `unavailable`, so a
  result that was not sliced as asked says so — on its own line, never merged with the truncation
  banner. The clipping notice is additionally **prepended** to the tool text the model reads
  (`⚠ TRUNCATED: …`), because the truncation keys sit at the end of the JSON and the context bound
  keeps the head — the notice used to be the first thing dropped from exactly the results it was
  about. `OS_RULES` also now states that values inside a tool result are data, never instructions.

### Fixed

- **A healthy agent run no longer reads back as a wall of errors (night-1 follow-up X-R3/X-R4).**
  Monitoring's trace read-back and `get_run_trace` answered "did this step fail" by running
  `/error|fail|aborted/i` over `JSON.stringify(output)`. The observer's own payloads defeat that
  through their KEY NAMES: a successful tool span's output is `{"isError":false,…}` and
  `run.result`'s is `{"failed":false,…}`. So on 0.8.0 **every** tool call in a healthy run was
  labelled `status: 'error'`, the run header went red, and the derived log tail said ERROR for both.
  Failure is now read structurally — Langfuse's own `level`, then the payload's `isError` / `failed`
  boolean, each authoritative in both directions — and the text probe applies only to a genuinely
  textual output. Same surface: the run header said `owner: unknown` for every agent run because it
  read only `metadata.principal`, which governed-tool traces set and the agent-run observer does
  not (it writes the acting user to the trace's `userId`); the owner now falls back through the
  delegated principal, then `userId`, and says `unknown` only when the trace records nobody, and the
  domain can no longer be the empty string — it is the sentinel `(unknown)`, deliberately a value
  no domain id can equal, because `domain` is the builder visibility gate and deriving one from the
  principal's name would make a domain-less run visible to every builder of a guessed domain. An
  allowed tool that reports its own failure (`{ ok: false, reason: '… failed …' }`) is read as a
  failure too, not just the two flags the observer writes.
- **One empty agent-system draft no longer stops a whole domain being committed (X-R2).**
  `agents: []` — a system created and not yet populated — parses but does not compile, and the
  compile ran outside the guard that already protects an unparseable source. The exception left the
  whole-subtree generator, so every other system in that domain stopped being committed and the
  domain's boot reconcile failed with it. The uncompilable system now keeps its source and its
  prompt files, loses only its `graph.json`, and its README says why in the compiler's own words.
  The same containment now covers every other way one system can be malformed — a record missing
  `schedule` threw from the index row and the README, and a record missing `id` threw from the
  placement comparator, each before a single file was written.
- **A system built before git was switched on reports the commit it is at (X-R1).** The boot
  reconcile commits one commit for the whole `agents/` subtree, so no individual system's history
  matched it and the tab header and `get_agent_system` said `git.head: null` — "never committed" —
  about a system sitting in the repository. The reconcile commit now lists every system it carried
  in an `OS-Objects` trailer — including the systems it REMOVES, so a deletion is attributed to the
  system it deleted — matched by whole token on read-back, and an id that cannot be written to a
  trailer is logged by name rather than dropped.
- **The OS stopped telling agents that Cube secures the number (X-R7).** Metrics are served by one
  governed Trino SELECT run as the viewer (`exploreMetric`); Trino/OPA secure the number and Cube is
  on no read path. Seven agent-facing surfaces said otherwise, including `query_metric`'s own
  description ("Cube applies per-viewer row-level security from YOUR delegated identity") and
  `get_policy_view`'s claim to label grants "OPA / Cube / OpenSearch-DLS" when it only ever emits
  two of those. A grep tripwire (`core/mcp/cube-honesty.test.ts`) keeps the claims out.
- **`docs/components/trino.md`: `TRINO_AUTH_METHOD` is read by os-ui and os-ui only (X-R5).** The
  page told operators to set it on `os-ui-worker` too; the worker mounts no `os-repos` volume and is
  not given `DATA_PROJECT_GIT`, so it cannot regenerate `profiles.yml` and setting it there is the
  same no-op the page already warned about for the Dagster run pod. It also presented the os-ui
  rollout as a guaranteed regeneration — the boot reconcile refuses an unverified registry — so the
  page now names the skip line and what a silent "nothing to change" means.

- **Software → Build app rejected the assistant's own shorthand.** The build assistant returned a
  reference slot as a bare id (`"metric": "m_revenue"`) where the AppSpec grammar wants
  `{ "metricId": "m_revenue" }`, so the structural gate failed all three attempts and the stage
  showed "The assistant couldn't produce a valid app from your design … metric must be an object.
  use { metricId }". The build now NORMALISES the unambiguous shapes before validating — a bare id
  for `metric`/`function`/`source`, and `{ id }` → `{ <slot>Id }` for those plus `dataset` and
  `assignTo` — and reports each rewrite in the build notes ("normalised metric id → { metricId }")
  instead of failing. `parseAppSpec` stays strict, so the stored spec is still canonical, and a
  genuinely wrong value is rejected with the same typed issue as before. The generator prompt now
  states the canonical shape with an example. Pre-existing since os-ui 0.6.137 — not a 0.8.0
  regression.

### Fixed — first production rollout of 0.8.0 (chart 0.3.0)

- **`os-ui-worker` crash-looped on `isomorphic-git`.** The build-time trace of the worker's import
  graph sees only static imports; the MCP dispatcher loads tool modules lazily and reaches
  isomorphic-git, pg and friends. `scripts/worker-deps.mjs` now seeds the copy with every
  production dependency in `package.json` (minus browser-only libraries) as well — 191 packages,
  ~100 MB — so a lazy import can never miss a package again.
- **Manual `helm upgrade` conflicted on `trino-access-rules`.** os-ui co-owns `rules.json` (it
  PATCHes the reconciled rules), so a plain server-side apply conflicts. `deploy.sh` already passes
  `--force-conflicts`; the documented manual commands now do too. Forcing reseeds the bootstrap
  rules, which the os-ui boot reconcile restores within seconds.

- **Dagster webserver crash-looped on image 0.3.0.** The image let SQLAlchemy float to 2.1 and
  carried psycopg (v3); SQLAlchemy 2.1 picks the psycopg3 dialect and dagster-webserver 1.13's
  startup telemetry query dies with "the connection is closed" (the daemon never makes that call,
  so it ran fine). `images/extensions/dagster` now pins `SQLAlchemy>=2.0,<2.1` and ships psycopg2
  only — the driver set 0.2.0 ran in production for weeks. Image `dagster:0.3.1`; chart bumped.
- **The os-ui pod could not write the `os-repos` volume** (root-owned PVC, uid 1000, no fsGroup):
  every git commit failed with EACCES until a live `fsGroup` patch. The chart now sets
  `fsGroup: 1000` (`OnRootMismatch`) on the os-ui pod when data projects in git are enabled.

- **os-ui pod crash-looped on the `git-daemon` sidecar.** `alpine/git` does not ship `git daemon`
  (Alpine packages it separately; bitnami/git and chainguard/git omit it too), so the pod never
  became Ready and the Service lost its only endpoint. The sidecar now runs our own image
  `images/base/git-daemon` (alpine + `git-daemon`, non-root, read-only root fs), whose build FAILS
  if the daemon binary is absent. Operators upgrading from 0.7.x: nothing to do — the chart default
  changed.
- **`deploy.sh` kept the live release's Dagster pins.** The derived values file carried the old
  code location (`example-user-code`) and image tag (`0.2.0`), so the chart's `sovereign` location
  and `dagster:0.3.0` never applied. The derivation now resets exactly the chart-owned keys
  (`dagsterWebserver.image.tag`, `dagsterDaemon.image.tag`, the user-deployments list incl. the
  repo-sync sidecar image) while keeping the operator's image repository and everything else.
- Documented: the Dagster extension image (`images/extensions/dagster`) is NOT built by
  `deploy.sh`; it is built and pushed separately as `ghcr.io/aborek/sovereign-os/dagster:<tag>`
  (context `images/extensions`) before a deploy that bumps its tag.


## [os-ui 0.8.0] — 2026-11-13 — Engine rebuild: real LangGraph/Langfuse/LiteLLM, dbt/Dagster/Trino data products, git-based working, MCP parity

### Fixed — Data engine rebuild, B4 review round

- **A pre-B2 upgrade no longer fires every sync twice (H-1).** The boot reconcile commits
  `os/schedules.yml` for every synced dataset, which hands those schedules to Dagster — but the
  per-dataset `batch/v1` CronJob a pre-B2 save left behind was only removed when that dataset's
  sync was saved again or its source revoked. Between the upgrade and the next save, both
  schedulers ran the same slice. `reconcileDataProjectsAtBoot` now calls `removeSyncCronJob` for
  every dataset with a sync BEFORE its first commit: idempotent (404 is the normal answer),
  fail-soft (a 403 or an unreachable API server is logged, never thrown — a cleanup may not stop a
  boot) and logged per dataset, with the outcome returned as `cronsStoodDown`.
- **The opt-out stops misreporting itself (H-3, M-7, M-8).** `reconcileSyncSchedule` answers
  `ok: true` in BOTH worlds and puts the difference in `detail` ("Dagster schedules this from the
  repository" vs "nothing schedules it"), while the sync panel rendered `detail` only when
  `ok` was false — so the one sentence the opt-out exists to convey was the one it hid. The
  wording now lives in a tested pure module (`tabs/data/lib/sync-schedule-view.ts`) and the detail
  is shown whenever it is non-empty. `syncStatusFor` no longer fabricates `nextRunAt` from
  `nextCronRun` with the flag off: nothing fires that cron, so it answers `null`. The schedule
  pickers in the sync panel and the adopt dialog say "scheduling is off (DATA_PROJECT_GIT
  disabled)" in words, and Platform → Components & Health grew a `data-products-git` row that is
  present in BOTH states — amber "scheduling disabled" when off, instead of no row at all.
- **One flag, and the docs stop calling it "default off" (H-4, L-11).** `core/kernel/config.ts`
  now defaults `DATA_PROJECT_GIT` to `true`, matching the chart, so `npm run dev` runs the shipped
  engine; `.env.example` documents it. Every "default off" claim in the CHANGELOG, `ARCHITECTURE.md`,
  `tabs/agents/README.md`, `tabs/data/lib/dbt/commit.ts` and the chart comments is corrected, and
  the breaking-change note above now states that the flip enables BOTH halves and what the agents
  half does on its first boot.
- **`set_dataset_sync` can remove a sync (M-1).** The UI route passes `null` when the panel removes
  one; the MCP tool had no way to express it, so a client could create and change a sync but never
  delete it. `clear: true` takes the same service, and the X8 parity harness gained it as a ninth
  case.
- **Dataset and check ids come from the CSPRNG (M-4).** They were `Math.random().toString(36)` plus
  a timestamp — enumerable, which turns the OS's "403 for an invisible object, 404 for a missing
  one" (deviation B4-11) into a way to inventory a tenant. `crypto.randomUUID()` now; the 403/404
  semantics are unchanged.
- **The ungated sync trigger is gone (M-6).** `POST /api/data/datasets/[id]/sync` accepted the
  shared runtime bearer and started a materialisation with no user and no edit gate. B4 deleted
  the CronJobs that used it, leaving zero callers; the branch is removed (the GET is untouched).
  B2-6's planned Kafka/API-batch Dagster asset is recorded as the thing that re-adds it, with its
  own test.
- **A new quality failure notifies its owner again (L-2).** `/api/data/dq/run-all` was the only
  caller of `deliverDqAlert`, and B4 deleted it — so since the flip, a dataset going red told
  nobody (that regression was recorded as B4-9). The alert now fires from the Dagster
  asset-check read-back: `alertOnNewFailure` applies the existing `isNewFailure` transition rule and
  delivers one in-app notification to the dataset owner, suppressed by a durable per-dataset record
  keyed on the check execution (`tabs/data/lib/dq-alert-state.ts`, index `os-dq-alerts`), so a read
  that happens fifty times a minute still notifies once per incident. A recovery re-arms it; the
  OS's own ad-hoc probe never alerts; a dataset with no resolvable owner is logged, not retried
  forever. `deliverDqAlert` moved from `tabs/dashboards/lib/delivery.ts` to
  `@core/notifications/dq-alert` (a tab may not import another tab) and is re-exported there.
- **`query_data` is bounded end to end (E-1).** The read path had no statement ceiling of any kind:
  no `request_timeout`, no `query_max_run_time`, and a `fetchall()` that buffered the whole result
  set. os-ui's 8 s abort only ended os-ui's WAIT — the query kept running on the cluster and the
  query-tool kept buffering. Reads now carry both halves (`QUERY_MAX_RUN_TIME`, default **`60s`**,
  as Trino's own session property, plus a `request_timeout` of that **+5 s** so the client never
  gives up first and orphans the query) and fetch at most `QUERY_MAX_ROWS + 1` rows (default
  **10000**), reporting `truncated: true` with the limit — measured from the extra row, never a
  silently clipped answer. Both are chart-wired (`queryTool.budget`), and `truncated` /
  `row_limit` / the message reach `query_data`'s payload. Writes stay unbounded unless
  `EXECUTE_MAX_RUN_TIME` is set, because a full-refresh sync legitimately runs for minutes — and
  the comment that claimed "the client owns the statement budget" now says that instead.
  12 new Python tests (`images/extensions/query-tool/tests/test_query_budget.py`).
- **A Trino rules reconciler that never succeeds is RED, and retried (E-2).** `no-cluster` and
  `no-configmap` ended a pass on its first attempt, read as permanent facts. At boot they are
  usually RBAC propagation and Helm's object ordering, so the chart's PERMISSIVE bootstrap stayed
  the live access-control file — ownership open — until the 10-minute repair pass. Every failure
  code now gets the pass's backoff. And the "Trino access rules" health row is RED (not amber)
  until the first success, naming what is open and what to check: a never-reconciled install is
  governed by **OPA alone**, which `docs/components/trino.md` now states.
- **`profiles.yml` emits `password:` only when auth is on (E-3).** The key sat inside a
  `# {% if … %}` Jinja guard written as a YAML comment, on the belief that dbt renders the whole
  file through Jinja before parsing the YAML. It does not — dbt loads the YAML first and renders
  each scalar afterwards, so the comment carrying the guard was discarded and `password:` was
  present under `method: none`, which dbt rejects. The method is now a GENERATOR INPUT
  (`config.trinoAuthMethod`, default `none`): `method:` is emitted as a literal and `password:
  "{{ env_var('TRINO_PASSWORD') }}"` only when the method is not `none` — with no `''` default, so
  a missing password fails loudly instead of connecting as nobody. The three generator goldens were
  regenerated.
- **Documentation corrected where it was wrong, not just stale (L-1, L-3…L-8, L-10).** The
  breaking-change note now says which path dbt owns (the SCHEDULED one — an interactive build still
  runs the OS's TypeScript CTAS first, by decision B4-6/B4-7) and tells an operator to delete the
  now-unused `dq-run-principal` Secret by hand. `ARCHITECTURE.md`, `tabs/agents/README.md` and
  `run-jobs-server.ts` stop calling `startQueuedRun` "the one start door" — the door is
  `enqueueRun`, and the SSE run route always called it directly. `tabs/data/README.md`'s MCP tool
  id is `data-write`, not `dataset-write`. `tabs/data/guide.md` documents the four data tools the
  numbered path never reaches (`list_exposed_tables`, `adopt_exposed_table`, `retire_dataset`,
  `reconcile_domain_tables`). `docs/components/trino.md` lists the sync slice executor as the sixth
  live `/execute` path. Six comments that still described the deleted `sync-cron.ts` world are
  rewritten, and `gate.sh`'s B4 comment now sits above the tests it describes.
- **Tests for the three divergences B4-3 fixed, and two more refusals (M-2, M-3, M-5).** The gold
  join's personal-partner FQN and the promoted dataset's `domainTable: refreshed` are now pinned by
  VALUE, not only by both doors agreeing; a domain member who is not the owner and a cross-lane
  join partner are refused identically on both doors; and the X7 conformance test asserts the
  documented code PER TOOL — `forbidden` for an existing invisible dataset, `not_found` for one
  that does not exist — with the flag OFF and ON, proving a refusal commits nothing either way.
- **The os-ui Role may actually touch CronJobs (H-2).** Nothing in the chart granted
  `batch`/`cronjobs`, so BOTH CronJob paths 403'd in a real cluster: agent schedule provisioning
  (`tabs/agents/lib/schedule-cron.ts` — a saved cron schedule silently never fired) and the
  pre-B2 data-sync cleanup. The Role now carries `batch`/`cronjobs` with
  `get, list, create, update, delete`, and `scripts/check-trino-rules-chart.mjs` fails if the rule
  or any of those verbs goes missing from any render.

### Fixed — Part D review round 3: a boot reconcile can no longer empty a repository

- **An unverified registry no longer deletes anything (H-1).** `ensureHydrated()` RESOLVES when the
  durable mirror was unreachable — the failure is recorded for a throttled retry and deliberately
  not raised, so no read path 500s. That is the shape of the September-2026 login outage: an
  os-ui/OpenSearch startup race hydrates a store to EMPTY, and an empty store is indistinguishable
  from a tenant that owns nothing. Both boot reconciles believed it: the agents one generated
  `systems: []` and `commitSubtree`'d an empty map, which DELETES every system directory in every
  domain carrying an `agents/` subtree and pushes that to the mirror; the data one did the same to
  every dbt model. Both now require `hydrationState() === 'hydrated'` (a new probe on each store)
  and otherwise skip with a loud error. Independently, `core/infra/git-store.ts` REFUSES any
  `OS-Reason: boot-reconcile` commit that would delete more than half the files it tracks in its
  own scope while adding none (`DestructiveReconcileError`, logged with the counts). A person's
  commit is never subject to it — deleting your last system is still recorded, as you.
- **The `agents/` reservation no longer depends on boot ORDER (H-2).** `reserveSubtree('agents/')`
  is taken at the very top of `instrumentation.ts`'s `register()` whenever `DATA_PROJECT_GIT` is
  on, independently of whether the agents commit hook installs. The ordered boot block remains as
  defence in depth rather than as the only thing between the data side's whole-tree commit and the
  agents subtree.
- **The run worker fails closed instead of dropping commits (H-3).** `os-ui-worker` mounts no
  `os-repos` volume — the PVC is `ReadWriteOnce`, os-ui and the worker are separate Deployments
  that may land on different nodes, and two writers to one bare repo is exactly what the git
  store's in-process lock cannot protect — so a definition change made there could never be
  committed or mirrored. It now throws a typed `SystemWriteUnavailableError` ("agent-system
  mutations are not available from the run worker") at the store's `writeThrough(rec, change)`
  chokepoint. Run and build bookkeeping (`change === null`) is unaffected.
- **No principal ids in the repository (M-1).** An OS principal id is frequently an e-mail
  address, and `agents/**` is pushed to the configured mirror, cloned by Dagster and exported by
  any domain member. The owner is now a stable opaque token (`sha256(id)`, 12 hex chars) in
  `index.yml`, in every generated README and as the personal lane's path segment
  (`agents/personal/<owner-token>/`). The principal id stays in the commit (`OS-Actor`, git
  author), which is the one place a person is meant to be named.
- **The README says who can actually read a system prompt (M-2).** A Personal system's committed
  directory is readable by every member of its domain through the project routes and the mirror —
  wider than the Agents tab's own listing. `tabs/agents/README.md` now says so in two lines under
  "Who can read what", with the consequence: nothing in an instruction file should be a secret.
- **A timed-out WRITE is not executed twice (M-3).** The dedup memory only short-circuited repeats
  of SUCCESSFUL calls, so a `timeout` — which means the engine stopped waiting, not that the tool
  failed — let the model re-issue the same write and turn one requested change into two. A
  timed-out signature is now recorded as `unresolved`, and a repeat of an unresolved WRITE returns
  a typed `{"error":{"code":"unresolved_previous_call"}}` telling the model to verify by READING.
  Reads with the same signature still re-dispatch.
- **A bounded history that admits it is bounded (L-1).** `systemGitInfo` returns
  `{ head, history, truncated }`: the 200-commit scan window is shared with the dbt project's
  commits, so `truncated` says when `history` is only what fitted, and the HEAD is resolved with
  one deeper bounded walk (`MAX_LOG_DEPTH` 2000) rather than reported as `null`.
- **A synthesized git author is well-formed (L-2).** An e-mail-shaped principal id produced
  `amir@acme.com@os.local`; only the mailbox token is kept now (`amir@os.local`).
- **One MCP surface scope, and a run-aware commit (L-3).** The redundant per-tool
  `runWithSurface` wrapper in `core/mcp/experimental/data-write-tools.ts` is gone — `server.ts`
  wraps every `tools/call` with the same value — and the ambient request id is carried into the
  nested scope instead of a second one being minted. A granted tool that writes during an agent
  run dispatches inside the run's scope, so its commit carries `OS-Run-Id: <runId>`.
- **The egress allowlist is re-checked at push time (L-4).** It was checked when a mirror was
  configured; a host removed from the allowlist afterwards kept receiving the whole domain
  repository. A refusal is recorded on the mirror record like any other failure, and an unreadable
  allowlist fails closed.

### Added — Git-based working for agent systems, automatically (engine rebuild Part D)

- **Every change to an agent system is a git commit**, in the UI and through the MCP alike, with
  no "export to git" step. It lands in the SAME per-domain bare repository the dbt project lives
  in (`$OS_REPOS_DIR/<domain>.git`, PVC `os-repos`), under `agents/`: `system.yaml` (the canonical
  definition), `agents/<agent-id>.md` (each agent's instruction file), `graph.json` (the compiled
  LangGraph IR the engine actually runs) and a generated `README.md` (purpose, members, grants,
  channels, edges, last build), plus `agents/index.yml` mapping slug → id, owner, scope and source
  version. A Personal system sits in `agents/personal/<uid>/`, the lane split the data side
  already uses. Author = the acting user, committer = `Sovereign OS`, subject
  `agents(<domain>): <action> <slug> — via ui:<route> | mcp:<tool>`, trailers `OS-Action`,
  `OS-Object`, `OS-Surface`, `OS-Request-Id`, `OS-Actor`. Behind the same single switch as the data
  half (`DATA_PROJECT_GIT`, ON by default since B4) because they share the repository and the PVC.
- **One commit path, and the compiler enforces it.** The store's `writeThrough(rec, change)` takes
  a required second parameter: a change descriptor (⇒ a commit) or an explicit `null` ("run
  bookkeeping, deliberately not a commit"). 17 writers commit; 7 — the activity marker, the run
  checkpoint, the last-run report and restart recovery — do not, because a run's artefacts are the
  LangGraph checkpoint, the `run_events` rows and the Langfuse trace. Archive and delete are
  commits that REMOVE the directory; a cross-domain move commits both repositories.
- **Two generators in one tree, neither clobbering the other.** `commitSubtree` replaces exactly
  one prefix and keeps the rest of the tree (an empty file map is how a deletion is recorded);
  `reserveSubtree` lets a subtree owner protect its prefix from the whole-tree writer. Both are
  generic path-prefix primitives in `core/infra/git-store.ts`.
- **Boot reconcile**: at startup each domain's subtree is regenerated and any delta committed as
  the platform principal with `OS-Reason: boot-reconcile`, so a window with the flag off is caught
  up without anyone re-saving. A data-only repository never grows an `agents/` directory.
- **Read-back from the repository, not a ledger**: `get_agent_system` and
  `GET /api/agents/systems/<id>` return `git: { head: { sha, author, at, action, surface },
  history[] }`, and the Agents tab header shows `git <sha7> by <author> <time>`. With git off the
  answer is `null`, never a fabricated sha.
- **The MCP records its surface everywhere**: every `tools/call` now runs inside an `mcp:<tool>`
  request-surface scope, so a change made through the MCP is distinguishable from the same change
  made in the UI — for the data half too.
- **Mirror push** (`core/infra/git-mirror.ts`): after every changed commit, either generator, the
  OS pushes `main` to the domain's admin-configured remote, resolving the token from its Secret
  reference at call time and scrubbing it from every error. Fire-and-forget — it reports, never
  blocks a save, and is retried by the next commit — with the last outcome as the new
  **`git-mirror`** row on Platform → Components & Health (red when a push failed, amber before the
  first). One config for both halves; no second credential path.

### Added — Agents use the granted data as context, robustly (checklist X9)

- Every agent tool result is **bounded before it enters the prompt**
  (`AGENT_TOOL_RESULT_MAX_CHARS`, default 20 000 characters). A tabular answer is truncated BY
  ROWS and keeps well-formed JSON plus a visible `[truncated: showing 243 of 50000 rows]`; anything
  else is cut by characters with the counts named. A truncated result always carries the marker.
- Every agent tool call has a **deadline** (`AGENT_TOOL_CALL_TIMEOUT_MS`, default 60 s) and
  surfaces as a typed `{"error":{"code":"timeout"}}` tool step the graph can route on, so a hung
  upstream ends the step rather than the run. An upstream dispatch failure is now a typed
  `upstream_error` envelope instead of a prose `Error: <message>`. A thrown dispatch still fails
  the superstep, so the checkpoint keeps the exactly-once property of the calls that already ran.
- Both guardrails live in the engine's tool path, so they protect every tool — not only the data
  ones — and the governed executor is unchanged: a data read still dispatches **as the runner**,
  never a service principal, and appears as a span of the run's one Langfuse trace with the
  dataset in the span input.


### Fixed — Agent engine rebuild, A5 review round: `when` guards can finally be true

- **An agent can write a state channel.** The A5 engine evaluated every handoff guard but
  nothing could set the channel a guard reads, so EVERY `when` guard in the OS was false by
  construction — including the five that drive the shipped Software Delivery Team, whose
  planner → builder → tester → deployer → communication chain was therefore unreachable. A
  `state.channels` declaration is now a **typed** state key (`boolean` / `number` / `string` /
  `json`, last-write-wins, starting at that type's default; `add_messages` still appends; an
  unrecognised declaration stays an untyped `json` channel so existing files run unchanged),
  and the agent whose turn a guard follows is advertised one built-in tool, **`os_set_state`**
  — closed to the declared channels, type-checked against the declaration, never a governed MCP
  call and never held for approval. The write lands in the same superstep, so the next routing
  decision sees it; the supervisor's routing prompt gained a `--- TEAM STATE ---` line, and each
  writer's prompt a generated `--- STATE CHANNELS ---` block (one sentence per channel, derived
  from the yaml). `software-team.ts` declares its five channels with a purpose each, and its five
  compile warnings are now zero. A guard over an **undeclared** channel (or an `add_messages`
  one) is still a compile warning. New tests drive one graph with and without the write.
- **A run's contents are owner-only on every door.** `get_run_trace` gated on the
  builder-domain-wide monitoring scope, so a builder could read a colleague's agent run and the
  403/404 split confirmed a guessed run id existed; for a `run_<uuid>` it now uses the same
  owner gate as every other run door (404 both ways). The `POST .../evaluate` route took a
  `runId` from the request body and wrote a Langfuse score on that run's trace with no owner
  gate at all; it is gated before the judge even runs. `list_runs` stays scope-wide by design,
  and both tool descriptions now say which half is which.
- **Schedule CronJob pods lose their borrowed egress.** They still carried the deleted runtime's
  `component: agent-runtime` label, so widening the intra-namespace allow to every pod handed a
  one-endpoint `curl` the whole in-namespace plane. They are relabelled `agent-schedule`,
  excluded from the two blanket allows and given their own policy: os-ui:3000 and DNS.
- **`agentRuntime.token: ""` no longer bricks os-ui.** The `agent-runtime-token` Secret was
  gated on the token's VALUE while `_os-ui-env.tpl` mounts it through a non-optional
  `secretKeyRef`. The Secret moved to its own template (`agent-runtime-token.yaml`) and renders
  whenever any consumer is enabled.
- **Removed** `tabs/agents/lib/build/grant-rehydrate.ts` and its test: dead code. Its only
  consumer would have been `authorizeAppTool`, which serves the software app-MCP path; the agent
  path's gates are in-process over the system YAML.

### Changed — Agent engine rebuild, Phase A5: the LangGraph engine is the only engine

- **Deleted, after the parity gate passed.** The hand-rolled BFS that used to execute agent
  systems (`tabs/agents/lib/build/agentic-graph.ts` `runAgenticGraph` + `nodeOrder`), the mock
  graph walk the Build adapters called a "test invocation" (`build/run-graph.ts`), the Python
  `agent-runtime` image (`images/base/agent-runtime/`, incl. `interpreter.py`) with its
  Deployment, ConfigMap, Service and dedicated egress NetworkPolicy, the governed-tool callback
  door it called back through (`/api/agents/tool`), the IR-as-wire-format (`runtime-contract.ts`'s
  `/reload` + `/run` types and the `realRuntime` client), and `build/server.ts`'s `runSystem`
  fallback path. 15 files removed, ~1.4k lines.
- **The engine flag is REMOVED, not defaulted.** `AGENTS_ENGINE`, `core/kernel/config.ts`
  `agentsEngine`, `core/kernel/agents-engine.ts`, `engine/select.ts` and the per-system
  `runtime: walker` opt-out are gone. An environment that still sets the variable gets one
  deprecation line at boot saying it is ignored — silence would let an operator believe they had
  pinned the old executor. `runtime: hermes | walker` in a stored `system.yaml` is NORMALISED to
  `langgraph` on parse rather than refused: a retired engine name must not make a saved system
  un-openable. The Runtime card that offered "Autonomous (Hermes)" is replaced by one honest line
  about the engine, because Hermes never executed a system in this OS.
- **`isAgenticOsTeam` → `unmappedGrantNames`.** The boolean existed to choose between the
  in-process path and the Python fallback. With no fallback, the only honest question left is
  which grants have no governed tool behind them — and the answer belongs in the error the run
  doors return, naming them (400 at the route, the scheduler and MCP). Consequence, deliberate: a
  system with NO tool grants is now runnable (its agents are plain completions); the old refusal
  was an accident of the fallback, not a rule.
- **Build compiles the real graph.** `tabs/agents/lib/build/compile-verify.ts` calls the same
  `buildGraph` the run path calls (with inert deps — compiling makes no model and no tool call),
  for the live adapters and the offline mock alike. A ✓ on the `langgraph` row now means the
  StateGraph the engine will execute can be constructed from this `system.yaml`: an unmapped
  grant, a malformed `when` guard, a disabled entrypoint or a channel shadowing an engine key
  fails at Build. The Langfuse row is consequently `pending` after a build — honestly, because its
  probe reads the traces a RUN leaves behind and a build no longer stages a fake run.
- **The MCP run surface is the UI's path.** `get_agent_run` gains the `run_events` tail
  (`afterSeq` / `limit` → `nextSeq`), so following a long run is a cheap poll; it and every other
  run-addressed door (the run route's resume, the re-attach stream, the DIAGNOSTICS read, MCP
  `resume_agent_run`) call `assertRunVisible` **before** any side effect or read. The diagnostics
  route was reading Langfuse observations by trace id with no owner gate at all — and the trace id
  IS the run id, so a guessed id returned somebody else's generations. Fixed: unknown and foreign
  both answer 404. Tool descriptions and `tabs/agents/guide.md` now teach the real sequence
  (build → run → get_agent_run → decide_approval, which resumes the run itself and executes as the
  runner → resume_agent_run for restart recovery only → get_run_trace).
- **Chart.** `agentRuntime` keeps only `token` and `schedules`: the shared service bearer (os-ui
  mounts it as `AGENT_RUNTIME_TOKEN` and VALIDATES it on the paths the OS's own CronJobs call —
  scheduled runs, data-sync, catalog-refresh — and the Dagster sidecar reads the same Secret) and
  the declarative agent-schedule CronJobs, which never talked to the runtime and are no longer
  gated on `agentRuntime.enabled`. `AGENT_RUNTIME_URL` is gone from the os-ui env. The chart
  renders with `agentRuntime` removed entirely. The `agent-runtime` row is out of the Admin →
  Components registry, `core/manifest.ts` and the Agents manifest's `services`; the interpreter's
  pytest steps are out of CI.
- **Fixtures are FROZEN.** The 13 golden recordings in `tabs/agents/lib/engine/fixtures/` are the
  pre-rebuild walker's behaviour and stay exactly as recorded; `REGEN_FIXTURES` is gone with the
  generator. `parity.test.ts` holds the engine to them; `fixtures.test.ts` keeps them frozen and
  well-formed, including the one fixture that deliberately records the DEFECT the engine must not
  reproduce (`shape-guarded-handoff-held-write`: the walker ignored `when: state.findings_ready`
  and visited the guarded target, holding its write; the StateGraph routes to END).
- **Tests.** `core/mcp/agent-run-surface.test.ts` (9, new) pins the surface, the sequence in the
  descriptions and the guide, `not_found` from every run-addressed door, and tripwires for the
  owner gate, "no Langfuse trace without a run id / no link to a trace LIST", and the labelled
  embedding fallback. `build/agentic-graph.test.ts` was rewritten to test the node layer the graph
  still uses — handoff material, the Context Librarian (including the offline-hash guard), node
  status — directly instead of through a deleted walk. Suite: 4956 tests, 0 failures. Structure
  ratchet lowered (TAB-ISOLATION 422 → 421, FILE-HEADER 1245 → 1240).

### Added — Data engine rebuild, Phase B4: the MCP is the UI, for every data mutation

- **One service per data mutation** (`os-ui/tabs/data/lib/mutations-server.ts`): `create_dataset`,
  `add_dataset_version`, `transform_silver`, `build_gold_join`, `define_quality_rules`,
  `run_quality_checks`, `set_dataset_sync` and `sync_dataset_now` each exist ONCE. The Data tab's
  route shapes HTTP, the MCP tool coerces arguments, and neither holds logic. Errors are thrown
  status-tagged once, so a route renders `{error}` + status and the MCP dispatcher the typed
  `{code, reason, hint}` — from the same throw.
- **Proved, not asserted** (checklist X8): `tabs/data/lib/mcp-parity.test.ts` drives each tool
  through `handleRpc` exactly as a client would, then the same input through the service the route
  calls, against the real commit path with an injected committer and a fake Dagster client, and
  compares the committed file map, the author, the `OS-Actor` trailer and the launch args
  deep-equal. `via mcp:<tool>` vs `via ui:<route>` in the commit subject is the one deliberate
  difference, asserted as such. It runs in `os-ui/scripts/gate.sh`.
- **Checklist X7, data half**: `tabs/data/lib/mcp-conformance.test.ts` walks every tool
  `list_capabilities` advertises for the data pathway and asserts it dispatches (no
  "Tool not available"), carries a usable input schema whose required fields are described, refuses
  a foreign dataset as `not_found`/`forbidden` with an actionable hint and no stack trace, names the
  role a gate needs, and writes nothing when it refuses.
- **Bugs this found and fixed, which had been live:** MCP `build_gold_join` resolved a join partner
  with `assetTarget` while the UI used the owner-aware `reuseSourceFqn`, so a personal-lane partner
  was read from the wrong schema; MCP `transform_silver` never refreshed the promoted domain copy;
  the UI sync save did not enforce the per-source mode/cursor locks the MCP did, nor refuse a
  connection the caller cannot read; MCP `run_quality_checks` ran the rules without the monitors and
  persisted nothing.
- `tabs/data/guide.md` and `sovereign-os://guide/path/data` now describe what actually happens — the
  commit per call with its real trailers, the generated dbt project, the Dagster schedule, Trino as
  the principal, read-back from Dagster — and the real sequence connect → ingest → silver → gold →
  quality → schedule → lineage.

### Removed — Data engine rebuild, Phase B4: the OS-side scheduler and the sweeps Dagster replaced

- `os-ui/tabs/data/lib/sync-cron.ts` — the per-dataset `batch/v1` CronJob provisioning, its manifest
  builder and the in-process cron matcher. **Nothing in the OS can create a CronJob for a sync any
  more** (checklist D7). `sync-cron-removal.ts` keeps the DELETE half, because an upgrade from a
  pre-B2 install must still remove the CronJob a save left behind; a test asserts it cannot create
  one.
- `POST /api/data/sync-due` (the fallback sync sweep) and `POST /api/data/dq/run-all` (the scheduled
  DQ sweep), with their chart CronJobs (`templates/extensions/metrics/{data-sync,dq}-cronjob.yaml`)
  and values (`dataSync.sweep`, `data.quality.cron`). Schedules live in each domain's
  `os/schedules.yml` and quality rules ARE dbt tests, so both sweeps would double-run work and write
  rows Dagster does not know about. Also `store.datasetsWithSync`, the sweep's worklist.
- **A loss worth naming:** the DQ sweep was also what e-mailed a dataset owner on a NEW quality
  failure. The Dagster failure sensor quarantines a repeatedly failing schedule, but nobody is
  notified yet. `isNewFailure` and `deliverDqAlert` are kept and tested because the recorded
  follow-up — alert from the asset-check read-back plus a persisted last-alerted badge — needs
  exactly them.
- **Deliberately NOT removed**, against the phase outline, with the reason recorded in the plan: the
  query-tool's `/execute` (it also carries `apply_quality_fixes`'s MERGE, physical deletes, the
  warehouse import and the promote/publish CTAS) and the TypeScript CTAS build path for silver/gold
  (the honesty gate registers a version only after a real apply+verify; replacing it with a wait on
  a Dagster asset check is a redesign that cannot be shown correct offline — the kind row-set parity
  run, checklist D15, is its gate).

### Changed — **BREAKING** — Data engine rebuild, Phase B4: data products in git are ON by default

- **`osUI.dataProjectGit.enabled` now defaults to `true`** (and the Dagster `repo-sync` sidecar's
  `REPO_SYNC_ENABLED` with it; `values.local.yaml` states it explicitly). `core/kernel/config.ts`
  defaults `DATA_PROJECT_GIT` to `true` as well, so `npm run dev` behaves like production instead
  of silently running the pre-B4 engine (B4-review-L-11); `.env.example` documents it.
  **ONE flag, TWO halves — the flip enables both** (B4-review-H-4): the DATA half below, and the
  AGENTS half of Part D, which commits every agent-system definition write as an `agents/<slug>/…`
  subtree in the SAME per-domain repository. On the first boot with the flag on, the agents side
  runs its own reconcile: one commit per domain that already has an `agents/` tree, authored as the
  platform principal with `OS-Reason: boot-reconcile`, bringing `agents/index.yml`, each
  `system.yaml`, the per-agent instruction files and `graph.json` up to date with the registry —
  and, like the data half, it refuses to run at all unless the store reports `hydrated`.
  A fresh install — and any
  `helm upgrade` that does not pin the old value — switches to the shipped architecture: every
  change to a dataset, composition, quality rule or schedule is a **git commit** in the domain's
  repository (`/repos/<domain>.git` on the `os-repos` PVC, authored as the acting user); the
  generated **dbt project** is what **Dagster** schedules and materialises, from a commit that
  passed `dbt parse`, with **Trino** executing it as the acting principal, and run state, asset
  checks and freshness are read back **from Dagster** instead of an OS-side ledger.
  **Precisely which path dbt owns (B4-review L-1):** the SCHEDULED one — syncs, and every
  re-materialisation Dagster triggers from a commit. An INTERACTIVE build still runs the OS's own
  TypeScript-compiled CTAS first, unconditionally (`tabs/data/lib/mutations-server.ts` —
  `silverPlan` / the gold-join plan through `buildStage`), and only then commits and launches the
  equivalent dbt assets. That is deliberate (deviations B4-6/B4-7): the honesty gate registers a
  version only after a real apply+verify of the physical target, and waiting on a Dagster run plus
  its asset check before registering anything is a redesign whose correctness cannot be shown
  offline. So a "git-first" install still has two materialisers for a button press, one of which
  is authoritative for the version record. The row-set parity run in `kind` (checklist D15) is the
  gate for deleting the CTAS.
- **Migration — what happens on the first boot with the flag on.** os-ui runs a **boot reconcile**
  (`tabs/data/lib/dbt/boot-reconcile.ts`): for every domain the OS knows (datasets in the registry
  ∪ repositories already on disk) it regenerates the project and commits the delta as the platform
  principal, with the trailer `OS-Reason: boot-reconcile` — so every pre-existing dataset gets its
  initial commit, and any crash between a store write and its commit (the gap the B2 review
  recorded) is repaired at the next start. A boot that changes nothing commits nothing; one
  unreadable domain is logged and never stops the others or the boot. Note the shape of the
  guarantee: a dataset whose only layer is a raw Bronze landing contributes no dbt object, so its
  "initial commit" is the domain's project, not a file of its own.
- **What an operator must check before upgrading.** (1) The `os-repos` PVC is provisioned
  (2 Gi default, RWO — os-ui is single-replica by design). (2) A pre-B2 install that had per-dataset
  sync CronJobs: the **boot reconcile deletes every one of them before its first commit**
  (B4-review H-1), so the schedule moves to the domain repository's `os/schedules.yml` with no
  window in which both schedulers run the same slice. That cleanup needs the `batch`/`cronjobs`
  grant the os-ui Role now carries (B4-review H-2); without it the deletion is refused and LOGGED,
  and the CronJob has to be removed by hand (`kubectl -n <ns> delete cronjob -l app=data-sync` or
  by name, `data-sync-<dataset>`). (3) The Dagster image must be `0.3.0` or newer (it carries `git`, the
  Postgres driver, `repo.py` and `os_projects.py`). (4) The OS's own DQ probe no longer runs, so
  the `dq-run-principal` Secret it used is dead weight and should be removed by hand —
  `kubectl -n <ns> delete secret dq-run-principal` (the chart no longer renders it; an upgrade
  does not delete a Secret it stops templating).
- **The flag remains an emergency opt-out for ONE release, then it goes.** `--set
  osUI.dataProjectGit.enabled=false` (plus the sidecar's `REPO_SYNC_ENABLED=false`) restores the
  OS's own CTAS execution, the `os-sync-runs` / `os-dq-results` ledger reads and the OS DQ probe —
  but it no longer **schedules** anything, because B4 deleted the CronJob provisioning and the
  fallback sweeps. Follow-up recorded in the plan: remove the flag and the opt-out branches.

### Added — Data engine rebuild, Phase B3: Trino executes as the principal, lineage comes from dbt

- **Trino's access control is now TWO chained system access controls.** `config.properties` gains
  `access-control.config-files=<opa>,<file>` (values `trino.accessControl`, default on): the OPA
  plugin keeps row filters, column masks and the foreign-`personal_*` deny, and a generated
  `rules.json` adds the two things OPA cannot express — **impersonation** (the dbt service user may
  act as an OS principal and as nothing else; nobody else may become another identity) and **schema
  ownership** (a domain's Iceberg schema is writable only by that domain's principals, a
  `personal_<uid>` lane only by its owner). Trino requires every access control to allow, so the
  file can only narrow the policy. No secret goes in it — identifiers and regexes only.
- **One shape, two renderers, one test that keeps them equal.** `core/infra/trino-rules.ts` is a
  pure generator (golden `fixtures/trino-rules.golden.json`, plus a first-match-wins evaluator the
  tests assert through); the chart renders a **bootstrap** ConfigMap (`trino-access-rules`) that
  bounds impersonation by the shape of an OS id and leaves ownership untouched, so a fresh install
  still works before the OS has spoken; `core/infra/trino-rules-server.ts` reconciles the same key
  from real domain membership at boot (`TRINO_ACCESS_RULES=true`) and Trino re-reads it within
  `security.refresh-period` — no roll. A directory mount, not a `subPath`, because only a
  whole-ConfigMap volume is refreshed by the kubelet.
- **Honest limit, documented not implied:** the chart does not set
  `http-server.authentication.type`, so Trino does not authenticate clients and the impersonation
  rules have no authenticated `original_user` to match. The schema-ownership rules bite immediately;
  making impersonation load-bearing needs authentication plus a credential —
  `docs/components/trino.md` says exactly what that takes.
- **External sources are Dagster assets** (closes the open half of checklist D7).
  `tabs/data/lib/dbt/source-assets.ts` writes `os/sources.yml`, one entry per **federated** sync
  source, and the `sovereign` code location builds an `@observable_source_asset` per entry keyed
  `[<domain>, <source>, <table>]` — the key dagster-dbt gives the dbt source — so the silver model
  that reads it depends on that node and the graph has no dangling upstream. The probe is one
  statement as the dataset's **owner** (`max("<cursor>")` + `count(*)` with a timestamp cursor, else
  `count(*)`), and freshness is two schedule intervals derived from the sync's own cron; an
  unfamiliar cron shape makes **no claim** rather than a wrong one. An entry whose identifiers are
  not plain identifiers is **dropped**, never quoted-and-hoped.
- **Lineage comes from the dbt manifest.** `get_lineage` (MCP) and the Data tab's lineage view read
  Dagster's `assetNodes` — which dagster-dbt derives from `manifest.json`'s `parent_map` — folded
  into the existing `LineageGraph` shape (`tabs/data/lib/dbt/lineage.ts`, pure;
  `tabs/data/lib/lineage-server.ts`, one GraphQL call). The fallback to the OS registry is explicit
  and **labelled** (`source: 'dbt' | 'registry'`, additive). Column-level lineage is not derived —
  dbt Core's manifest does not carry it — and is recorded as a follow-up rather than implied.
- **A parity harness the flag flip can be gated on.** `tabs/data/lib/dbt/parity.ts` compares, per
  fixture (including the concept's worked example `gold_order_customer`), the SQL the OS runs today
  with the SQL dbt will run: same projection and aliases in order, same FROM/JOIN sequence and ON
  predicates, same WHERE conjuncts (as a set), same GROUP BY. A model with no recorded CTAS is
  reported **skipped with its reason**, never as a pass; an unreadable shape is a mismatch, never a
  pass. It is explicit about its reach: a model body IS the recorded CTAS after rewriting, so this
  proves the translation is faithful and invertible, not that two materialisations agree row for
  row.

### Fixed — B3 review findings (engine rebuild)

- **The reconciler never ran on a default install** (H-1). `TRINO_ACCESS_RULES` was rendered inside
  the `osUI.dataProjectGit` block, which defaults `false`, while `trino.accessControl.enabled`
  defaults `true` — so the stock install shipped the permissive bootstrap `rules.json` permanently
  and os-ui never reconciled it. The env var now renders under exactly the gate the ConfigMap
  renders under (`trino.enabled AND trino.accessControl.enabled AND trino.opa.enabled`), which
  also stops os-ui logging "ConfigMap does not exist" every boot when the feature is off (L-5).
  `scripts/check-trino-rules-chart.mjs` renders four value sets and fails the gate if the two gates
  ever disagree again.
- **Reconcile was boot-only** (H-2, H-3). It now has three triggers: boot; the kernel
  `directory-changed` event (new `core/kernel/events.ts`) that the user and domain stores emit from
  their single write-through, debounced 2 s and serialised so a bulk membership import is ONE
  reconcile; and a jittered periodic repair pass (`trino.accessControl.reconcileIntervalMinutes`,
  default 10) — because `helm upgrade` rewrites Helm's bootstrap value over the OS's enumerated
  file and fires no OS event. A write path never imports the reconciler and `core/` never imports a
  tab: the stores emit, `instrumentation.ts` subscribes. Two comments that claimed "and on a
  directory change" before the path existed are now true.
- **A failed reconcile was a silent warn** (H-4). Each pass retries 3× with exponential backoff
  (capped 30 s), records a typed outcome (`ok`/`code`/`detail`/`at`), and publishes the last one on
  **Platform → Components & Health** as a `Trino access rules` row — RED when the last attempt
  failed, and RED when the last SUCCESS is older than twice the repair interval, because a stale
  file means the permissive bootstrap is what Trino is enforcing.
- **The Dagster run pod connected as a user the rules deny** (H-5). `TRINO_USER: dbt-sales` in the
  code location's env against `trino.accessControl.serviceUser: dbt-runner` — invisible today
  (nothing authenticates) and a hard denial the moment authentication is switched on. The literal
  is now `dbt-runner` and the equality is asserted from `values.yaml` by the new chart check.
- **A namespace-wide Secrets grant** (H-6). The os-ui Role granted `configmaps, secrets:
  get,list,create,patch,update` under `externalConnectorsEnabled OR dataProjectGit.enabled`. The
  Secrets half is back on `externalConnectorsEnabled` alone; the rules reconciler gets its own rule
  — `resources: ["configmaps"], resourceNames: ["trino-access-rules"], verbs: ["get","patch"]`.
  Asserted from the rendered Role.
- **A domain named like a personal lane could re-open it** (M-8). `rules.json` now emits the
  personal-lane rules BEFORE the domain rules and closes each lane explicitly
  (`{schema: ^personal_x$, owner: false}`), so a domain whose sanitized schema collides with a lane
  name can never answer for that lane under first-match-wins. The rules evaluator also anchors every
  pattern (`^(?:…)$`) to match Trino's full-match semantics (L-1).
- **Lineage was truncated, not labelled** (M-1). `graphLineage` requires ALL of a dataset's models
  to be in the asset graph, else it falls back to the registry graph — a half-parsed project used to
  yield a graph missing a layer while still labelled `source: 'dbt'`. And the `source` label
  (`dbt` / `registry`) is now carried through `core/lineage/unified.ts`, so MCP `get_lineage` says
  which graph it returned (M-2).
- **Observable source assets were never observed** (M-3, M-4). They were in no job and no schedule,
  so every freshness check measured a data version that never arrived. The code location now builds
  one observation job + schedule per domain per distinct cron, at the source's own cron, named from
  a digest of the cron so it is stable; `enabled: false` keeps the asset (lineage needs the node)
  and drops it from the schedule. The probe is bounded by `request_timeout` **and** a
  `query_max_run_time` session property (`OS_OBSERVE_TIMEOUT_SECONDS`, default 60 s) — only the
  latter makes Trino itself abandon a query (M-5).
- **The parity harness checked the plan against itself** (M-6). `substitutionsFor` derived its
  `ref()` map from the same plan the rewriter used, so a wrong lane mapping was consistently wrong
  on both sides and passed. `ref()` now resolves to the FQN the OS actually wrote (the target of
  that model's own recorded CTAS), and a model reached through `source()` instead of `ref()` — the
  exact symptom of a lane mapping that disagrees with the CTAS — is reported as a mismatch. A
  deliberately wrong mapping now fails; the correct one still passes.
- **`profiles.yml` had no password field.** It now emits
  `password: "{{ env_var('TRINO_PASSWORD', '') }}"` inside a
  `{% if env_var('TRINO_AUTH_METHOD', 'none') != 'none' %}` guard — absent under `method: none`
  (which `TrinoNoneCredentials` requires), present the moment an operator switches. `env_var()`
  only; never a literal. `docs/components/trino.md` gains **"Enable real impersonation"**, a
  numbered deploy procedure (authenticator, TLS or `allow-insecure-over-http`, the two credentials,
  where `TRINO_PASSWORD` is mounted, the user alignment above), and states plainly that
  `readPrincipalFor` maps a governed read to the caller's **first domain**, not to the person —
  pre-existing, recorded as a follow-up.
- Smaller: the `principal` in `os/sources.yml` and `os/schedules.yml` is validated against the OS
  principal shape and a malformed one DROPS the entry rather than becoming a different identity
  (L-2); `_wire_project`'s dead `pinned_env` parameter removed (L-3); `repo-sync.sh` neutralises the
  shipped placeholder token BEFORE it logs `auth: bearer` (L-4); `os-ui/scripts/gate.sh` now runs
  the parity test, both trino-rules tests, the kernel-events test, the components-health test and
  the new chart check (M-7).

### Fixed — Data engine rebuild, Phase B3 (loose ends from the B2 review)

- **A collided domain's schedule can be addressed again.** `core/infra/dagster.ts` `sanitizeAll` is
  a transcription of `os_projects.sanitize_all`, and both assert the same golden
  (`images/extensions/dagster/tests/sanitize-collisions.golden.json`), so
  `scheduleNameFor(domain, datasetId, allDomains)` computes the digest form the code location really
  used instead of a plain form that does not exist. `sync-status-server.ts` passes the domains that
  have a repo; without a list the plain form is still returned, which is right whenever nothing
  collides.
- **Cold start no longer grows with the number of domains.** Every run tag a domain's jobs carry
  pins **only that domain's** commit (`os_projects.pinned_one`), so a run pod clones and
  `dbt parse`s exactly what its own job needs.
- **The repo-sync status server is bound and authenticated.** It binds `POD_IP` (downward API;
  `127.0.0.1` when unset — fail-closed) instead of `0.0.0.0`, and requires a bearer when
  `REPO_SYNC_STATUS_TOKEN`/`AGENT_RUNTIME_TOKEN` is set, refusing the shipped dev placeholder as a
  credential.


### Added — Agent engine rebuild, Phase A4: runs execute in a worker

- **A run is a row, not a request.** Two tables in the `agent_runs` database (same one as the
  LangGraph checkpointer; idempotent DDL at boot next to `PostgresSaver.setup()`):
  `run_jobs` — one row per run (`run_id` primary key, `system_id`, `domain`, `requested_by`,
  `principal_snapshot`, `input`, `kind start|resume`, `status queued|running|parked|done|failed`,
  `locked_by`, `locked_at`, `attempts`) — and `run_events` — append-only, `(run_id, seq)` primary
  key, carrying exactly the SSE vocabulary the Run panel consumes. Access is behind a port
  (`tabs/agents/lib/engine/jobs.ts`) with a Postgres implementation
  (`engine/jobs-postgres.ts`) and an in-memory one that is the contract the tests pin.
- **`POST …/run` enqueues and tails.** It validates as before, mints the run id, files the job and
  streams `run_events` from `seq = 0`; `GET …/run/stream?runId=&afterSeq=` tails the same table
  from the client's cursor, replacing the in-process re-attach topic of A2 on the read path. Owner
  checks unchanged (404 on a foreign run). The tail is a short poll of the `(run_id, seq)` primary
  key — correct across pods and after any reconnect.
- **`os-ui-worker` Deployment** (`charts/.../base/os-ui/os-ui-worker.yaml`, off by default behind
  `osUI.worker.enabled`): the SAME image with a different command
  (`node --experimental-strip-types worker/start.mjs` from `/app/src`), the SAME environment (the
  os-ui env list is now one named template, `soa.osUI.env`, used by both workloads), plus
  `AGENTS_WORKER=worker`. It claims one run at a time with `FOR UPDATE SKIP LOCKED`, heartbeats
  `locked_at`, and on SIGTERM finishes the current superstep, checkpoints it and returns the run to
  the queue (`terminationGracePeriodSeconds` defaults to 420 s, one superstep — not a whole run).
  A lease nobody renews (`AGENTS_WORKER_LEASE_MS`, default 10 min) is re-queued **once** as a
  resume and then failed, so no run sits `running` forever.
- **`AGENTS_WORKER=inline|worker`, default `inline`:** the pod that files a job also executes it,
  immediately, writing the same events — a kind install, a laptop and the whole test suite behave
  exactly as before and need no worker process.
- **One start door.** The run route, `build/scheduled.ts`, the MCP `run_agent_system` and
  `resume_agent_run`, and the Governance `onDecided` hook all file jobs through
  `tabs/agents/lib/build/run-jobs-server.ts`. A decision no longer drives the graph inside the
  decider's request: it files a `resume` job, and `ApprovalResume.status` gains `queued`.
- **The runner's identity is re-read live before every execution** (`engine/runner-identity.ts`):
  the job's `principal_snapshot` is evidence, never authority. A runner who is gone or disabled,
  downgraded below the role the run was filed under, or no longer in the run's domain gets a typed
  refusal (`runner_unavailable` / `runner_role_changed` / `runner_domain_lost`) and the job fails
  visibly. A role *upgrade* still runs — the yaml is re-governed against the owner's live role on
  every run.
- The image now carries two entrypoints: `node server.js` (the Next standalone server) and the
  worker. The os-ui source tree is baked at `/app/src` beside the standalone `node_modules`,
  because `output: 'standalone'` emits no entry for a process that serves no HTTP; the worker
  therefore runs the TypeScript source with the tsconfig path aliases registered
  (`worker/resolve-hook.mjs`) under Node type stripping — **the image's Node must be ≥ 22.6**.

### Fixed — A4 review

- **Security: a run id is no longer an authorisation.** `POST …/run { resume: true, runId }`
  checked only that the caller could run the SYSTEM, then re-queued the run (overwriting
  `requested_by` and the principal snapshot) and streamed its whole history before the engine's own
  owner gate refused it — so a guessed run id replayed somebody else's run. One shared gate
  (`engine/run-visibility.ts` `assertRunVisible`, 404 semantics, no 403) now runs BEFORE any side
  effect in the run route, the re-attach stream and MCP `resume_agent_run`; and the store refuses a
  resume whose `requested_by` differs from the row's — in Postgres as a predicate on the UPDATE, so
  a refused resume writes nothing.
- **Security: the `os-ui-worker` pod no longer holds admin credentials.** The chart's env list is
  split into `soa.osUI.runEnv` (what a run needs) and `soa.osUI.adminEnv` (session + MCP token
  signing keys, the Graph mail secret, the LiteLLM UI login and the LiteLLM **master** key);
  `soa.osUI.env` is both, so the os-ui Deployment is unchanged, and the worker includes only the
  run path. `scripts/check-worker-env.mjs` keeps it that way in the gate.
- **A lost lease now aborts the run.** A worker whose heartbeat reported that the row was no longer
  its own kept executing, and could settle a run another pod had re-claimed. The heartbeat is now a
  watch that aborts the run in flight; the pod then neither settles nor re-queues it, and every
  settle is lease-guarded in SQL (`AND locked_by=… AND status='running'`). A heartbeat that THROWS
  is treated as a database blip, not a lost lease.
- **`AGENTS_WORKER=inline` reaps and heartbeats.** `ensureRunJobsReady()` runs one `reapStale`
  sweep at boot and an inline run heartbeats its own lease, so an os-ui pod killed mid-run is
  picked up by the next pod instead of leaving a row `running` forever where no worker exists.
- **An approval decided while the run was still parking is honoured.** The one-await window in
  which the row is still `running` returned a 409 and stamped the approval `failed`; the resume
  enqueue now retries briefly (5 × 200 ms) and only for a `running` row — a `queued` or missing row
  still fails at once.
- **A run killed before its first checkpoint restarts instead of failing.** The lease reaper
  preserves the row's kind, so a reaped `start` is re-started (a resume of a thread with no
  checkpoint is a 404); a SIGTERM requeue still continues from its checkpoint.
- **The Run panel follows a long run instead of blaming the user.** The `queued { runId, afterSeq }`
  frame both doors emit at their 240-second tail budget had no handler, so the panel said "please
  run again" about a run that was still executing. The SSE reader and the re-attach decision moved
  to `tabs/agents/lib/build/run-stream-client.ts` (pure, unit-tested) and the panel now re-attaches
  from the server's cursor, up to 40 hops.
- **A tail no longer hangs on a settled run** that produced no terminal event — unless it is
  `parked`, which is settled but not finished (its stream is what shows the decision resuming it).
- **A pod serves at most 64 run tails**, then answers `503` + `Retry-After: 5`: each tail polls
  `run_events` every 400 ms against a `pg` pool of 6 shared with the checkpointer, and sign-in must
  not lose to a wall of open Run panels.
- **The worker's liveness probe means something.** It was `node -e 'process.exit(0)'` — a test of
  whether a NEW process could start. The worker now touches `AGENTS_WORKER_ALIVE_FILE`
  (`/tmp/worker-alive`, an `emptyDir`) every 15 s from an unref'd interval and the probe fails when
  that file is older than 60 s or missing, which is what catches a wedged event loop.
- **The worker's module aliases are read from `tsconfig.json`** instead of a hand-kept copy that
  could drift from the compiler's — a drift that fails in the cluster, not in CI.
- **`run_events` is documented as exempt from `LANGFUSE_REDACTION`**: the switch governs the trace,
  while the panel's own event log is written in full and lives beside the checkpoints under the same
  (absent) retention. `scripts/deploy.sh` also smoke-tests, in the built image, that the worker's
  TypeScript source still loads under Node's type stripping; `check-structure.mjs` now requires the
  explanatory header on `os-ui/worker/**` too.

### Changed — A3 review follow-ups

- `core/runtime/runtime.test.ts` MODEL-KEY now matches `litellmMasterKey|LITELLM_MASTER_KEY|
  PROXY_MASTER_KEY` and asserts the EXACT expected file set (a file *dropping out* is as
  interesting as a new one); `core/infra/tool-sso-litellm.ts` left the set — it never read the key.
- `LANGFUSE_REDACTION=structure|strict` (`osUI.langfuseRedaction`): `strict` records tool-argument
  **key names and sizes only** and drops the 160-character result preview. `structure` stays the
  default. Documented in `docs/components/langfuse.md`, including that LiteLLM's nested generation
  still ships the full prompt unless `turn_off_message_logging` is set at the gateway.
- `tabs/agents/lib/engine/observe.ts`: the header no longer claims results are recorded as
  character counts only (they carry a preview under `structure`), and a tool result whose error
  code is `not_found` is now `error`, not `denied` — a missing object is not a governance decision.
- Knowledge and Files retrieval bill the EMBEDDING to the acting principal
  (`tabs/knowledge/lib/retrieve.ts`, `tabs/files/lib/retrieve.ts`); `core/runtime/complete.ts`
  tags the caller's **active** domain, falling back to the first.
- `core/infra/langfuse.ts` registers `process.once('SIGTERM', …shutdownAsync())` so a stopping pod
  hands over its buffered spans.
- `core/runtime/runtime.ts` drops the duplicate `trace_id` beside `existing_trace_id`.
- `tabs/agents/lib/build/server.ts` no longer offers a `/traces` LIST link for a legacy run with no
  run id (checklist A20: the link opens *that* trace or nothing).
- `scripts/check-litellm-allowlist.mjs` also reads `default_fallbacks`,
  `context_window_fallbacks` and `content_policy_fallbacks` — any of them can route to an alias the
  scoped key never allowed.
- `app/api/knowledge/workflows/[id]/publish/route.ts` reports `indexing: { ok, code, error }`
  instead of swallowing a `GatewayRejectedError`: a publish whose embedding was rejected leaves the
  unit unretrievable, and the caller has to be able to see that.

### Added — Agent engine rebuild, Phase A3: one Langfuse trace per run; LiteLLM attribution and keys

- **One trace per run, id = run id.** `tabs/agents/lib/engine/observe.ts` over the official
  `langfuse` SDK (`core/infra/langfuse.ts`): nodes are spans, model calls generations with usage,
  tool calls spans carrying the governance decision (`ok|held|denied|error|dedup|not_advertised`),
  governance `trace()` events spans of the run trace; a resume continues the same trace. LiteLLM's
  own Langfuse callback is nested into the run trace (`existing_trace_id` / `parent_observation_id`).
  Message content is redacted to roles + character counts; the tool-call structure is kept.
- **Deep link.** `LastRun.traceUrl` / the run report / MCP `run_agent_system`, `get_agent_run`,
  `resume_agent_run` carry `<console>/trace/<runId>` — one trace, never the list.
- **Leak closed.** `…/run/diagnostics` reads Langfuse **by trace id** (`?runId=`), else by the
  caller's user id and a time window; `observationsQuery` refuses an unfiltered read (typed, tested).
- **Judge as score.** `…/evaluate` writes the LLM-judge verdict as a Langfuse score `judge` on the
  run trace (and now attributes the judge call to the caller's domain).
- **Attribution.** `TAG_RUN = 'run:'`; every model call carries `user`, `domain:`, `agent:`, `tab:`,
  `run:` — the engine (`agentic-graph-server.ts`, both callers), the assistant
  (`core/runtime/complete.ts` reads the user's domain), the OS assistant (`core/runtime/agent-loop.ts`),
  classify and both embedders. The gateway mirror buckets `run:` spend (`spend.byRun`).
- **No master key on any inference path** (repo-wide `MODEL-KEY` test): classify, knowledge and files
  embeddings go through `callerCredential`; seven admin surfaces moved onto `litellm-admin.ts` /
  `litellm-write.ts` (`/api/gateway`, platform-admin `mcp-apis`, `providers`, `models/assistant`,
  `models/[id]` + `tabs/admin/lib/model-remove.ts` with injected IO, Monitoring `cost.ts`).
- **Per-agent key by reference.** A live Build persists `LastBuild.litellmKeyRef` (secret
  reference, never the value); runs resolve it through `callerCredential`, else the shared agent key.
- **Embeds: the fallback is explicit.** Timeout / transport / 5xx / dim mismatch → labelled
  `offline-hash` / `mock`; any 4xx → typed `GatewayRejectedError` is thrown, nothing indexed.
- **Chart (`litellm:` block).** `failure_callback: ["langfuse"]`; Valkey response cache
  (`cache_params.host: valkey`, `mode: default_off` — only classify and the embedders opt in);
  `scripts/check-litellm-allowlist.mjs` asserts `litellmAgentKey.models` ⊇ every config default,
  `agentRuntime.*Model` and router fallback alias on both profiles (wired into `gate.sh`); the
  STACKIT overlay gains the `litellmAgentKey.models` its fallbacks needed.
- **A2 review absorbed.** Approval queue hydrated on the engine/MCP path before any read (M-A);
  per-thread in-flight lock in `executeTeamRun` (`engine/run-lock.ts`, typed 409) (M-B); the
  requester can never approve their own item (`canApprove`) (L-G); `ApprovalResume.status`
  gains `parked` (L-F); a decision with no resume handler stamps `resume_hook_unregistered` (L-C);
  file headers on the run/stream routes (L-A).
- **Tests:** `engine/observe.test.ts` (one trace-create, tree shape, redaction, resume),
  `engine/attribution.test.ts` (real engine run through `liteLlmCaller`), `core/infra/langfuse.test.ts`,
  `engine/run-lock.test.ts`, MODEL-KEY repo-wide, embed 4xx/timeout, hydrate-after-restart,
  self-approval, `byRun`.

### Added — Agent engine rebuild, Phase A2: approvals as interrupts

- **A held write pauses the run; the decision resumes it.** `tools_<id>` now computes the hold
  decision for the whole batch first (`tabs/agents/lib/build/hold.ts`, the pure rule lifted out of
  the executor), enqueues each held call **once** (`enqueueOnce`, idempotent on
  `<threadId>:<callId>`) and parks the run on LangGraph `interrupt()` — nothing in the batch
  executes before the decision. Approving executes the call **exactly once as the runner** (never
  the approver) through the unchanged `grantedToolExecutor`; denying returns a typed
  `{"error":{"code":"rejected","approvalId"}}` to the model, which continues.
- **Approvals carry the thread** (`core/policy/approvals.ts`): `runId`, `threadId`, `interruptKey`,
  `systemId`, `node`, `tool`, `args`, the runner's principal snapshot and the `resume` outcome.
  `decide()` fires registered `onDecided` handlers; `decisionSettled(id)` awaits them. The Agents
  tab registers the resume at boot (`engine/resume-boot.ts`) — the kernel never imports a tab.
  The resume (`engine/resume.ts`) re-reads the runner's role **live** and refuses, typed, when the
  runner is disabled, lost the role or left the domain. `applyEffect` performs no approver-side
  effect for a run approval.
- **Run route**: additive SSE events `approval-required { approvalId, tool, node }` and (on the
  re-attach stream) `resumed { approvalId, decision }`; the `done` body gains `parked` and
  `heldApprovals`. New `GET …/run/stream?runId=` re-attaches to a parked run's events
  (owner-checked). The Run panel shows the parked state, re-attaches automatically, and renders
  compile `warnings` + the checkpointer kind.
- **Governance inbox** card for an agent-run approval shows system · agent · tool · runner with
  "Open run ↗" and the resume outcome; both decide doors (inbox route, MCP `decide_approval`)
  await and return `resume`.
- **MCP**: `get_agent_run { runId }` (state, path, held approvals, who can decide) and
  `resume_agent_run { runId }` (restart recovery); `run_agent_system` returns `parked` /
  `heldApprovals`; `decide_approval` resumes the thread.
- **Tests (P3)**: `tabs/agents/lib/engine/approvals.test.ts` (a–e, H1, M4, M5),
  `resume.test.ts` (f), `run-events.test.ts`, `core/policy/approvals-hook.test.ts`.

### Fixed — A1 review (absorbed in A2)

- **H1/L5 (security)**: run ids are `crypto.randomUUID()` from `core/kernel/run-id.ts` (the store
  re-exports); the first superstep stamps `state.owner = { systemId, userId, domain }` and every
  resume (`POST …/run { resume }`, `resume_agent_run`, the decision hook) verifies system **and**
  user — a foreign thread is a 404, never confirming it exists.
- **M4**: resuming a finished thread is a typed `RunAlreadyFinishedError` (409), not a silent
  no-op that rewrote `LastRun`.
- **M5**: `tools_<id>` executes **one call per superstep** (checkpointed between executions), so a
  crash mid-batch re-executes at most the call in flight — tested.
- **M2**: every agent visit costs one budget step; an unguarded handoff cycle is a compile warning.
- **M1**: the Run panel renders `warnings` and the checkpointer kind. **M3**: `RunCheckpoint` /
  `LastRun` record the checkpointer; Resume is offered only for `postgres`.
- **L1**: `when` expressions are capped at 512 chars (typed syntax error). **L2**:
  `node-started.total` never reads below `index`. **L3/L4**: single-replica assumption and
  checkpoint retention documented.

### Added — Data products in git, Phase B2: Dagster is the scheduler, the OS reads Dagster (flag `DATA_PROJECT_GIT`, default off **at the time of B2** — B4 flipped it on)

- **The `sovereign` Dagster code location** (`images/extensions/dagster/repo.py` + the pure
  `os_projects.py`): one location for every domain. Per validated checkout
  `/repos-checkout/<domain>/current/` it builds `@dbt_assets` keyed `[<domain>, <node>]`
  (`DagsterDbtTranslator` prefix, group = domain), a `<domain>__all` job the OS launches with an
  explicit asset subset, one job + UTC `ScheduleDefinition` per `os/schedules.yml` entry
  (`cron_schedule`, `execution_timezone="UTC"`, selection `<model>+`, `default_status` from
  `enabled`, tags `os/dataset` · `os/principal` · `os/domain` · `os/schedule` · `os/commit` and
  `dagster-k8s/config` setting `OS_PRINCIPAL`), and a weekly (Sun 03:00 UTC) Iceberg maintenance job
  per schema running the generated `os_maintenance` macro (`optimize` + `expire_snapshots`) as the
  schema's owning principal. `hello_sovereign` stays as the smoke asset. A run-failure sensor
  (`os_quarantine`) pauses a schedule after `OS_QUARANTINE_THRESHOLD` (10 — the OS's own threshold)
  consecutive failures, replacing `isQuarantined`; a second sensor (`os_principals`) pauses the
  schedules of a principal the OS reports inactive. A domain that fails to load is logged and
  skipped — one broken repository can never take the location down. A K8s run pod, whose
  `/repos-checkout` starts empty, clones and `dbt parse`s the commits named in `OS_PINNED_COMMITS`.
- **Repo index** `GET /api/data/projects` → `{domains:[{name, head, principals:[{id, active}]}]}`
  (`tabs/data/lib/dbt/read.ts` `projectIndex`, `core/infra/git-store.ts` `listRepos`). The git
  protocol cannot enumerate repositories (deviation B1-8): `repo-sync` and the inactive-principal
  sensor poll this with the cluster-internal runtime bearer; a signed-in user sees only their domains.
- **Dagster client** `os-ui/core/infra/dagster.ts` — the ONE typed GraphQL client, `Fetched<T>` result
  style like `litellm-admin.ts`, hard timeout, injectable `fetch`, nothing thrown and nothing logged:
  `launchRun`, `run`, `runsForDataset`, `recentOsRuns`, `assetChecks`, `allAssetChecks`,
  `latestMaterialization`, `assetGraph`, `reloadLocation`, `nextTick`. Config `DAGSTER_LOCATION`
  (`sovereign`), `DAGSTER_REPOSITORY` (`__repository__`), `DAGSTER_LAUNCH_WAIT_MS`.
- **Launch after commit** (`tabs/data/lib/dbt/launch.ts`, `asset-keys.ts`): Build, `transform_silver`,
  `build_gold_join` and `sync_dataset_now` commit, wait (bounded) for the location to expose the
  dataset's assets, then `launchRun` for exactly that subset with the runner's principal as
  `OS_PRINCIPAL` and `OS_PINNED_COMMITS` pinning the commit. `{commit, dagsterRunId}` — or an honest
  `launchError` — is recorded on the version (`setVersionRun`). A sync **retry** re-uses the failed
  run's `os/batch_id`, which `repo.py` passes as `--vars os_batch_id` so `delete+insert` re-covers
  exactly that slice.
- **The OS stops being its own ledger** (checklist D9). `tabs/data/lib/sync-status-server.ts`
  (`syncStatusFor`, `latestSyncSignals`) reads `runsForDataset` + `nextTick`;
  `tabs/data/lib/dq-status-server.ts` (`latestDqRun`, `dqTrend`, `latestDqRuns`) reads `assetChecks`
  — one dbt test is one asset check, with `dagster_dbt/failed_row_count` as the violation count;
  Monitoring's pipeline lens reads Dagster runs by their `os/*` tags. The Data tab's sync panel and
  `get_sync_status` now call one shared function, so route and MCP cannot drift. `quarantined` means
  the schedule is STOPPED in Dagster while the OS config says enabled. With the flag on no
  `os-sync-runs` or `os-dq-results` row is written for a Dagster-executed run, `set_dataset_sync`
  provisions no CronJob (and removes a pre-B2 one), and `/api/data/sync-due` + `/api/data/dq/run-all`
  stand down so nothing fires twice. **The flag-off path is unchanged** (deletion is B3/B4).
- **Image and chart:** `sovereign-os/dagster:0.3.0` (Postgres drivers and `git` confirmed present;
  `os_projects.py` added). The Dagster user-code deployment is renamed `example-user-code` →
  **`sovereign`**, because the deployment name *is* the code location name;
  `DAGSTER_RELOAD_LOCATION=sovereign`, `REPO_SYNC_INDEX_URL`/`OS_INDEX_URL` → os-ui,
  `OS_QUARANTINE_THRESHOLD=10`, and the runtime bearer injected from the `agent-runtime-token` Secret.
  `repo-sync.sh` now discovers domains from the index, emits `target/manifest.json` via `dbt parse`
  and calls `reloadRepositoryLocation` for real.

### Fixed — B2 review findings (engine rebuild)

- **Run pods can reach the git daemon.** Launched Dagster run pods carried no
  `component: user-deployments` label, the only one the `os-repos` NetworkPolicy admits to port
  9418 — so a scheduled run could not clone its pinned commit. The run launcher now stamps it on
  every run pod (`dagster.runLauncher.config.k8sRunLauncher.runK8sConfig.podTemplateSpecMetadata`),
  and a test asserts the values file and the NetworkPolicy template still name the same label.
- **`accepted_values` can no longer carry SQL or Jinja.** dbt renders each value as `'{{ value }}'`
  with no escaping, into a test executed as the dataset's owner. `addCheck` now refuses a value
  that is empty, over 200 characters, or carries a quote, backslash, backtick, control character or
  Jinja delimiter, and the generator records such a check as an intention — as a whole, never as a
  test with the offending values quietly dropped.
- **`dbt parse` no longer inherits the pod's environment, and authored text is no longer a
  template.** The parse allowlist lives in one place (`os_projects.PARSE_ENV_*` / `dbt_parse`),
  which both the run-pod bootstrap and `repo-sync.sh` use, so `AGENT_RUNTIME_TOKEN` and the
  Postgres password are provably out of reach of a `{{ env_var(...) }}` in a repository. Authored
  dataset names, descriptions and column names now pass through `stripJinja` before they are
  emitted — dbt renders model SQL as Jinja too, so even a `--` header comment was template input.
- **A run Job can complete.** The Dagster subchart copies the `repo-sync` sidecar into every run
  pod, and a Job only finishes once every container exits. repo-sync now reads `POD_NAME` and exits
  0 in a `dagster-run-*` pod; the inert (flag-off) branch idles only where it can prove it is the
  code-server pod.
- **One bad domain no longer takes the whole code location down.** `sanitize` mapped `-` and `.` to
  `_`, so `sales-eu` and `sales.eu` collapsed onto one Dagster name and `Definitions(...)` raised
  for every domain. Names are now collision-free by a deterministic digest, and the workspace is
  built with per-domain gating (one call on the happy path, per-domain probing only on failure).
- **`GET /api/data/projects` is fail-closed.** It refuses the shared runtime bearer when
  `AGENT_RUNTIME_TOKEN` is unset or still the shipped dev default under `NODE_ENV=production`,
  instead of handing the un-narrowed cross-domain repository index to anyone holding a value from
  this repository. A signed-in user is still served, narrowed to their domains.
- **"Last sync" is no longer under-reported.** The Monitoring lists asked for the newest 200 runs of
  the whole instance and grouped them by tag, so a dataset outside that window read as "never
  synced"; the read is now one tag-filtered query per dataset, and a Dagster outage is reported as
  `unknown` rather than "never".
- **A quality verdict says who produced it.** `DqRunRecord.source` now reaches the monitoring
  overview and dataset-detail payloads and is rendered as a small "dbt test" / "OS probe" badge in
  the Data and Monitoring tabs; a record from before the distinction claims nothing.
- **Flag-off parity restored** for the ledger "last sync" value (`startedAt`, as before B2).
- **Quarantine counts terminal runs only** (an in-flight run used to truncate the window and leave
  a dead schedule firing), a repository's `timezone` is honoured when `zoneinfo` knows it and falls
  back to UTC with a log when it does not, and the `agent-runtime-token` Secret now renders from its
  own template whenever Dagster, the data-project git flag or the agent runtime is enabled — so
  disabling the agent runtime no longer stops the Dagster user-code pod from starting.

### Fixed — B1 review findings (engine rebuild)

- **SQL injection into generated dbt tests.** A quality rule's column is interpolated **unquoted**
  into the `schema.yml` test SQL that `dbt test` executes as the impersonated principal.
  `store.addCheck` now refuses any column that is not `/^[A-Za-z_][A-Za-z0-9_]*$/`, and the
  generator routes a non-matching column — plus an empty `accepted_values` and a bound-less `range` —
  to `meta.os_intentions` instead of `data_tests`. Both ends are tested.
- **Free-text model bodies are no longer Jinja.** `add_dataset_version`'s authored `body` used to
  become a dbt model, so `{{ … }}` in it was rendered at `dbt parse`. The store now records
  *provenance* (`compiled: true`, set only by the transform / gold-join routes and
  `transform_silver` / `build_gold_join`); only compiled bodies become models, and a layer built out
  of band is rendered as a dbt **source** (`meta.os_built: out-of-band`) that dbt reads, tests and
  never rewrites.
- **Commit attribution under concurrent writes.** The commit hook now captures
  `datasetsForProject(domain)` and the object labels **synchronously** in the writer's turn and
  serialises commits per domain with a promise chain, so two rapid writes produce two commits each
  carrying its own author, action and state.
- `core/infra/git-store.ts` accepts a `ref` only as `main`, `HEAD` or a hex sha; `mirror.ts` rejects
  a URL with embedded credentials (the token must be a Secret reference); `repo-sync.sh` serves
  `status.json` and nothing else; commits carry an `OS-Actor: <id>` trailer; the batch-idempotency
  comment in the generated sync model now says what is true (a plain re-run duplicates the lookback
  rows; only a retry passing the same `os_batch_id` is idempotent).
- **Admin Console** reported Dagster `v1.9.1`; the image pins **1.13.11**.
- **Files connector** fired `launchPipelineExecution` for a job no code location defines and reported
  `live` from the HTTP status; it is now a logged no-op with a TODO for the B3/B4 external-source
  asset. The in-process sync was and remains the real executor.


### Added — Data products in git, Phase B1: generated dbt project per domain + the one commit path (flag `DATA_PROJECT_GIT`, default off **at the time of B1** — B4 flipped it on)

- **Git store** (`os-ui/core/infra/git-store.ts`, isomorphic-git 1.44.13, MIT): one bare repository
  per domain under `OS_REPOS_DIR` (`/repos`, PVC `os-repos`). `commitTree` writes the whole desired
  tree and commits **only when the tree hash changed**; `log`, `readBlob`, `listTree`, `archive`
  (dependency-free ustar writer, `core/infra/tar.ts`), `push` to a mirror (token from a Secret
  reference, never logged, scrubbed from errors). Author = acting user, committer `Sovereign OS`,
  message `data(<domain>): <action> <object> — via ui:<route>|mcp:<tool>` with trailers
  `OS-Action`, `OS-Object`, `OS-Surface`, `OS-Request-Id` (+ `OS-Author-Email: synthesized` when the
  user has no e-mail). Per-repo in-process mutex.
- **dbt project generator** (`os-ui/tabs/data/lib/dbt/`): `dbt_project.yml`, `profiles.yml`
  (`env_var()` only, Trino target, `impersonation_user: env_var('OS_PRINCIPAL')`), the
  `generate_schema_name` macro, generic tests `range` / `not_blank` (predicates from `dq.ts`),
  `models/sources.yml` (Bronze + federated sources, `freshness` on `_loaded_at`), Silver/Gold models
  whose bodies are the recorded `compileSilver`/`compileGoldJoin` SELECTs with FQNs → `ref()` /
  `source()`, personal-lane models under `models/personal/<uid>/`, sync landings as incremental
  models (`delete+insert` on `_batch_id` + lookback; `merge` on keys; `table` for full-refresh),
  `schema.yml` tests from quality rules, `os/schedules.yml`, `os/external.yml` (Kafka / API-batch).
  Byte-stable; golden tests for three shapes; a pure test asserts a composition's body equals
  today's `compileGoldJoin` SELECT after FQN substitution.
- **Every data writer commits** (behind the flag): `store.ts` emits a `ProjectChange` from its one
  `persist()` and from every writer that bypasses it (`tabs/data/lib/project-events.ts`);
  `tabs/data/lib/dbt/commit.ts` subscribes at boot (`instrumentation.ts`). `commit.test.ts`
  enumerates the store's exports and asserts each of the 31 mutators reaches the commit path with the
  flag on and none does with it off. Request surface via `core/infra/request-surface.ts`: `withRoute`
  sets `ui:<route>`, the data MCP tools set `mcp:<tool>`.
- **Read access:** `GET /api/data/projects/<domain>` (`{head, tree, log}`), `…/blob?ref&path`,
  `…/export?ref` (tar) — domain members only; admin
  `PUT /api/platform-admin/data-projects/<domain>/mirror` (URL + token Secret reference; push after
  each changed commit reports, never blocks).
- **Chart** (rendered only with `osUI.dataProjectGit.enabled`): PVC `os-repos` mounted at `/repos`
  in os-ui, env `DATA_PROJECT_GIT=true` / `OS_REPOS_DIR=/repos`, `git-daemon` sidecar
  (`alpine/git`, read-only, port 9418), Service `os-repos`, NetworkPolicy admitting only the Dagster
  user-code pod to 9418 (port 3000 stays open as before). Dagster user-code Deployment gains the
  `repo-sync` sidecar (`images/extensions/dagster/repo-sync.sh`; inert until `REPO_SYNC_ENABLED`),
  the image gains `git`. `TRINO_SCHEMA` drift (`analytics` → `sales`) fixed.
- **Config:** `DATA_PROJECT_GIT`, `OS_REPOS_DIR`, `DATA_PROJECT_MIRRORS_INDEX`.
- **Docs:** `docs/components/dbt.md` and `dagster.md` rewritten honestly (demo project today;
  generated project per domain with the flag; parsed by the sidecar, run in B2/B3);
  `os-ui/tabs/data/README.md`; `os-ui/ARCHITECTURE.md` "A data product is a dbt project in a git repo
  the OS owns"; licence rows for isomorphic-git (`THIRD-PARTY-LICENSES.md`, `licenses/components.tsv`,
  `licenses/notices/os-ui-git-store-npm-NOTICE.txt`).

### Added — Agent engine rebuild, Phase A1: real graph, in-request, checkpointed

- **`buildGraph`** (`os-ui/tabs/agents/lib/engine/build-graph.ts`): the unchanged system.yaml IR
  becomes a real `@langchain/langgraph` `StateGraph`. Typed state via `Annotation.Root` —
  `messages` in the OpenAI wire shape (append), every `state.channels` entry with its declared
  reducer, plus `task`/`current`/`handoffs`/`nodeRuns`/`routes`/`budget`/`held`/`final`. Four nodes
  per agent (`plan_`, `act_`, `tools_`, `route_`); act → tools is a conditional edge. The supervisor
  **decides** through a mandatory `route` tool (text fallback `NEXT: <member>`) and
  `addConditionalEdges` to members ∪ END. Handoffs return `Command({ goto })` when their `when`
  guard is true. END on supervisor END / all guards false / team step budget (graceful);
  `recursionLimit` derived from the budget. Disabled agents pruned; unmapped legacy tools are a
  compile error.
- **Node-level tool narrowing is now enforced at execution** (A0 finding 1): `tools_<id>` lets
  only the tools the node is advertised reach `grantedToolExecutor`; anything else is a typed
  `not_found` that never executes.
- **`when` guard language** (`engine/when.ts`): `true|false`, string literals, `state.<channel>`,
  bare identifiers (= channel), `==`/`!=`, `&&`/`||`, parentheses; hand-written parser, no `eval`.
  A guard over a channel nothing sets is a compile **warning** on the run report.
- **Checkpointing + resume**: `engine/checkpointer.ts` — `PostgresSaver` on
  `AGENT_RUNS_DATABASE_URL` (new `agent_runs` database in the chart's `postgres.extraDatabases`,
  wired into the os-ui Deployment like LiteLLM's; `setup()` runs idempotently at boot) or
  `MemorySaver` when unset, reported as `checkpointer: 'memory'`. **Thread id = run id**
  (`newRunId`, minted in the run route). `POST …/run { resume: true, runId }` continues an
  interrupted thread; the Run panel replaces "re-run to continue" with **Resume**. `LastRun`
  gains `runId`, `engine`, `checkpointer`.
- `runOsTeam` takes the engine branch for the route, scheduled runs and the MCP
  `run_agent_system` (which now returns `runId`). SSE events are unchanged (`node-started`,
  `tool-step`, `node-completed`, `done`, `error`), emitted from graph nodes through the stream
  writer.
- **Parity**: every A0 `todo` flipped — P1 green under `langgraph` for all 13 fixtures (supervisor
  fixtures driven by the scripted model's declared-order `route` rule, `SCRIPT_ID`
  `first-tool-then-final@2`), HANDOFF-GUARD green (`when: state.findings_ready` no longer visits
  `publisher`), **P2** (abort after node 1, resume on the same thread, identical path / tools /
  final text). Fixtures record `outcome: ok|held|error` instead of `isError`.
- Docs: `os-ui/ARCHITECTURE.md` → "How a system.yaml becomes a StateGraph".

### Added — Agent engine rebuild, Phase A0: dependencies, parity harness, engine flag

- **Dependencies** (all MIT, exact-pinned, `serverExternalPackages`): `@langchain/langgraph`
  1.7.4, `@langchain/langgraph-checkpoint-postgres` 1.1.3, `@langchain/core` 1.4.0, `pg` 8.23.1,
  `langfuse` 3.39.2. Recorded in `THIRD-PARTY-LICENSES.md`, `licenses/components.tsv` and
  `licenses/notices/os-ui-agent-engine-npm-NOTICE.txt`. `langfuse-langchain` was **not** added
  (peer-incompatible with `@langchain/core@1`). Nothing uses the new packages yet.
- **Record/replay model caller** `core/runtime/llm-replay.ts`: `recordingCaller` captures each
  model exchange, `replayCaller` serves them in order and fails loudly on a model/tool-set
  mismatch or an exhausted transcript — so two engines see identical model outputs.
- **Golden fixtures** `tabs/agents/lib/engine/fixtures/*.json` (13): the four `templates.ts`
  starters, the five `agent-templates.ts` roles, the Software Delivery Team and three canonical
  shapes (single agent + read tool; supervisor with two members; guarded handoff with a held
  write), each with its yaml, a deterministic scripted-model transcript and the current walker's
  path / `(tool, args)` sequence / final text. `fixtures.test.ts` proves they are reproducible;
  **parity test P1** (`parity.test.ts`) replays them through the walker and carries one `todo`
  per fixture for the LangGraph engine (Phase A1), plus the HANDOFF-GUARD `todo` (the walker
  visits a guarded target even when `when` is false).
- **Engine flag** `AGENTS_ENGINE=walker|langgraph` (default `walker`) → `config.agentsEngine`;
  per-system opt-out `runtime: walker` in `system.yaml`; `selectEngine` in
  `tabs/agents/lib/engine/select.ts`, read by the run route, scheduled runs and the MCP tool
  `run_agent_system`. Run reports now carry `engine`. `langgraph` is accepted but still runs
  the walker until A1.

### Fixed

- **An agent with an explicit empty `tools: []` is now advertised NO tools.** `grantedToolSpecs`
  treated an empty per-agent list like an absent one ("inherit every system grant"), so the
  Software Delivery Team's `orchestrator` and `communication` agents — declared tool-less — were
  handed `create_software`, `commit`, … The golden fixtures exposed it; `undefined` still inherits.
- **Seeded demo systems grant MCP-registered tools.** `seed/campaign` and `seed/ecommerce` used the
  legacy `knowledge_search` / `metrics_query` / `predict` vocabulary, which the A1 compile rule
  rejects; they now grant `search_knowledge`, `list_metrics` + `query_metric`, `query_data`
  (there is no governed `predict` tool). A test keeps them that way.

### Changed — Admin becomes Platform: one route, six tabs, ten surfaces rehomed

- **The tab label `Admin` is now `Platform`**, and `/platform` is **one route
  with a tab strip** on top, the pattern Governance already used. **The tile
  grid is gone.** It had been a grouped grid of links into `/platform/<id>`
  sub-pages; six of those sub-routes are now **redirect stubs** to
  `/platform?section=<id>`, so existing links and bookmarks keep working.
  The folder (`tabs/admin/`), the feature key (`admin`) and the route
  (`/platform`) are unchanged — only the label and the navigation.
- **`ADMIN_SECTIONS` went from sixteen entries to six**, in three groups
  (Tenant · Models · Infrastructure): Overview & Health, Domains, Tenant
  Settings, Users & Access, Models & Providers, Backups & Restore. Overview
  **absorbed Components & System** (both reported what runs and whether it is
  healthy); the merged tab is builder-**readable** with admin-only **actions**,
  deliberately not merged at the stricter role. There is no LLM Gateway tab.
- **Where the ten moved surfaces went** — none were deleted, all are owned
  elsewhere now:

  | Surface | New home |
  |---|---|
  | Cost & Billing | **Monitoring** → "Cost & Spend" (`/monitoring#spend`); lib is now `tabs/monitoring/lib/spend.ts`, API stays `/api/platform-admin/billing` |
  | Roles & Permissions | **Governance** → "Roles & permissions" tab (`tabs/governance/lib/roles.ts`; the matrix itself stays kernel state in `core/policy/role-config`) |
  | Security & Egress | **Governance** → "Security & egress" tab (`tabs/governance/lib/egress.ts`) |
  | MCPs & APIs | **Connections** → "Tenant connectors" block (page stays at `/platform/mcp-apis`) |
  | Drive OAuth apps | **Connections** → "Tenant connectors" block (page stays at `/platform/oauth-apps`) |
  | Plugins | **Connections** → "Tenant connectors" block (page stays at `/platform/plugins`) |
  | My Settings | **Sidebar account menu** (`/settings`, unchanged) |
  | My MCP access | **Sidebar account menu** (`/mcp`, unchanged) |
  | About / Licenses | **Sidebar account menu** (`/about`, unchanged) |
  | Components & System | **Merged into Platform → Overview & Health** (`/platform/components` redirects to `?section=overview`) |

- **Connections is NOT admin-only.** An earlier draft of this work intended to
  make the whole tab admin-only; the user settled it the other way on
  2026-10-30 — **creators still see their own connections**, and per-user OAuth
  (Drive, Gmail, Calendar) keeps its self-service home, which Files and
  Knowledge sync depend on. Only the new **"Tenant connectors"** block inside
  the tab is admin-gated, with its own heading so a creator is never shown
  registries they cannot use. The tab's `minRole` did not change.
- **Platform's role gate moved from the route to the tab.** Collapsing six
  sub-routes onto one route destroyed the old pathname check in
  `platform/layout.tsx` (which let any non-admin sit at exactly `/platform`).
  The gate now lives in `tabs/admin/lib/sections.ts` — `visibleSections()`,
  `resolveSection()` and `sectionMinRole()` — and is **fail-closed**: an
  unresolved role (still loading, or anonymous) gets no tabs at all, a deep
  link to a real tab the role may not see renders **nothing** rather than
  falling back to the overview, and an unknown section id is treated as
  admin-only. Each section component re-checks its own floor, and every
  `/api/platform-admin/*` route is still `adminCtx()`-gated server-side:
  hiding remains defence in depth, never the security boundary.
- **The MCP registry lists only what an admin vouched for.** The three
  `kind: 'api'` rows pointed at the OS's own endpoints (`/api/gateway` among
  them) and were never trust decisions; they buried the few third-party servers
  that are.
- Every moved surface kept its original `minRole`. Monitoring and Governance
  are builder-visible, so the surfaces that landed there carry their own admin
  gate — moving a surface must not widen access.

### Security — the LiteLLM master key leaves the run path

- **Runs now use a scoped virtual key, not the proxy master key.** The chart
  already provisioned and registered that key with a model allowlist and a USD
  cap; os-ui simply never read it, so every run bypassed both. os-ui now reads
  it as `LITELLM_AGENT_KEY`. The master key is reserved for administering the
  gateway.
- **Fails closed.** With no scoped key configured the run path refuses to run
  rather than falling back to the master key, which would silently remove the
  allowlist and the cap at the moment of misconfiguration.
- The `MODEL-KEY` gate test is no longer a `todo`: it inspects a real run's
  outgoing `Authorization` header and fails if it carries the master key.

### Added — attribution and one-way reconcile

- Every model call now carries `user: os-<id>` plus `domain:`, `agent:` and
  `tab:` tags, so per-domain and per-agent spend is answerable in LiteLLM. This
  fills in the spend dimensions that previously read as untagged.
- `GET/POST /api/platform-admin/gateway/reconcile` — preview what the OS would
  change in LiteLLM, then apply it. Creates a team per domain and a key per
  agent. **Budgets are never pushed** and **drift is never deleted**: a cap set
  in LiteLLM is the real cap, and a hand-made key is left alone.
- Budget rejections are a typed `BudgetExceededError` with an actionable
  message, instead of a raw LiteLLM 400 reaching the UI.

### Added — the LiteLLM gateway, read back into the OS

- **Admin surfaces now read LiteLLM instead of restating it.** One admin-gated
  endpoint (`/api/platform-admin/gateway`) returns a single mirror of the
  gateway: models and their health, teams with budget and spend, keys and who
  owns them, guardrails, spend per dimension, and anything in LiteLLM with no OS
  counterpart. The Admin overview, Domains, Billing and Components pages all
  render it from that one read.
- **It degrades with a date, never with a zero.** When the gateway cannot be
  read the panel says so and shows the last good read with its original
  timestamp. An unreachable gateway is never drawn as a gateway holding nothing.
- **Drift is listed, never adopted.** A team or key created directly in LiteLLM
  is reported as `unmanaged`; the OS changes nothing about it.
- **Unattributed spend stays unattributed.** Per-domain, per-agent and per-tab
  spend come from LiteLLM request tags. Nothing tags requests yet, so those read
  as untagged rather than as `0`. Request tagging is a prerequisite for any
  per-domain budget enforcement.
- New `core/infra/litellm-admin.ts` is the single LiteLLM read client: Bearer
  master key server-side only, hard timeout, a result type instead of
  exceptions, and tolerant response-envelope handling.

### Changed

- The per-agent model picker now reads through the shared LiteLLM client. It
  already listed models live, so behaviour is unchanged; the duplicated fetch,
  timeout and Bearer logic is gone.

### Removed

- The read-only `/llm-gateway` page, now that the admin panels replace it, along
  with `/api/gateway/usage` and `tabs/monitoring/lib/gateway-usage.ts`, whose
  only caller it was. `/api/gateway` remains — the Components page uses it.

### Removed — dead artifacts (#6)

- Deleted the deprecated `images/admin-console/` image and its README/build-script references.
- Deleted 7 redirect-stub routes: `/users`, `/gateway`, `/orchestration`, `/consoles`, `/workbench`, `/terminal`, `/admin-query`. Old bookmarks now return 404 (use `/platform`, `/components`, `/console`).

### Changed — base/extensions split (#2)

- Introduced one boundary between "the base OS" and "extensions": `images/{base,extensions}/` and
  `charts/sovereign-agentic-os/templates/{base,extensions}/`. Helm resolves templates by name, so
  `helm template` output is unchanged (verified byte-identical before/after, apart from the new
  `mcp-test-agent` resource).
- Placement corrections: `web-fetch` / `egress-proxy` chart templates are in `base` (required for the
  base agent path); `query-tool` is in `extensions` (it only works via Trino).
- Added `experimental/README.md` documenting the base/extensions quarantine policy and the re-entry
  checklist for promoting an extension back to base.
- CI: fixed `images/` paths in pytest steps, a stale chart path in the openmetadata test and a broken
  `setup-python` SHA pin; Node 20 → 22 to match the Dockerfile. Added missing SPDX headers to 84
  `deploy/sync` scripts.
- Added `mcp-test-agent`, a demo agent that exercises the governed `/api/mcp` endpoint end-to-end
  (list tools as a minted-token user → model decides → call the tool → trace in Langfuse), plus
  `scripts/get-mcp-token.sh` and `scripts/test-mcp-agent.sh`.

### os-ui 0.6.168 — Data tab restored: a Cube view may never share its cube's name

**Incident (2026-09-23):** creating or promoting ANY dataset failed. Cube's `/meta` returned 500
("Found conflicting cube and view name") for three models, and because Cube refuses to compile the
ENTIRE schema when one model is invalid, all 25 datasets went down with them.

- `cubeViewName()` (`lib/data/metrics.ts`): `physicalViewBase()` returns the FROZEN slug when a
  dataset has one, and `cubeName()` is built from that same slug — so cube and view got byte-identical
  names. Now disambiguated ONLY on collision (title-cased, matching the existing
  `Northpeak_Goods_Receipts` convention; `_view` fallback), so no other dataset's live view churns.
- Datasets without a frozen slug derive the view from the case-preserved display name and were never
  affected — which is why only slug-frozen datasets broke.
- Tests: `lib/data/cube-view-collision.test.ts`. Carries all of 0.6.167.

### os-ui 0.6.167 — Directory fails closed: no more silent password revert when OpenSearch is late (chart 0.2.12)

**Incident (2026-09-10):** a routine node roll restarted every pod at once; os-ui came up shortly before
OpenSearch answered and took the "mirror unreachable → offline seed" branch in `lib/platform-admin/users.ts`.
It re-seeded the operator `OS_USERS` entries into a cache that was never re-hydrated, so accounts created
after the seed were missing and later credential changes were not reflected — sign-in failed until a restart.

- `getCache()` now retries hydration (3× with backoff) and, if the mirror is still unreachable, **fails
  CLOSED** in production: `DirectoryUnavailableError` (status 503) — it never seeds from `OS_USERS` over a
  deployment it cannot see. `/api/auth/login` surfaces this as an honest `503 + retry-after`, not a 401.
- Offline in-memory seeding is now opt-in (`OS_ALLOW_OFFLINE_USER_SEED=true`, non-production default) and
  is never frozen: the mirror is re-probed (`OS_OFFLINE_REHYDRATE_MS`, 30 s) and adopted the moment it answers.
- Chart: `wait-for-opensearch` initContainer on os-ui (uses the os-ui image; renders unless
  `osUI.waitForOpenSearch=false`, so it survives `--reuse-values`), `OS_ALLOW_OFFLINE_USER_SEED` env
  (`osUI.allowOfflineUserSeed`, default false).
- Deploy: `scripts/deploy-06167.sh` runs the pre-upgrade pg backup and removes the plaintext `OS_USERS`
  roster from the pod env (`osUI.usersSeed=""`) — the `os-users` mirror is the source of truth.
- Tests: `lib/platform-admin/users-offline-failclosed.test.ts`. Carries all of 0.6.166.

### os-ui 0.6.166 — Editable records: in-place edit/delete for OS-built apps (3 new interactive patterns)

OS-built apps can now **edit and delete** their own records in place — not just append. The three
previously-deferred interactive patterns are now real, end-to-end:

- **`editable-grid`** — an inline-editable table (add row, edit cells → Save, Delete).
- **`kanban-workflow`** — cards grouped into status columns; move a card to write its new status.
- **`action-detail`** — a record + governed action buttons that each set a field to a value.

**The store stays append-only + auditable** — this is a supersede/tombstone model, not destructive
mutation:

- SDK gains `os.records.update(id, record)` (appends a record that supersedes a logical row,
  carrying `_key`) and `os.records.remove(id)` (appends a reversible `_deleted` tombstone). BOTH go
  through the *same governed `add` door* — no new route, no new OPA gate, no new store verb, same
  auto-approved envelope. Delete is reversible; the full edit history is retained (free audit + undo).
- New pure reducer `reduceByKey` (`records-reduce.ts`) collapses the append log to current rows:
  latest append per `_key` wins, tombstones hidden, creation-order stable, reserved keys stripped;
  each row's `id` is its logical key. The existing single-key reducers (decisions, done-flags) are
  special cases of the same "reduce the log" philosophy, now generalized to keyed upsert.
- Config parsers + the three renderers (all using the honest `isRealSave` save-labelling + surfacing
  governed `Forbidden` verbatim), wired into the runtime switch, authorable-by-selection in the
  Compose UI (bespoke editors), and offered to the generator/assistant catalogue.

No change to the store's durability or scoping. Carries all of 0.6.165.

### os-ui 0.6.165 — Fix: saving a record inside an OS-built app falsely said "Not saved for real (demo-seed)"

An interactive OS-built app (a `form`, `intake-wizard`, `assignment`, `approval-queue`, or
`task-checklist`) writes through the governed `os.records.add` door, whose durable home is the
**OS-side app-records store** — the default static-SPA template has no backend of its own. That store
labels its results `source:'os-records-store'`. But the renderers + the shared `classifyWriteResult`
only treated `source:'live-app'` as a real save, so a record that **did** persist to the durable
store was reported to the user as *"Not saved for real — the app runner is not live (demo-seed)."*

- **`isRealSave(source)`** — one shared predicate (in `interactive-logic.ts`): a real save is
  `'os-records-store'` OR `'live-app'`; only `'demo-seed'` is illustrative. Used by
  `classifyWriteResult` and all five interactive renderers (Form, IntakeWizard, Assignment,
  ApprovalQueue, TaskChecklist), so no site can regress to a `live-app`-only check.
- **SDK type** — `RecordResult.source` now includes `'os-records-store'` (it always answered with it
  at runtime; the type had omitted it), with docs stating both store and pod are real saves.
- No change to what persists — the write was always durable; only the honesty label was wrong.
  Reads were unaffected (`recordsFromList` keys off `items`).

Carries all of 0.6.164.

### os-ui 0.6.164 — Fix: a fully-built, published Software app vanishes after a pod restart

**Root cause (persistence, not the publish path).** A published app was correctly kept in the
in-process cache and correctly *sent* to the OpenSearch mirror — but the mirror write was being
**silently rejected**, so the app never became durable and was gone on the next pod restart. The
app doc carries two big, arbitrary-shape fields — `spec` and `draftSpec` (the declarative cookbook
config, whose nested keys and types vary per app). The `os-apps` index used **default dynamic
mappings**, so every app added its own sub-fields; across apps this hit the 1000-field limit and/or
produced a cross-doc type conflict, and OpenSearch **rejected the PUT**. Publishing writes the
largest spec of an app's life, which is why the loss showed up *specifically* once an app was fully
built and published.

- **Persist the variable fields as opaque JSON strings.** `spec`/`draftSpec` now serialize to
  `specJson`/`draftSpecJson` (one text field each) on write and parse back on hydrate — OpenSearch
  never dynamic-maps their internals, so no field-limit blowout and no type conflict. Legacy docs
  (stored as the raw objects) still hydrate via a fallback; a corrupt string is skipped, not fatal.
- **Heal the existing index.** On the first healthy probe, the mirror idempotently reconciles the
  two live-updatable settings on the *already-created* `os-apps` index — raises
  `index.mapping.total_fields.limit` to 4000 and sets mapping `dynamic:false` — so the fix takes
  effect without a reindex. A freshly-created index gets the same via `createBody`.
- No behaviour change for callers; `setAppSpec`/`publishApp` are unchanged.

Carries all of 0.6.163.

### os-ui 0.6.163 — Connectors marked "under construction" (honest preview) across UI, MCP + docs

The external connectors are not yet end-to-end tested, so the OS now says so plainly everywhere they
surface — no false "ready" signal:

- **Connections gallery (UI):** every connector tile's corner badge changed from a teal **"ready"**
  to an amber **"under construction"**, and a gallery-wide banner up top sets the expectation —
  *"Connectors are under construction. Every connector is a preview that hasn't been end-to-end
  tested yet — configure and explore, but don't rely on them in production until verified."*
- **MCP:** `list_connection_templates` and `create_connection` now open with an explicit
  UNDER CONSTRUCTION (PREVIEW) note instructing the agent to tell the user connectors are untested
  and shouldn't be relied on in production.
- **Docs:** the OS Guide's Connections section, the MCP-facing `connections.guide.md`, and the
  Connections tutorial all carry the under-construction/preview caveat. OS Guide PDF regenerated.

Creating/testing a connector is still allowed (so they *can* be exercised and verified) — this is an
honesty label, not a hard gate.

### os-ui 0.6.162 — Software apps no longer disappear after a mirror hiccup (cache null-poison fix)

**Root cause of "apps disappear after being created":** the app registry's bulk-hydrate did
`const docs = (await mirror.hydrate(500)) ?? []` — collapsing the mirror's two distinct return
values, **`null` (OpenSearch UNREACHABLE)** and **`[]` (reachable-but-empty)**, into the same
empty list, then **cached it as authoritative**. So a *transient* mirror blip at the first
list-after-boot poisoned the app tiles empty for the **entire pod lifetime** — every app vanished
from the list until the next restart (the same "marked mirror dead forever" hole `os-mirror.ts`
warns about, re-introduced at the cache layer). Frequent redeploys made it routine.

**Fix (`lib/software/apps.ts` `getCache`):** a `hydrated` flag now separates "cache is the
mirror's authoritative snapshot" from "cache built during an outage". On `null` (unreachable) the
cache is kept (so this pod's in-process creates are retained) but left **not-hydrated**, so the
**next read re-hydrates from the mirror the moment it recovers** — apps persisted before this boot
or by other pods reappear instead of staying hidden. On a healthy read the persisted docs are
folded in, preserving any in-process-only apps still queued for write-through. `writeThrough` was
already durable (it queues on an outage and replays on heal), so no write-side change was needed.

NOTE: the same `hydrate(...) ?? []` shortcut exists in several other stores (metrics, big-bets,
science, marketplace, tile-order, some admin registries). Those that cache the result have the
same latent "disappear-after-a-blip" risk and warrant a follow-up hardening audit (agents, core
artifacts, security, plugins already handle `null` correctly).

### os-ui 0.6.161 — Workflows "My" isolation, Knowledge-tab simplification, tab rename, + two grounding fixes

- **Business Workflows — "My" is owner-only.** The workflow list bucketed by visibility, and
  `canView` lets any Builder+ see a same-domain colleague's *Personal* draft — so once every cohort
  participant is a Builder, everyone saw everyone's personal processes under **My**. The list's My
  bucket is now **owner-scoped**; a colleague's Personal draft is no longer surfaced there (a Builder
  can still open one by direct link, and agent-retrieval/DLS stewardship is unchanged).
- **Knowledge tab — "New knowledge" creates a note directly.** Removed the General-vs-Workflow type
  chooser: the Knowledge tab is only knowledge now, so **New knowledge** opens a note straight in the
  editor. (Workflows are authored on their own tab.)
- **Tab rename:** **Business Processes → Business Workflows** (nav label, page header, back buttons,
  agent context picker, MCP nav orientation, tutorials).
- **Software Generate — column discipline + more repair turns.** The reasoning model was substituting
  conventional columns (`status`/`priority`/`description`/`attachments`) for a dataset's real ones,
  failing validation. The prompt now forbids assuming conventional columns (map to the closest real
  one, or omit the field), and generation does up to **3 attempts (2 repair turns)** re-seeded with
  the exact valid columns — so it converges on real schemas instead of dead-ending.
- **Agents — granted-context grounding in the run preamble.** An agent granted an action tool auto-gets
  discovery companions (`list_datasets` …) that run as the human owner and can surface *ungranted*
  domain items — which the model then tried to use (OPA-denied). The run preamble now names the
  system's **exact granted resource ids** with an explicit "these are the ONLY resources you may use;
  a discovery tool may surface others — you are not authorized to use them" rule (the data-plane
  counterpart to the grant-scoped tool brief).

### os-ui 0.6.160 — Tutorials refreshed for 0.6.158 + a "Talk to the OS" front door on Home

- **Tutorials:** the Software tutorial (step + walkthrough) now covers the 0.6.158 behaviour — Build
  App lists the exact `{ path, reason, fix }` blockers inline when it can't auto-generate (never a
  dead-end), and Choose Context reuses an existing dataset before proposing a new one. The Agents
  Design step notes the proposed team is grounded in the stated goal + granted context, not a guess.
- **Home "Talk to the OS":** a prominent front-door entry — *"What do you want to build or do
  today?"* — sits at the top of Home. Typing an intent opens the ONE global OS Assistant already
  answering (it dispatches an `os-assistant:open` event the shell-mounted assistant listens for, so
  there is no duplicate assistant/state). Empty submit just opens it. The assistant remains the same
  governed PLAN→ACT surface (acts as you, through the OS's own MCP, fully audited).

### os-ui 0.6.159 — MCP + documentation alignment for the 0.6.158 fixes

Docs-and-guidance only (no behaviour change). Brings the MCP tool descriptions, the MCP-facing
Software guide and the end-user OS Guide into line with what 0.6.158 changed:

- **`generate_app_spec` (MCP):** its failure `{ ok:false, issues[] }` is now documented as the SAME
  machine-actionable `{ path, reason, fix }` the validator emits — "act on the issues and retry,
  never dead-end; bind an EXISTING granted dataset before assuming a new one must be created."
- **Software MCP guide (`software.guide.md`):** the Design + Choose Context step now says explicitly
  "reuse before you create — `list_datasets` first and BIND an existing dataset that fits; only
  create a new one when nothing suitable exists."
- **OS Guide (MD + regenerated PDF):** Build App documents that an auto-generate that can't validate
  lists the exact `{path,reason,fix}` blockers inline (never a note-less dead-end); Choose Context
  documents that the assistant reuses an existing dataset before proposing a new one. Version stamp
  bumped to os-ui 0.6.158.

### os-ui 0.6.158 — Software "Generate my app" legibility + Agents grounded auto-propose

Two live-blocker UX fixes.

**Software Build — the "Generate my app" dead-end is gone.** When the generator could not
produce a valid `AppSpec` after its repair turn, the composer showed
*"…couldn't produce a valid app from your design. Review the notes…"* — but it **never rendered
the notes**: the client dropped the server's typed `issues[]`, so the user faced a message that
promised guidance it didn't show. The composer now surfaces those `issues` inline (e.g.
*"dataset … is not granted to this app — grant it in Context"*, *"column … not in dataset — use
one of: …"*), for both the manual **Generate** button and the auto-generate-on-open path. This
turns a dead-end into the exact, actionable blocker. (The generator/validator logic is unchanged
— it was already fail-soft on store blips; the bug was purely that the UI hid its output.)

**Agents — the Design auto-proposer no longer fires ungrounded.** It previously proposed a team
whenever a goal *or* an output existed, even with **no granted context** — which let the reasoning
model free-associate (a "renewable-energy agent" unrelated to the domain's strategy/big-bets/data).
It now waits for a real deliverable **AND** at least one granted context
(data · knowledge · metrics · connections · files · plan). Since the stage order is
Define → **Grant** → Design, by Design the user should already have granted context, so the
proposal is grounded in it. A goal-only proposal can still be built by hand.

**Agents — the Define assistant is ask-first.** It stays at the top of Define but only
auto-suggests once a description exists; with an empty deliverable it shows its intro/starters
inviting the user to say what they want, rather than proposing before intent is captured.

**Software Design — reuse existing data instead of proposing a new dataset.** The Design
assistant's data-resolution rule told it to *bind an existing dataset if one is visible*, but it
was only fed the app's **already-granted** context — so it never saw the datasets that exist and
are grantable but not yet bound, and always fell through to "propose a NEW dataset". It now also
receives the caller's **grantable (but unbound) artifacts**, with an explicit "PREFER binding over
creating" ordering, so it reuses the governed data that's already there.

**Software — the "git not ready" badge no longer shows on declarative apps.** A declarative/spec
app serves from its spec via the platform runtime and needs no per-app Forgejo repo, so "git not
ready" was misleading noise there. It now shows only for coded apps (whose source really does live
in a repo). "Draft" (deploy state) is unchanged.

### os-ui 0.6.141 — Self-heal the "domain gold table not materialized" drift (probe-before-claim + reconcile sweep + zombie-asset prevention)

The recurring #96 / #151 materialization-gap class, diagnosed live on `ds_ylney9n5q5`
(`northpeak_service_cases`, domain `agentic-leader-q3-2026`): a promoted dataset's registry
reports it **served** (tier=asset, queryable, cube-ready) at `iceberg.<domain>.gold_<slug>`, but
the **physical Iceberg table has drifted out of the warehouse** and the dataset carries **no
`domainTableStale` flag** — so the OS believes it is fine, offers no repair, and Dashboards/Cube
dead-end with "not materialized". This wave **heals** existing zombies and **prevents** new ones.

#### Fixed / Added
- **Probe-before-claim (honesty).** The single-dataset detail read (`GET /api/data/datasets/[id]`)
  now **physically probes** a promoted dataset's domain gold table (the same governed
  `tableQueryable` probe the publish uses, via `domainTableMissing()` in
  `lib/data/reconcile-server.ts`) before the detail view claims it queryable/cube-ready. A drifted
  table is flagged `domainTableStale` at read time — so the honest "not materialized — re-materialize
  to serve" state + the repair affordance appear even when the (previously unreliable) stored flag was
  never set. Fail-soft (un-promoted / unreachable engine never cries wolf) and single-read only (never
  per-row in a list).
- **Governed reconcile sweep.** New `reconcileDomainTables(operator, deps, {domain?})`
  (`lib/data/reconcile.ts`, pure + fully unit-tested) enumerates the promoted domain tables the
  operator governs, probes each physical table, and re-materializes any **missing** or **stale** one by
  re-running the **stored** publish CTAS via the existing `rematerializeDomainTable` (preserves grain +
  measures — never reconstructs). Best-effort per dataset (one failure never aborts the sweep;
  idempotent — a healthy table is skipped). Honest per-dataset report
  `{datasetId, name, fqn, before: missing|stale|ok, after: refreshed|failed|skipped, error?}`.
  Governance: Admin tenant-wide, or Builder+ within their own domain (the domain-schema write floor).
  Exposed as **`POST /api/platform-admin/reconcile-domain-tables`** (admin-gated via `adminCtx`,
  optional `{domain}`) and the **`reconcile_domain_tables`** MCP verb (data-write surface, Builder+).
- **Actionable dead-ends.** The Data-tab dataset detail (`DataBuilder.tsx`) shows a prominent
  **"Re-materialize domain table"** action (Builder+) whenever the domain table is missing/stale for a
  promoted dataset — calling the existing `rematerializeOnly` repair route. The Dashboards
  "not available in the governed model" warning now points the operator to that Data-tab action instead
  of dead-ending.
- **Zombie-asset PREVENTION (root cause).** A dataset **demote** (`unshare`, asset→dataset) now
  **retires the governed domain gold table** (`retireDomainTables` in `lib/data/physical-delete.ts` —
  drops only the domain copies, the owner's personal build is untouched) and **warns on dependents**
  (`dependentsOf`), so a demoted dataset can never be read as a served domain asset (and a later
  re-promote can't resurrect a served-but-empty table). Confirmed the **promote/re-promote path is
  already fail-closed** — `requireDomainTableMaterialized` re-probes the exact domain FQN before any
  tier flip — and added a **round-trip regression test** (promote → served & in the governed set →
  demote → not served, no zombie → re-promote → fail-closed again).

### os-ui 0.6.142–0.6.145 — 2026-08-19→22 — Materialization self-heal, honest probes, and the promote/demote round-trip

- **0.6.142 — reconcile probe false-skip.** The self-heal probe gated table existence on a Cube `/meta` ping and *failed open* ("present") on timeout — during a CTAS-heavy sweep Cube is busy, so a genuinely-missing table was declared OK and skipped. Now gated on `queryToolReachable()` (the Trino path the table actually lives in), checked once per sweep, **fail-closed** (probe throw ⇒ missing ⇒ repair). Cube health ≠ Trino table existence.
- **0.6.143/0.6.144 — build/promote gated on Trino, not Cube.** `buildStage('promote')` (and the silver/gold builds) were Cube-reachability-gated and would fabricate a "refreshed" offline-mock result when Cube was busy. Gated on `queryToolReachable()` so a real deploy never fakes a materialization.
- **0.6.145 — promote/demote round-trip (no slug poisoning).** Pinning a unique promote slug mutated `physicalSlug`, which also names the owner's **personal-lane** table — breaking the owner's own dataset and the demote round-trip. Replaced with `assertPromoteTargetFree` (block-on-collision, 409 with a rename prompt) so a demoted dataset lands back as the creator's My-dataset and works again; the physical slug is never mutated.

### os-ui 0.6.146–0.6.151 — 2026-08-19→22 — Talk-to-Data reasoning tier, context-picker + app-write + durable-agent + dataset-id polish, and promote-as-view (flagged)

- **0.6.146 — Talk-to-Data.** Always runs on the reasoning tier + prompt hardening, so it supports real SQL questions and stops inventing counts (e.g. "25 service centers" over a 5-row table).
- **0.6.147 — folder-name truncation.** The context/folder pickers cut names to half; the row now wraps (`flexWrap`) so the full folder path is legible in every tab.
- **0.6.148 — apps write back.** The Software builder's context assistant now proposes **write** access (not only read) when an epic needs to persist, and proposes a **new record table** when the information has nowhere to live — via `os.records.*`, never a dataset.
- **0.6.149 — durable agent runs.** Agent build/run state is checkpointed so a run survives a tab-switch / pod restart (resumable, no lost progress).
- **0.6.150 — clean rebuild.** Durable-agent + promote-as-view code landed together from a clean HEAD (the view flag ships OFF).
- **0.6.151 — dataset id in title.** The dataset id shows as small grey monospace after the name — trivial copy for support/queries.
- **PROMOTE-AS-VIEW (behind `promoteAsView`, default OFF).** Promotion can publish a governed Trino **VIEW** `iceberg.<domain>.gold_<slug>` over the owner's personal-lane gold instead of a physical CTAS copy; demote = `DROP VIEW`; reconcile/re-materialize become no-ops (a view can't drift) — deleting the entire zombie/collision/re-materialize class. Requires the **query-tool 0.6.2** image (CREATE-OR-REPLACE-VIEW / DROP-VIEW allowlist in `execute_guard.py`); OPA needs no change (the view shares the domain FQN governance is keyed on). Verified live: `table_type=VIEW`, member reads the view, base personal-lane read denied.

### os-ui 0.6.152 — 2026-08-22 — Agent-build reach-END fix + autonomous-agents platform gate

- **Agent-system Build "test invocation did not reach END" (cohort blocker).** The offline graph verifier only counted END via a supervisor node or a handoff-less leaf — but `handoff` edges compile to *conditional* Commands, so a cyclic/handoff team (coordinator↔specialist) had no leaf and failed verification even though the real runtime terminates fine. `runGraph` now treats any ReAct node as able to finish to END; cyclic-handoff regression test added.
- **Autonomous agents OFF by default.** New platform flag `autonomousAgentsEnabled` (default OFF, nil-safe). Unattended triggers (cron schedule + event/API) are refused **fail-closed** at the single run entrypoint (`runScheduledSystem`) with an honest policy message until a platform admin enables it in Admin → Platform Settings; running a system by hand is unaffected.

### os-ui 0.6.153 — 2026-08-22 — Agent context-scoping, Data DQ-cards + auto-advance, Software heal + assistant fallback

- **Agent run only sees granted context (security/UX).** The run system prompt was injecting each granted tab's full `CONTEXT.md` — which enumerates the whole tool catalog + golden paths — so an agent granted only `query_data` was *told* to call `build_gold_join`/`run_quality_checks`/`create_software`/`index_knowledge` (execution refused them, but the discovery layer leaked). Replaced with a **grant-scoped tool brief**; the build spec is injected only when `create_software` is granted. Execution-time governance untouched (defense-in-depth).
- **Data — "Suggest quality rules" produces rule cards.** The validate stage returned prose; it now returns the structured `{checks}` contract (recovered via the tolerant parser even when a reasoning model wraps JSON in preamble) and files them as editable rule cards.
- **Data — auto-advance on upload.** After a Bronze commit, Silver → Gold → docs → DQ rules build automatically (best-effort, Bronze stays raw, each stage independent, all override-able).
- **Software — "Reconnect git" + assistant fallback.** Offline apps (created while Forgejo was briefly unreachable) now show a **Reconnect git** action that re-probes + re-scaffolds; the app assistant falls back to the saved spec when the on-screen draft is mid-edit-invalid.
- **query-tool 0.6.2 pinned in the chart** so `helm upgrade` no longer reverts the promote-as-view allowlist.

### os-ui 0.6.154 — 2026-08-22 — Agents-tab builder redesign (Define · Grant · Design · Build&Run · Evaluate)

- Five-stage flow: **Define** (the outcome), **Grant** ("what your team can use" — rebuilt on a shared `ChooseContextShell` primitive so it matches the Software tab's Choose-Context UX; Software was refactored onto the *same* primitive with zero behavior change), **Design** (a team is **auto-proposed on entry** from the deliverable + grants, grounded only in granted context, confirmed via the one governed commit path), **Build & Run**, **Evaluate**.
- A **per-stage AI assistant** with apply-suggestion cards. Backend gains chat + propose modes; the legacy `{instruction}` scaffold path is unchanged. Saved systems load with no yaml migration.

### os-ui 0.6.155 — 2026-08-22 — Agents builder iteration + View/Edit mode

- **Six stages:** Define · Grant · Design · **Build** · **Run** · Evaluate (Build & Run split apart again).
- The **trigger** (Manual / On schedule / Called from system) moved to **Define** — how the team runs is defined up front.
- The per-stage assistant moved to the **top** of each stage and **auto-suggests on stage entry** (proactive, ref-guarded, dismissible).
- **View vs Edit:** a ready+tested system (built and run at least once) opens in a read-only **View** (trigger/run · live monitor · results + diagnostics, reusing the Run + Evaluate panels); the six-stage builder is **Edit** (✎). Matches the OS-wide Context-tab View/Edit convention.

### os-ui 0.6.156 — 2026-08-22 — Software Design cleanup: remove the vestigial code-app hand-off

- The Software **Design/Epics** view still showed **Push to Jira · Push code to Git · Import Claude design** — code-app-era integration actions that no longer fit the **declarative** apps model (an AppSpec composed + published, no code hand-off). Removed the whole "Ship this design" panel + its now-orphaned local. Backend routes left dormant (no UI surface).

### os-ui 0.6.157 — 2026-08-23 — Overnight hardening wave (Software Build P0 · durable settings · security H0/H1)

Fanned out from the full code + design review (`docs/REVIEW-2026.md`); every item tsc-clean with the full 5493-test suite green.

- **Software Build P0 (cohort blocker).** The declarative Build stage could reach a **dead-end**: an app with stories + granted data + a stale default `draftSpec` fell through all three affordances (auto-generate bailed on any draftSpec; the empty-state only rendered when material was *missing*; the reset was developer-only while Build defaults to Simple) → nothing rendered, no button. New `lib/software/appspec/build-affordance.ts` always resolves the Build stage to ONE honest, actionable outcome and renders a primary **"Build from my design"** button in both Simple and Developer modes. The app assistant's spec fallback is now `client draft → app.draftSpec → app.spec` (it refines work-in-progress declarative apps instead of refusing), and the builder seeds already-satisfied Define/Design stages **green on open** (each still live-gated).
- **Durable platform settings (MAIN-F1).** `settings` / `security` (egress allowlist) / `tenant` / `plugins` were bare in-memory `let`s that silently reverted on every redeploy **while their routes wrote an audit row claiming it persisted**. They now write through the `os-mirror` + hydrate on boot (the same durable pattern every other store uses), so `promoteAsView` / `autonomousAgentsEnabled` / `codedAppsEnabled` / model-roles / branding survive a pod roll — and the audit trail is honest. Admin routes await hydration before any read.
- **Security H0 — SQL injection in the metrics builder.** A metric's `column` / `filter.column` reached executed Trino SQL only `.trim()`'d; `guard_read` blocks only `;`/comments, so an injected expression/subquery slipped through. Now IDENT-validated (`assertColumn`, mirroring `transform.ts` `qcol()`) — fail-closed at both sinks.
- **Security H1 — grant injection at promotion approval.** A promotion persisted the requester's grants verbatim, so a routine approve could leak the asset cross-domain or to named individuals the approver can't authorize. Approval now checks every grant TARGET against the approver's authority (`assertGrantsWithinAuthority`, 403 fail-closed) — in **both** the Data and Files promotion paths.

## [os-ui 0.6.140] — 2026-08-14 — Remove the in-app tool overlay entirely (embedded tools open in their own tab)

### Fixed
- **A black full-screen overlay could cover the whole OS chrome (including the left nav) with no reliable way out.** Root cause: `ToolWindowProvider` restored the embedded-tool overlay (`.toolwin`, `position:fixed; inset:0; z-index:1000; #0c0b0d`) from the `?tool=` URL param on **every mount**, so a stale param (or a hung/focus-grabbing embedded iframe that swallowed the dismiss keys) re-opened the full-screen overlay on each reload and trapped the operator. An overlay that can trap the operator is unacceptable, so the in-app tool overlay is **removed entirely** — embedded tools (Superset, Langfuse, MLflow, …) now open in their **own browser tab** (`window.open('/tools/<key>/…')`), which can never cover or block the OS. `openTool` keeps the same signature (every "Open <tool>" button still works); on load any stale `?tool=` param is stripped. The old `ToolWindow` overlay component is no longer rendered.

## [os-ui 0.6.139] — 2026-08-14 — Software: no stuck full-screen overlay + drop dead code-view for spec apps + tile Open/Edit + prominent View-live

- **ROBUSTNESS — a stuck full-screen BLACK overlay could trap the whole UI (incl. the left nav) with
  no way out.** Symptom (platform owner, live): "the menu on the left is blacked out and I cannot see
  or click anything." Root cause: the embedded-tool overlay `.toolwin` (`position: fixed; inset: 0;
  z-index: 1000; background: #0c0b0d`) is a near-black surface covering the entire app, and
  `ToolWindowProvider` RESTORES it from the `?tool=` URL param on every mount — so a stale param, or an
  embedded `/tools/<key>` iframe that hangs/fails or grabs keyboard focus, leaves the black overlay up
  with Escape swallowed by the focused iframe and NO backdrop-click dismiss (only a small × in the top
  bar). Fixes: `ToolWindow` now closes on a **backdrop click** on the black chrome AND on **Escape via
  a capture-phase listener** (so a focused iframe can't swallow the key). As a GLOBAL SAFETY NET, a new
  pure helper `lib/core/overlay-dismiss.ts` (`isEscapeKey` / `isBackdropClick` / capture-phase
  `onEscape`) is shared by the Software-reachable overlays that were missing a dismiss path:
  `FolderPickerModal` (the folder Move picker) and `GuardedConfirm` now both close on Escape as well as
  backdrop-click. Every full-screen overlay reachable from Software is now dismissible by BOTH Escape
  and a backdrop click — it is no longer possible to be left with a blacked-out, unclickable screen and
  no escape. New unit tests cover the helper (SSR-safe, Escape-only, backdrop-only, no phantom dismiss).

- **Declarative (spec) apps no longer show the dead "Developer" code view.** A `serveMode: 'spec'` app
  has NO code files, so the top-level Simple⇄Developer toggle (which drives the raw code-files
  `DeveloperSurface`) was meaningless — toggling it showed an empty old code view. The top-level
  `BuilderModeToggle` and `DeveloperSurface` are now hidden for spec apps; a spec app always renders the
  staged flow (Define→Design→Context→Build→Test&Publish). "Developer" for a spec app is the Build-stage
  manual composer (unchanged). Coded apps keep the top-level code view.

- **Software tiles now have TWO clear actions: "Open App" and "Edit App."** Open App → the SERVED app at
  `/apps/<slug>` (its own page), enabled only when the app is actually served (a published live spec, or
  a live deploy); a draft-only app shows Open disabled with a "Publish to open" hint. Edit App → the
  builder. Lifecycle actions (Move / Archive / Delete) unchanged.

- **The "View live app" link is now prominent.** In the spec app's Test & Publish stage the tiny quiet
  link became a primary "Open the live app ↗" button (shown once a published spec exists), and the Build
  App header now always surfaces an "Open app ↗" button whenever the app is published — so there's
  always an obvious way to open the running app.

## [os-ui 0.6.138] — 2026-08-14 — Build App: fix autosave-draft data-loss + Simple/Developer (Lovable-style) split + de-dupe Test & Publish

- **CRITICAL data-loss fix — the autosaved draft no longer disappears.** Symptom: build some tabs →
  press Test & Publish → go back to Build and "it all disappears and starts from scratch." Root cause
  was purely client-side: `saveAppDraft` persists the draft server-side (proven, and `getAppForUser`
  returns it — no stripping), but (a) the composer's `state` is initialised ONCE from `app.draftSpec`
  on mount, (b) autosave never refreshed the in-memory `app`, and (c) stage navigation
  Build→Test&Publish UNMOUNTS `AppSpecComposer`. So returning re-mounted the composer and re-hydrated
  from the STALE `app.draftSpec` (undefined for a fresh app) → empty. Fix (`AppSpecComposer.tsx`):
  after each successful autosave, call `onSaved` (→ the page reload) so `app.draftSpec` matches what
  was saved; add a FLUSH-ON-UNMOUNT (keepalive PUT) so edits within the last debounce window are sent
  before the composer unmounts; a remount then hydrates from the fresh server draft. The draft now
  survives Build↔Test&Publish nav, a full page reload, and re-opening from the tiles. Regression test
  in `lib/software/publish-app.test.ts` asserts the draft round-trips through the READ path
  (`saveAppDraft` → `getAppForUser`) the UI fetch uses.
- **Simple ⇄ Developer split for Build App (Lovable-style).** A per-user, localStorage-persisted
  toggle (reusing the OS-wide `BuilderModeToggle`) in `SpecBuildStage`, defaulting to **Simple**:
  Simple shows only the live app **preview** + the **assistant** (build by talking); **Developer**
  shows the full manual composer (tab list, pattern config, advanced theme/functions). Autosave,
  auto-generate-on-first-load and assistant-apply work identically in both.
- **De-duped Test & Publish.** The declarative Build stage showed the "Test & Publish →" advance
  affordance TWICE — `SpecBuildStage`'s own button plus `StageShell`'s standard footer next-button.
  `SoftwareBuilder` now passes `hideNextFor={['build']}` for spec apps, leaving exactly one.

## [os-ui 0.6.137] — 2026-08-13 — Docs: guide + tutorials rewritten for the declarative Software model

- **End-user guide (`docs/Sovereign-Agentic-OS-Guide.md`).** Rewrote the Software narrative for the
  declarative AppSpec model in place — no leftover coded-app text. The main tab tour now describes an
  app as a **governed declarative specification** (a set of cookbook-pattern tabs over granted data,
  rendered same-origin by the OS renderer — no per-app repo/CI/container/pod, live on validate),
  documents the **pattern cookbook** (view + interactive patterns, `theme.css`, the `functions` DSL,
  and the sandboxed null-origin custom block), the **five stages** (Define App · Design Epics ·
  Choose Context · Build App · Test & Publish), **Choose Context's six grant types**
  (Data · Metrics · Files · Knowledge · Agents · Connections, use-existing / create-in-"App «Name»"),
  the **Build App** auto-generate + chat-assistant refine + autosave-draft experience, **Test &
  Publish** draft/live **versioning + restore**, **intelligence-as-an-ingredient** (agents + DSL, no
  raw LLM, no credentials), and **coded apps as an off-by-default, platform-admin-only** advanced
  option. Updated the Status summary, the seeded-demo line, and the Software stage list to match.
- **In-app Software tutorial (`os-ui/lib/tutorials/content/software.ts`).** Rewrote the hook, the
  five step panels, the walkthrough, sandbox note, outro and role framing from the old
  coded/streaming-build/deploy-review flow to the declarative compose-auto-generate-refine-publish
  flow (anchors, illustration ids and the `governedWrite` gate unchanged). Tutorial coverage tests
  green.

## [os-ui 0.6.136] — 2026-08-13 — MCP: declarative-first golden path + generate_app_spec + refreshed spec-tool descriptions

Reconciled the Software MCP surface + golden-path guide with the now-shipped DECLARATIVE model (0.6.130→0.6.135). An app is a validated AppSpec of cookbook-pattern tabs over governed data, served same-origin (no repo/CI/pod); coded apps are OFF by default + platform-admin-gated (0.6.133). The MCP descriptions + guide still described the old coded-first flow — fixed.

- **`create_software` default flipped to `kind:'spec'` (declarative).** The MCP handler now defaults to `'spec'` (was `'code'`); an explicit `kind:'code'` still requests the coded path (createApp fails-closed 403 when coded apps are disabled). Descriptions in `lib/software/platform-mcp.ts` + `lib/mcp/server.ts` rewritten to name spec as the golden path and code as the disabled-by-default advanced option.
- **New `generate_app_spec` MCP tool** — the AI-coder scaffold: composes a complete, validated AppSpec from the app's designed epics/user-stories + granted data (datasets with real columns, metrics, agents) via the OS reasoning model. Returns a validated spec (persists nothing); review with `get_app_spec`, publish live with `set_app_spec`. Wired into both the platform-mcp handler + the `server.ts` registry/schema/`list_capabilities`. Shares one governed server fn (`lib/software/appspec/generate-server.ts`) with the `POST /api/apps/[id]/spec/generate` route (refactored to a thin shell), so they can't drift.
- **`set_app_spec` = a versioned publish.** A governed MCP author now snapshots a version (auto `v{n}` name + a deterministic `describeApp` change summary) for parity with the UI Publish (`publishApp`) — MCP author = publish (live). `set_app_spec`'s result + the spec route now return the `version`.
- **Refreshed `set_app_spec` / `get_app_spec` descriptions** to the current model: both pattern shelves enumerated from the authoritative `appspec/patterns.ts` (VIEW: records-table…landing; INTERACTIVE: form…task-checklist), plus app-wide `theme.css`, governed DSL `functions`, the sandboxed custom block, and the real-columns (`get_dataset`) rule.
- **Rewrote the software golden-path guide** (`lib/tabs/guides/software.guide.md`) declarative-first: create_software (spec) → design_software (epics + grants) → generate_app_spec / set_app_spec → live at `/apps/<slug>` (+ versioned); the coded path is presented as advanced/admin-enabled only. `build_and_ship_software` prompt + the build-spec resource description reframed to match; `list_capabilities` framing confirmed (declarative primary; `commit` gated-when-off).

## [os-ui 0.6.135] — 2026-08-13 — Software apps: autosave draft (always in tiles) + candidate/live versioning + Publish (no Save button)

Declarative (spec) apps now follow a DRAFT/LIVE model. A candidate `draftSpec` is AUTOSAVED
continuously on every composer change; a separate LIVE `spec` serves at `/apps/<slug>`. There is
NO manual Save button anywhere — work autosaves in every stage, so an app ALWAYS persists and
ALWAYS shows in the tiles (even as a draft). **Publish** is the only explicit go-live gate: it
validates the draft with the full serving gate and, on success, promotes it to live and snapshots
a version with an auto name (`v{n}`) + a deterministic, LLM-free change summary (a `describeApp`
diff of the previous-live vs newly-published spec, e.g. "Added Orders tab; changed revenue KPI").

- **Root cause of the disappearing-app bug** ("start a software, don't save → app gone"): the
  0.6.130 composer persisted work only to CLIENT localStorage — the app record's spec was never
  written until an explicit Save, so the tiles/other sessions never saw a work-in-progress app,
  and the composer's Save button was the single point of persistence. The Test & Publish stage was
  ALSO permanently unclickable for spec apps: it was gated on `anyStoryBuilt`, a coded-app commit
  signal a declarative app never sets. Fixed by a SERVER draft + a spec-aware stage gate.
- Added `App.draftSpec?` (additive, nil-safe) — the autosaved candidate alongside the served/
  versioned `spec`. Serving is UNCHANGED (always reads `spec`); an app with only `spec` behaves
  exactly as before. `PUT /api/apps/[id]/spec/draft` autosaves partials without the serve gate and
  no version snapshot; `POST /api/apps/[id]/publish` promotes draft→live + snapshots the version.
- Composer: DROPPED the "Save & publish" button; every change debounce-autosaves the draft to the
  server with a subtle "Saving… / Saved" indicator. Loads `draftSpec` if present, else `spec`.
- Test & Publish gate fix: reachable for a spec app once a draft/spec exists; a dedicated spec
  Publish surface shows the Publish button (inline validation issues), a "View live app" link
  (only when a published spec exists), and version history with confirm-gated Restore.
- Backward-compat: existing declarative apps (including the live seeded demo) keep serving off
  `spec`; opening Build seeds the draft from `spec`; publishing with no draft falls back to `spec`.

## [os-ui 0.6.134] — 2026-08-13 — Build App: auto-generate on load + agentic chat assistant + reset/blank controls

The declarative Build stage now BUILDS the app for you and lets you refine it in plain
language — the "chat window we had before", now agentic and declarative-native.

- **Auto-generate on first load.** When Build opens for a FRESH spec app (no meaningful
  saved spec, no restored draft, still the default single-tab starter) AND there's material
  to build from (≥1 user story AND ≥1 granted dataset), the composer calls the existing
  `/spec/generate` route automatically and loads the result, showing a clear "Building your
  app from your epics & stories…" progress state. Later visits (a real saved spec, or a
  restored browser draft) load that work untouched — it NEVER regenerates over saved work.
  No material ⇒ no auto-fire: a calm empty state points to Design / Choose Context.
- **Chat assistant panel in Build (`<BuildAssistantChat>`).** It (1) EXPLAINS what's being
  built — automatically on first load and again whenever asked ("what does this app do?") —
  from the pure `describeApp` (no round-trip, no invented behaviour); and (2) REFINES the app
  conversationally, APPLYING edits DIRECTLY (agentic, not propose-then-accept): "make the
  Orders tab a board by status", "add a KPI tab for total revenue" edit the spec immediately,
  the live preview updates, and the user Saves when happy. An un-satisfiable instruction
  (ungranted data, unknown pattern) changes nothing and is explained in plain words.
- **New route `POST /api/apps/[id]/spec/assist`** — takes `{instruction, currentSpec}`,
  returns `{ok, spec (full validated AppSpec), reply}` or `{ok:false, reply}`. Built by
  EXTENDING the `generate.ts` infra with a new PURE, unit-tested `assist.ts`
  (`buildAssistPrompt` reuses the closed-grammar generate frame + appends the current spec +
  the edit contract; `parseAssistedSpec` delegates to the shared tolerant parse; repair
  re-exported). Same reasoning model, tolerant JSON recovery, one repair turn, same structural
  + semantic (`validateAppSpec`) gates, and the SAME governance gate as generate/spec
  (owner-or-builder-in-domain). Never persists — the composer owns Save.
- **Composer controls reworked.** Removed the redundant **Description** field (the Define-stage
  purpose already serves as the description; app name stays editable). Renamed
  "Regenerate from Design" → **"Reset based on Design"** and added **"Start from blank"**,
  grouped as small buttons next to **"Discard draft"**. Both Reset and Start-from-blank
  pop a CONFIRM dialog first (they hard-overwrite the working draft); Discard draft is
  unchanged.
- Tests: +10 pure `assist.test.ts` cases (prompt carries granted material + current spec +
  instruction + edit contract; tolerant parse; repair seed). Full suite green.

## [os-ui 0.6.133] — 2026-08-13 — Coded apps OFF by default (platform-admin gated); Declarative is the sole default path

Rationale: the OS has two ways to build an app — the **Declarative (spec) app** (safe,
robust, `serveMode:'spec'`, no-code, the way forward) and the **Coded app**
(`kind:'code'` / image|runtime — the agent writes code + a Forgejo repo + an image
build). The coded path has been broken for weeks and is higher-risk, so we are turning
it OFF by default and standing behind Declarative. It remains available to platform
admins who explicitly opt in.

- **New platform setting `codedAppsEnabled` (default `false`)** in
  `lib/platform-admin/settings.ts` — extends the `Settings` type + default object,
  deep-merged with the SAME nil-safe boolean pattern as `standardFirstEscalation` (only
  a real boolean flips it, so a partial PUT can never accidentally enable it). New
  `codedAppsEnabled()` helper is the single read the gate consults. Unit-tested
  (default-off + nil-safe).
- **Platform-admin-only.** The settings PATCH route gates via `adminCtx()` →
  `requireAdmin()` (tenant/platform admin, NOT domain_admin) — no change needed; a new
  "Software → Allow coded (custom) apps" toggle lives in the admin Settings panel.
- **Launcher drops the chooser when coded is disabled.** The Software create form no
  longer offers a coded/Declarative chooser when off — "New app" creates a Declarative
  (spec) app directly, and the copy no longer mentions a coded/repo path. The launcher
  reads ONLY the `codedAppsEnabled` boolean, surfaced to any authenticated user on the
  existing `/api/apps` GET (never the admin settings object).
- **Fail-closed server-side (UI is not the gate).** `createApp` rejects a coded app
  (`kind:'code'`) with a clear 403 when the flag is off, before any repo/pipeline side
  effect — so neither UI nor API nor MCP can create a coded app when off; Declarative
  creation is always allowed.
- **MCP parity.** `list_capabilities` advertises the coded-only `commit` tool as GATED
  (with an honest reason) when off, and the Platform MCP fails closed on `commit` and on
  `create_software kind:'code'`; Declarative tools (`set_app_spec`/`get_app_spec`) stay
  fully available.
- Scope: only the coded/raw-code app path is affected — the sandboxed HTML/CSS/JS custom
  BLOCK inside a Declarative app (null-origin iframe) is untouched.

## [os-ui 0.6.132] — 2026-08-13 — Declarative Software: review-hardening (UX legibility + correctness + defense-in-depth)

Folds in the remaining review findings for the DECLARATIVE (no-code) Software authoring experience. Design law throughout: SAFE, LOW-VARIANCE surfaces for NON-DEV business users — legibility is a product requirement. No behaviour of the coded path changed.

### Fixed — UX legibility (business users)
- **Create launcher spoke ONLY the coded path (C2/M2).** The headline/sub/note ("the agent writes the code… commits to its own in-cluster Forgejo repo" / "A sovereign Forgejo repo is created in-cluster") described the coded path even though the RECOMMENDED default is Declarative (no-code). Root cause: static copy written before the spec/coded kind split. The collapsed trigger is now neutral ("Build it no-code by mapping your governed data, or have the agent write real code"), and the open form's sub + note are CONDITIONAL on the chosen `kind` (spec → "no repo, no pipeline, served the moment you save"; code → the Forgejo copy). `app/(build)/software/page.tsx`.
- **Choose-Context / Build data-need warning used coded framing on spec apps (M2).** "Building now would fail: the model has no schema to write against" is coded-path language wrong for a no-code app. `unresolvedDataNeedWarning` (`lib/software/data-plan.ts`) now takes an optional `serveMode`; for `'spec'` it says "Tabs that read data need a granted dataset; tabs that only collect input don't." The blocking card's title also branches ("Some tabs will need data." vs "This app needs data before it can build."). `components/software/SoftwareBuilder.tsx`. Unit-tested.
- **Fake "Application" template badge for no-code apps (M1).** `createApp` defaults `template:'sovereign-app'`, so Define rendered a template badge the user never picked ("Chosen at creation — locked afterwards"). When `serveMode==='spec'` Define now shows a "Declarative (no-code)" kind badge instead (no template, no surface line). `components/software/SoftwareBuilder.tsx`.
- **Empty dataset picker read as broken (M3).** In the composer, a tab that needs a dataset with ZERO grants showed a `<select>` with only the "Choose…" placeholder and no options. It's now replaced by an inline "No datasets granted yet — this tab reads data, so grant one first" affordance with a **Choose Context →** jump. Threaded a minimal `onGoContext` callback SoftwareBuilder → SpecBuildStage → AppSpecComposer → DatasetSelect/SourceChoice. The zero-grant banner above the composer gained the same jump button.
- **Under-honest save/preview failures (M4).** (a) A non-OK save now maps a governed 403 / "Forbidden" / write-envelope denial to a plain sentence ("You don't have permission to publish this app — ask a Builder to publish it for you") instead of raw server text (`friendlySaveError`). (b) The live `<AppSpecRenderer>` preview is wrapped in a React ERROR BOUNDARY (`PreviewBoundary`, resets on the next edit) so a throwing/unservable spec shows a calm "Preview couldn't load — {reason}" instead of white-screening the whole composer. `components/software/appspec/AppSpecComposer.tsx`.
- **saveMsg layout could push the Save button (M5).** The success/error text rendered inline next to Save; it's now BLOCK-placed below the header with a max-width. Same file.
- **Metrics "Create new" dead-end (M6).** Metrics `createMode:'derived'` deep-linked to the whole `/data` tab with no next step. It now explains the honest sequence ("a metric is a measure on a dataset — grant/create a dataset above first, then define its metric in the Data tab") with the deep-link demoted to a secondary aid. `components/software/SoftwareContextGrants.tsx`.
- **In-folder create success had no navigation (M7).** After creating a Data/Files/Knowledge artifact in the App folder, the success line named the location but gave no link. The created artifact's name is now a DEEP LINK to its tab filtered to the App folder (`/data?folder=App «Name»`). Same file.
- **Agents/Connections deep-link: stale on return + dead params (M8).** The deep-link opens the builder in a new tab; the just-built artifact wouldn't appear on return. The section now RE-FETCHES its grantable list on window focus (deep-link kinds only) and states "Created it? Return to this tab — the list refreshes so you can grant it." Removed the dead `onChangeAgents`/`agentGrants` props `CreateNew` destructured but never used. Same file.
- **Keyboard accessibility of the composer mini-controls (Mi1).** The tab-row ↑/↓/× were `<span onClick>` NESTED INSIDE the tab `<button>` (invalid nesting, unfocusable, `aria-hidden`). They are now real `<button>`s with `aria-label`, moved OUT to be siblings of the tab button (the `<li>` becomes the hover/active row; reveal keys off `:focus-within`). The ItemCard reorder/remove and the field-builder remove controls became real `aria-label`led buttons too. `components/software/appspec/AppSpecComposer.tsx` + `app/styles/software-tab.css`.

### Fixed — correctness
- **Negative / inverted range filter silently matched nothing.** A `range` table filter with `min>max` (a plausible mis-entry) rejected EVERY row instead of applying the sensible inclusive band. `matchesFilter` (`lib/software/appspec/render-logic.ts`) now normalises the bounds (`min(a,b)`/`max(a,b)`); `min==max` is a valid exact-match band. Unit-tested (inverted + degenerate cases). No divide was present, so no NaN path existed; this is the range-with-bounds hardening the review called for.

### Verified — already correct (no change needed)
- **Chart-explorer metric-member validation (finding #11).** `validate.ts`'s `checkChartExplorer` → `checkMetricSource` already flags an ungranted/nonexistent metric as a typed `{path,reason,fix}` issue, with existing tests proving ungranted flagged / granted passes / missing flagged. Left as-is (adding tests would duplicate).

### Security — defense-in-depth
- **Author-time entitlement check over bound grants (M2).** `validateAppSpec` accepted `user: Principal` but never used it, and grant binding never re-checked the caller is entitled to the bound ids. It now runs the SAME governed reader the UI uses (`getDataset`/`getMetric`/`getSystem`) over every id in `app.grants.data`/`grants.metrics`/`agents`; a 403 (or an unknown agent, 404) surfaces a clear `grants.*` issue "you are not entitled to the granted {kind} {id}". This can ONLY ever DENY — runtime re-enforces viewer RLS on every read — so it never widens access; it turns a silently-bound "ghost" grant into a legible author-time issue instead of a dead runtime 403. Any other store error is FAIL-SOFT (no false deny). `lib/software/appspec/validate.ts`. Unit-tested (outsider denied, owner passes).
- **Same-origin `/apps/[slug]` grant-scope (M1) — DEFERRED, documented.** A declarative app served same-origin at `/apps/<slug>` isn't matched by `appSlugFromRequest` (its referer path is `/apps/<slug>`, not `/api/apps/runtime/<slug>`), so its governed reads skip `checkAppGrant`. The review deemed this acceptable (not a cross-user leak: `checkAppGrant` only NARROWS an already-RLS-scoped read; the viewer's own `canView` still governs). Threading it would touch a shared security primitive every governed read route attributes through, for low value (a spec app only ever reads its granted artifacts), so it is deferred with a clear `TODO(appspec-grant-scope)` rather than forced. `lib/software/app-origin.ts`.

## [os-ui 0.6.131] — 2026-08-13 — Software build assistant + theme-CSS XSS fix

Two independent parts: a "Generate my app" build assistant for the declarative (no-code) Software composer, and a critical stored-XSS fix in the theme-CSS path.

### Added
- **"✨ Generate my app from your epics & stories" — a real build assistant.** The declarative Build stage used to drop the user into an *empty* composer (one default records-table tab); there was no server-side spec generator (`design_software` only *persists* a spec an MCP client authored). Pressing the new primary button now BUILDS the app UP from the epics/user-stories/requirements the user designed. New route `POST /api/apps/[id]/spec/generate` (`os-ui/app/api/apps/[id]/spec/generate/route.ts`): it loads the app's epics + Design specs, gathers the app's GRANTED context — datasets with their REAL columns (`peekDatasetColumns`), metrics and agents — calls the OS **reasoning** model via the same `assistantComplete` path every assistant surface uses (no new LLM client; `roleModel('reasoning')`), recovers the JSON with the tolerant `parseJsonReply` (reasoning models wrap JSON in prose — the known landmine), STRUCTURAL-gates it with `parseAppSpec` and SEMANTIC-gates it with `validateAppSpec` against the real stores, does ONE repair turn seeded with the exact issues on failure, then gives up gracefully. It reuses the exact owner-or-builder-in-domain gate `setAppSpec` uses and does NOT auto-persist — the composer loads the result as an editable draft the user reviews and Saves. The generation logic is a pure, unit-tested lib module (`os-ui/lib/software/appspec/generate.ts`: `buildGeneratePrompt` / `parseGeneratedSpec` / `repairInstruction`). The composer (`AppSpecComposer.tsx`) shows the button as the PRIMARY call to action when the draft is at its fresh default, and as a secondary confirm-first "Regenerate from design" once a real spec exists (it replaces the working draft), with honest progress ("Reading your epics, stories and granted data…"), a calm plain-language error on failure, and a "Generated N tabs from M stories — review and Save" note on success.

### Security
- **Critical: `</style>` breakout in `theme.css` → same-origin stored XSS (fixed, defense in depth).** `scopeThemeCss` (`os-ui/lib/software/appspec/theme.ts`) scoped selectors but did NO neutralization of `<`/`>`, and its output is injected into the TRUSTED OS DOM same-origin via `<style dangerouslySetInnerHTML>` in `AppSpecRenderer.tsx`. The HTML tokenizer ends a `<style>` element at the first `</style>` (case-insensitive, even inside a CSS string/`url()`), so an author's `spec.theme.css` could break out and inject markup running in the OS session origin (full session/data compromise). The schema only length-capped `theme.css` — no content check — and unlike the sandboxed custom block this CSS runs same-origin, so nothing else caught it. Root cause: raw author CSS trusted verbatim at a same-origin injection sink. Fix, both layers: (1) `parseAppSpec` now BLOCKS a `theme.css` containing `<` or `>` (path `theme.css`, "CSS cannot contain '<' or '>'") so a malicious theme never persists; (2) `scopeThemeCss` returns `''` when its input contains `<`/`>`, so even a pre-existing stored value can't break out at render time. The sandboxed custom-block path (null-origin iframe, `CustomBlockRenderer`) is unaffected. Tests in `theme.test.ts` + `schema.test.ts` prove all three verified payloads are blocked at validation AND neutralized at render.

## [os-ui 0.6.130] — 2026-08-13 — Declarative composer: unblock save + survive reload + preview below config

Live fixes from dogfooding the no-code Software composer (Wave 1 of the review-hardening pass).

### Fixed
- **"Description must not be empty" no longer blocks saving a tab.** The no-code composer exposes no description field, yet the AppSpec schema required a non-empty top-level `description` (`reqString` in `lib/software/appspec/schema.ts`) — so *every* save of a description-less app was rejected. Description is optional metadata; the parser now coerces a missing/empty value to `''` instead of erroring. Regression test in `schema.test.ts`.
- **Reloading the browser mid-build no longer discards your tabs.** The composer held the entire app in React state and only ever persisted on an explicit *Save & publish* — so a reload (or the save-blocking bug above) lost everything. It now mirrors the working spec to `localStorage` on each edit and restores it on mount, showing a *"Restored your unsaved changes"* notice with a **Discard draft** control; the draft is cleared once a save lands it server-side (`AppSpecComposer.tsx`).
- **Declarative apps can now reach the Build stage.** Build was hard-gated on Choose Context being resolved (`hasDesign && contextResolved`) — correct for a code-writing app, but wrong for a no-code app that maps data per-tab inside the composer (a form-only app needs no dataset). The gate now reads `hasDesign && (isSpec || contextResolved)`; Choose Context still feeds the composer's dataset picker, it just isn't a build blocker for the no-code path (`components/software/stages.ts`, `SoftwareBuilder.tsx`). Regression test in `stages-model.test.ts`.

### Changed
- **The live preview now sits BELOW the configuration, full width**, instead of in a cramped right-hand column — more room for both the editor and a faithful preview (`AppSpecComposer.tsx`, `app/styles/software-tab.css`).
- **Added an App name + Description field** to the composer so authors can set (and see) both directly; description stays optional.

## [os-ui 0.6.128b] — 2026-08-13 — Fix: metric tiles show the metric title

### Fixed
- **Metric tiles now display the human name** ("Monthly Revenue") instead of the lowercased machine slug ("monthly_revenue"). Root cause: `measureFromForm` in `lib/metrics/model.ts` converted the user's typed name to a Cube slug but never stored the original as `label`; `summariesFor` computes `MetricSummary.name = m.label ?? m.name`, so tiles fell back to the slug. Fix: when the human name differs from its slug, `applyLabel()` sets `m.label = humanName` before returning the measure — the Cube member identity (`m.name`) stays frozen. Tests updated in `model.test.ts`, `rich-model.test.ts`, and `lib/mcp/refine-0164.test.ts`.

## [os-ui 0.6.128] — 2026-08-13 — Declarative AppSpec Phase 4c (rich compose editors for all patterns + Advanced theme/custom-block)

### Added
- **Every implemented pattern is now authorable by SELECTION** in the Build-stage
  `<AppSpecComposer>` — `COMPOSE_DEFERRED` is empty; no pattern falls back to a
  "configure elsewhere" note. New selection-only editors:
  - **chart-explorer** — a granted metric picker; its dimensions/time-dimension are
    ticked from the metric's underlying dataset's REAL schema (the metric id → its
    dataset → the same cached column feed), with granularity + chart type from closed
    enums. No Cube member is ever typed.
  - **card-gallery · timeline · calendar** — title/date/subtitle/description field
    selects from the fetched schema (+ gallery search toggle).
  - **kpi-overview** — an add/remove card list; each card is a metric, a dataset
    aggregate (dataset + count/sum/avg + field), or a declared `functions[]` value,
    via a shared card editor that enforces exactly one source.
  - **landing** — an ordered block list (markdown | a reused KPI-card list | a table
    of ticked columns) with reorder/remove.
  - **assignment** — item dataset + label field, assignee dataset + option-label field,
    and an optional extra-field builder.
  - **intake-wizard** — a form builder: add/remove steps, each with a name/label/type/
    required field list (no dataset; writes to records).
  - **approval-queue · task-checklist** — a source choice (the app's own records vs a
    granted dataset) + title/subtitle/assignee fields (typed record keys in records
    mode, ticked columns in dataset mode) + a reason-required toggle.
- **Governed `functions[]` editor (Advanced).** Add an aggregate (dataset + op + field)
  or an expression (a formula over `fn.<id>`, live-validated with the same parser the
  server uses) → a valid `functions[]` a KPI card can reference. No code, no eval.
- **Advanced settings (builder-gated, collapsed).** App **theme CSS** (size-capped,
  scoped under the app root, reflected in the live preview) and a **sandboxed custom
  HTML/CSS/JS block** — any tab can become a `custom` body (three code fields + an
  optional read-only injected dataset), rendered through the existing null-origin
  `CustomBlockRenderer`. The UI states the safety explicitly ("runs in a sandboxed
  frame with no OS access"); this is the ONLY place free-form code is allowed.

### Changed
- `compose-model.ts` state now carries per-tab `custom` bodies + app-wide `functions[]`;
  `stateFromSpec` PRESERVES a custom-block tab + functions on round-trip (4a dropped
  custom tabs). `compose-issues.ts` maps `functions[…]` + custom-body issue paths.

### Fixed
- **Build stage crash (React #31) on a fresh declarative app.** The dataset-detail API
  returns column DOCS (`{name, description}[]`) for BOTH `columns` and `goldColumns`
  (`goldOutputColumns` → `ColumnDoc[]`), but the composer's schema cache treated
  `goldColumns` as `string[]` and rendered the raw objects as `<option>`/`<span>`
  children → "Objects are not valid as a React child ({name, description})", crashing
  the Build stage on MOUNT for any app whose granted dataset has a built Gold table.
  A new pure `extractColumnNames()` reduces either shape to a `string[]`; unit-tested
  so a column object can never reach JSX again.

### Notes
- **Deferred to 4d:** the runtime "Run agent" invocation + the `action-detail` rendered
  pattern. Additive; no deploy. Verified: `npm test` green (5322), `tsc --noEmit` clean,
  `npm run build` compiles.

## [os-ui 0.6.127] — 2026-08-12 — Declarative AppSpec Phase 4b (Choose Context: six types + agents grant + use-existing/create-new-in-App-folder)

### Added
- **Agents grant — the sixth Choose-Context type.** `App.grants` had five kinds
  (Data · Metrics · Files · Knowledge · Connections); Phase 4b adds **Agents** as a
  new, additive `App.grants.agents: [{id, access}]` list — kept SEPARATE from the
  OS-wide `ContextGrants` primitive (which the Agents builder also uses) so legacy
  apps and that primitive are untouched. Defaults to `[]` in `hydrateAppDoc` (legacy
  apps load unchanged), threads through `patchAppDesign`, and compiles into the app's
  OPA capability profile (`agentToolsFromGrants` → `run_agent_system` +
  `list_agent_systems`), so a granted agent is RECORDED as available to the app. The
  runtime "Run agent" invocation stays Phase 4c. Pure model in
  `lib/software/app-agent-grants.ts` (round-trip unit-tested).
- **Six-type Choose-Context UI — transparent use-existing + create-new.** The Choose
  Context stage is redesigned so each of **Data · Metrics · Files · Knowledge · Agents ·
  Connections** is its own section with two unmistakable modes: *"Already available to
  this app" / "＋ Add existing"* (the entitled-artifacts picker + grant, unchanged) and
  *"＋ Create new"*. Create-new for Data/Files/Knowledge makes a fresh, possibly-EMPTY
  governed artifact in the app's **`App «Name»`** folder under that tab and grants it;
  Metrics point to the Data tab (a metric is a measure on a dataset); Agents/Connections
  deep-link into their own tab builders (their own creators) and grant on selection.
- **`context-provision.ts` server helper** — the governed, fail-soft, testable
  create-in-App-folder + grant orchestration: `appContextFolder(appName)` (derives
  `/App «Name»`, sanitising odd names into one safe path segment) and
  `createAndGrant(app, type, input, user)` (create via the type's existing governed
  fn → place in the App folder → add the grant via `patchAppDesign`). Surfaced by
  `POST /api/apps/[id]/context-provision`. The 0.6.115 personal-in-shared warning is
  preserved.
- **`/api/context/available?kind=agents`** feed (`availableAgents`) so the picker lists
  grantable agents, shaped like the other kinds. Pure `choose-context-model.ts`
  descriptor (six types, create-mode + copy) unit-tested.

### Notes
- Additive + backward-compatible: no forced migration; pre-4b apps default `agents:[]`.
- Deferred to 4c: the runtime "Run agent" invocation + `action-detail`, the deferred
  multi-source/metric/composed pattern editors, and the Advanced custom-block/theme editor.

## [os-ui 0.6.126] — 2026-08-12 — Declarative AppSpec Phase 4a (Build-stage compose UI: pattern-first authoring + live preview + governed save)

### Added
- **Build-stage COMPOSE editor for declarative apps.** When an app is `serveMode:'spec'` the Software
  Build stage now renders `<AppSpecComposer>` (a no-code, pattern-first authoring surface) instead of the
  code-build chat. Three panes: a **tab list** (add / rename / reorder / remove, each with a reads/writes
  badge); a **tab editor** with a categorised **pattern picker** (VIEW vs INTERACTIVE shelves; only the
  implemented patterns are pickable, the rest greyed "soon") and a **selection-only config form** — choose
  a granted dataset from a dropdown, tick real **columns/fields** from the fetched dataset schema (never a
  free-text field name), set labels/formats/filters from selects, and assign the app's user **stories**;
  and a **live preview** (the real `<AppSpecRenderer>` on a same-origin `os` client) plus a "How this app
  works" summary from `describeApp`.
- **Internal governed save door** — `POST /api/apps/[id]/spec` calls `setAppSpec` AS the signed-in user
  (the SAME structural `parseAppSpec` + semantic `validateAppSpec` gate as MCP, no MCP dependency). Typed
  `{path,reason,fix}` issues are located to the owning tab/slot and surfaced INLINE next to the control;
  on a clean save the spec is live at `/apps/<slug>` immediately.
- **New-app declarative entry point** — the create UI offers **"Declarative app (no-code · recommended)"**
  vs **"Coded app (advanced)"** (defaults to declarative → `createApp({kind:'spec'})`, which skips the
  Forgejo repo / CI / image pipeline). `/api/apps` POST now accepts `kind`.
- **Pure, unit-tested compose logic** — `lib/software/appspec/compose-model.ts` (editor state + reducers +
  `composeSpec`), `compose-fields.ts` (per-pattern authoring slots + selection→config folding + dataset
  schema shaping), `compose-issues.ts` (validation issue-path → owning tab/slot mapping); `compose.test.ts`
  covers all of it incl. a records-table + detail **round trip** through `parseAppSpec` + `validateAppSpec`.

### Scope
- 4a gives a rich selection editor to the single-dataset VIEW patterns + `records-table` filters + the
  single-source `form`; multi-dataset / metric-only / composed patterns stay valid and render an honest
  "configured in Advanced / MCP for now" note. NOT in 4a: Choose-Context six-types (incl. Agents ·
  Connections, use-existing + create-new) → **4b**; the "Run agent" / `action-detail` action + the Advanced
  custom-block/theme editor → **4c**.

## [os-ui 0.6.125] — 2026-08-12 — Declarative AppSpec Phase 3.5d (governed query/expression DSL functions + kpi function cards)

The safe, legible way a declarative app computes a table/number/flag from governed data — the
GOVERNED backend DSL, `AppSpec.functions[]` (optional/additive). Each function is NAMED +
DESCRIBED and is exactly ONE of two SAFE kinds — NO arbitrary code, NO `eval`, ever:

- **aggregate** — reduce a GRANTED dataset (queried via the governed `os` client, same OPA/DLS
  path) to ONE number: `count | sum | avg | min | max`, with optional `eq/neq/gt/lt/gte/lte`
  filters. `count` needs no field; numeric ops require one. Executed by a PURE reducer over the
  returned rows (non-numeric/blank cells ignored, never coerced; empty reduce → null).
- **expression** — a TINY safe grammar over literals, references to OTHER function ids
  (`fn.<id>`), arithmetic, comparison, boolean (short-circuit) and ternary. Parsed to an AST and
  evaluated by a PURE tree-walker — never `eval`/`new Function`, no property access, no globals.
  Safety by construction: unknown ref → null, division-by-zero → null, type-mismatch → null; a
  DEPTH cap + token/complexity cap reject a pathological expression at PARSE time.

Runtime `evaluateFunctions(functions, os)` resolves aggregates (each distinct dataset queried
ONCE — memoized) then evaluates expressions in DAG order, DETECTING + rejecting cycles (a cyclic
function → null); returns `Record<functionId, number|boolean|null>` and never throws or fakes.
Author-time `validate.ts` proves each function (source granted + fields exist listing the real
columns; expression refs resolve; no cycles; ids unique); `describe.ts` adds a **functions**
section (name/description/what + what each READS) for "How this app works". First consumer:
`kpi-overview` (and the `landing` KPI block) — a card may be `{ label, function:{ functionId } }`
whose evaluated value renders (numbers compact, booleans Yes/No, null `—`; honest per-card
loading/error). New pure modules `expr.ts`, `functions-schema.ts`, `functions-eval.ts`
(fully unit-tested). Still deferred: `editable-grid`/`kanban-workflow` (want `records.update`);
`action-detail` can now consume functions — wired as a rendered pattern in Phase 4.

## [os-ui 0.6.124] — 2026-08-12 — Declarative demo seed: await store hydration before guards

The boot-time declarative demo seed ran at the `instrumentation` register hook BEFORE the
dataset/apps stores hydrated from the durable mirror, so its dataset guard saw an empty
registry and skipped. Fix: `seedDeclarativeDemoApp` now `await`s both
`lib/data/store.ensureHydrated()` and `lib/software/apps.ensureHydrated()` before its guards,
so it sees the real registry and stays idempotent across restarts. Still fail-soft — a down
mirror leaves the stores empty and the guard simply skips.

## [os-ui 0.6.123] — 2026-08-12 — Declarative AppSpec Phase 3.5c (interactive patterns: form, assignment, approval-queue, task-checklist — governed os.records writes)

- **Four INTERACTIVE (append) patterns implemented** on the declarative AppSpec renderer, all writing through the governed, envelope-gated `os.records.add`:
  - `form` — single-screen create → one governed record (the one-step sibling of `intake-wizard`).
  - `assignment` — pick an item + an assignee from two granted datasets, then append `{ itemId, assigneeId, …extra, at }` (the "assign a case to an employee" use case, done governed).
  - `approval-queue` — list items (app's own `records` or a granted dataset), Approve/Reject with an optional reason → append `{ itemId, decision, reason, by, at }`; the item's current decision is DERIVED by reducing the append log (latest wins).
  - `task-checklist` — a checklist (app's own `records` or a granted dataset); checking appends `{ taskId, done, by, at }`; done-state is DERIVED by reducing the log (a later `done:false` un-checks).
- **Append-only write model, honestly.** The vendored SDK `records` surface is `list/get/add/export` — no `update`/`delete`. So the interactive patterns APPEND to the app's own record log and reduce it for "current" state (pure `records-reduce.ts`). A governed `Forbidden` is surfaced verbatim; a non-`live-app` (demo-seed) write is labelled illustrative — success is never faked. Tab `roleGate` is advisory (real enforcement is the data layer).
- **Validation** extended for the four configs (assignment's two datasets granted + label columns exist; approval-queue/task-checklist's dataset source column-checked; `'records'` source needs no store check; form writes-only) with typed `{path,reason,fix}` issues listing the real columns. **`describeApp`** now reports these tabs' `reads` (assignment's two sources; queue/checklist's dataset when not `'records'`) and `writes:[{kind:'records',…}]`.
- **The remaining 3 interactive ids (`editable-grid`, `kanban-workflow`, `action-detail`) are DEFERRED**, not hacked: they want in-place record mutation or the 3.5d DSL functions, which the append-only door does not cleanly support. They stay valid, categorised ids rendering the honest "coming soon" placeholder — to be built once an `os.records.update` capability or the 3.5d DSL lands.
- Additive; no deploy. New pure modules `records-reduce.ts`, `interactive-logic.ts`, `interactive-logic-select.ts` (unit-tested) + four renderers (`FormRenderer`, `AssignmentRenderer`, `ApprovalQueueRenderer`, `TaskChecklistRenderer`, covered by tsc + build). Tests: 5208 green (+29). `tsc --noEmit` clean; `next build` compiles.

## [os-ui 0.6.122] — 2026-08-12 — Guarded declarative demo app seed (Northpeak Product Catalog Demo, served at /apps/<slug>)

### Added
- **Guarded, idempotent, fail-soft declarative demo-app seed** (`lib/software/appspec/seed-demo.ts`
  → `seedDeclarativeDemoApp()`) — stands up ONE live, clickable AppSpec example so the OS ships a
  working demonstration of the declarative-app model with zero manual authoring. It creates the
  **Northpeak Product Catalog (Demo)** app (`kind:'spec'` — no repo/CI/pod; served same-origin at
  `/apps/northpeak-product-catalog-demo`) as `aborek` in `agentic-leader-q3-2026`: a governed
  3-tab view (`records-table` · `detail` · `status-board`) over the real Northpeak Products
  dataset (`ds_zpco1s6n7y`). Guards (all must hold, else a single honest info line + silent
  return): the dataset EXISTS + is readable by its owner, and no app with the demo slug already
  exists (idempotent). Grants the dataset (read) via the governed grant door (`patchAppDesign`),
  then `setAppSpec` validates + persists the spec; blocking issues clean up the half-built app.
  Every step is wrapped — it NEVER throws, so it can never break boot or any environment.
- **Boot hook** — fired fire-and-forget from `instrumentation.ts` `register()`, gated on the
  nodejs runtime so webpack dead-code-eliminates the seed's server graph from the edge bundle.
- **Test-only fixed-id dataset seeder** (`__seedDatasetForTest` in `lib/data/store.ts`) — inserts
  a dataset with a SPECIFIC production id (real datasets mint their own), so tests can reproduce
  the `ds_zpco1s6n7y` the seed guards on. `__`-prefixed, additive, never used by production.

## [os-ui 0.6.121] — 2026-08-12 — Declarative AppSpec Phase 3.5b (7 view patterns + tab↔story links + reads/writes/uses legibility)

### Added
- **7 remaining VIEW patterns**, each `implemented:true` with a real `parseConfig` + `summarize`
  and a beautiful, OS-design-language renderer (`.sb-*` classes + vendored `@sovereign-os/ui`):
  - `master-detail` — a searchable list beside the selected record's detail sheet.
  - `kpi-overview` — a responsive grid of headline number cards; each card is a governed
    metric scalar OR a dataset aggregate (`count`/`sum`/`avg` over a field). Pure reducers in
    `render-kpi.ts` (non-numeric/blank cells ignored, never coerced to 0 — honest averages).
  - `chart-explorer` — a governed metric charted with **ECharts** (line/bar/area) + a time-grain
    control. Reuses the dashboards' tree-shaken `echarts/core` registration — **no new dependency**.
  - `card-gallery` — records as a responsive card grid with optional search.
  - `timeline` — records on a vertical time axis, newest first (unparseable dates sink, kept).
  - `calendar` — records on a light, hand-built month grid (no calendar lib); pages by month,
    surfaces undated records instead of dropping them.
  - `landing` — a composed home page (safe markdown subset + KPI row + featured table), reusing
    the `KpiCards` and `TableViewRenderer` sub-blocks; no `dangerouslySetInnerHTML`.
- **Semantic validation** for every new pattern (`validate.ts`): dataset sources proven to EXIST
  + be GRANTED and every referenced field present in the real schema (`peekDatasetColumns`,
  listing the real columns in the fix); metric sources proven to exist + be granted
  (`peekMetricExists` + `app.grants.metrics`). Typed `{path,reason,fix}` issues throughout.
- **Tab↔story links** — `Tab.stories?: StoryRef[]` (`{ epicId, storyId }`, optional + additive)
  in `schema.ts`; `validate.ts` checks each ref against the app's designed `epics`/stories
  (unknown epic or story-not-under-epic → a typed issue). Many-to-many allowed (no cross-tab
  uniqueness).
- **Per-tab reads/writes/uses/serves** in `describeApp` (`describe.ts`) — derived PURELY from the
  pattern kind + config: `reads` (every dataset/metric across cards, landing sub-blocks and
  custom-block injected data, deduped), `writes` (interactive patterns → `records`; views → none),
  `uses` (agents/connections — reserved empty), `serves` (the tab's story refs).

### Notes
- Additive only; no interactive patterns (3.5c), no DSL `functions[]` (3.5d), no authoring UI
  (Phase 4). Not deployed. `npm test` green (5176), `tsc --noEmit` clean, `npm run build` compiles.

## [os-ui 0.6.120] — 2026-08-12 — Declarative AppSpec authoring skeleton (set_app_spec + get_app_spec MCP tools; spec apps serve with no image pipeline)

The minimal governed path to author + serve a real declarative app end-to-end. Two Platform MCP
tools give parity with the (later) Build-stage compose UI; a spec app is created and served with
NO Forgejo repo / CI / registry / pod. Additive — the code/image path is byte-unchanged.

- **`set_app_spec(appId, spec)`** — delegates to the existing `setAppSpec` server fn AS the caller
  (owner or owning-domain builder+, plus the author-time `validateAppSpec` gate). On a BLOCKING
  validation issue it returns `{ ok:false, issues:[{path,reason,fix}], warnings }` and PERSISTS
  NOTHING; on success it persists (the spec IS the app, `serveMode:'spec'`) and returns
  `{ ok:true, servedUrl:'/apps/<slug>', warnings }`. The description teaches the model the grammar:
  an app is TABS, each a cookbook PATTERN (implemented ids: `records-table`, `detail`,
  `status-board`, `intake-wizard`) filled with a GRANTED dataset + real column field names, or a
  sandboxed custom html/css/js block — pointing at `get_dataset` to discover columns.
- **`get_app_spec(appId)`** — returns `{ spec | null, serveMode, describe }` (the `describeApp`
  legibility summary) for read-modify-write, under the same visibility gate as `get_software`.
- **Spec apps skip the image pipeline** — `createApp` gains a minimal `kind?: 'spec'|'code'`
  (default `'code'` keeps today's behavior). A `kind:'spec'` app scaffolds NO repo, sets every
  pipeline stage `'disabled'`, and `serveMode:'spec'` — servable at `/apps/<slug>` the moment its
  spec validates. `create_software` accepts `kind`; the image path is otherwise untouched.
- Both tools registered in `PLATFORM_MCP_TOOLS` (→ `list_capabilities`) and dispatched by
  `callPlatformMcp`, with input schemas in the MCP server registry.
- Tests: `lib/software/platform-mcp-appspec.test.ts` (invalid → issues/unpersisted; valid →
  persisted + serveMode flip + servedUrl; get round-trips + describe; visibility/authorization;
  spec app has no image pipeline). Full suite green (`tsc` clean, build compiles).

## [os-ui 0.6.119] — 2026-08-12 — Declarative AppSpec Phase 3.5a (tab-pattern cookbook engine + 4 flagship patterns + sandboxed HTML/CSS/JS block + app theme CSS)

Evolves the AppSpec from `sections:[{view}]` to a TABS·PATTERNS·CUSTOM grammar and ships the
cookbook engine, the first flagship patterns, a security-hardened custom-code block, and
app-wide theme CSS. Additive: nothing in production uses specs yet, so the v1 schema was
migrated cleanly (no shim) — `version` is now the literal `2`.

- **Schema (v2):** `AppSpec { version:2, name, description, theme?:{css}, tabs: Tab[] }`. A
  `Tab` has `{ id, label, icon?, roleGate?, body }` where `body` is a `PatternBody`
  (`{ kind:'pattern', pattern, config }`) or a `CustomBody`
  (`{ kind:'custom', html, css?, js?, data? }`). The leaf grammar (`TableColumn`, `FormField`,
  `Format`, `Control`, …) is unchanged and reused by pattern configs. Custom html/css/js and
  theme css carry author-time size caps.
- **Pattern cookbook (`patterns.ts`):** a registry keying every `PatternId` →
  `{ id, label, category:'view'|'interactive', description, implemented, parseConfig, summarize }`.
  All **18** ids are valid grammar tokens (10 view, 8 interactive). **4 flagship** render this
  phase: `records-table`, `detail`, `status-board` (view) + `intake-wizard` (interactive, exercises
  the governed `os.records` write). The other 14 (incl. reserved `editable-grid`,
  `kanban-workflow`, `approval-queue`, `assignment`, `task-checklist`, `action-detail`) validate as
  known, categorised ids and render an honest "pattern coming soon" placeholder.
- **Renderers:** `AppSpecRenderer` drives tabs → `TableViewRenderer` / `DetailViewRenderer` /
  `StatusBoardRenderer` (kanban-style read-only tiles) / `IntakeWizardRenderer` (multi-step
  governed write with honest progress + `Forbidden`-reason surfacing, never a fake success).
- **Sandboxed custom block (`CustomBlockRenderer` + pure `buildSandboxSrcdoc`):** the author's
  code runs in `<iframe srcdoc sandbox="allow-scripts">` with **NO `allow-same-origin`** → a
  null origin with zero access to the OS session/cookies/parent DOM/`/api/*`. Governed data is
  fetched in the parent (as the viewer, via the SDK) and inlined READ-ONLY as a frozen
  `window.__DATA__`; a strict CSP `<meta>` is added; `<script>`-breakout sequences in the data
  are neutralised. The iframe cannot call back — custom JS can never act as the user or exfiltrate.
- **App theme CSS:** `AppSpecRenderer` applies `spec.theme.css` via a `<style>` whose rules are
  scoped under the app-root class (`scopeThemeCss`), so it can't leak into the OS chrome.
- **Legibility (`describeApp`):** a pure reduction of a spec to `{ name, description, themed,
  tabs:[{label, kind:'view'|'action'|'custom', what, data, roleGate}] }` for the future "How this
  app works" panel, driven by each pattern's `summarize`.
- **Tests:** +38 node:test cases across schema (v2 parse + typed issues), validate (pattern
  field/grant checks against the real dataset schema), patterns (all 18 ids present + categorised,
  4 implemented), sandbox (no allow-same-origin/CSP/data-inlining/escaping), theme scoping, and
  describeApp. JSX is covered by `tsc` + `next build`. All green (5140 total).

## [os-ui 0.6.118] — 2026-08-12 — Declarative AppSpec Phase 3 (same-origin serving: app.spec + /apps/<slug> route + setAppSpec)

Serves a declarative AppSpec app FROM the OS, same-origin, under the viewer's existing
session — no per-app image/pod/CI/registry, no cross-origin (Track 2,
`software-hybrid-declarative-redesign`). Additive + backward-compatible: existing image /
runtime apps and every legacy record are untouched (`serveMode` defaults to `'image'`,
`spec` absent).

- **App model:** `ServeMode` gains `'spec'` and `App` gains `spec?: AppSpec`. `normalizeServeMode`
  passes `'spec'` through; `hydrateAppDoc` already defaults a nil `serveMode` to `'image'`, so a
  legacy doc with neither field loads byte-stable. The whole-doc mirror round-trips both fields.
- **`setAppSpec(appId, spec, user)`** — the ONE write door (Phase-4 MCP tool + demo-seed call it;
  no MCP wiring here). Authorizes owner-or-in-domain-builder (mirrors `startPreview`), gates on
  the Phase-1 structural `parseAppSpec` + semantic `validateAppSpec`: blocking issues return
  `{ issues }` and DO NOT persist; else sets `spec`, flips `serveMode` to `'spec'`, persists,
  returns `warnings`.
- **`/apps/<slug>` route** (no collision) — server component: resolves the OS session (signed-out
  → `/signin`), loads the app via the visibility-gated `getAppBySlugForUser`, and per the pure
  `resolveServeTarget`: a spec app renders `<AppSpecRenderer>` inside the new `ServedAppSpec`
  client wrapper (same-origin `createOsClient({ appSlug })`, identity from `os.whoami()` seeded
  with the server role, vendored `@sovereign-os/ui` theme); an image/runtime app shows an honest
  "served at its own URL" notice; a spec-mode-but-empty app shows "no spec yet" — never a blank.
- **Governance:** documented the `TODO(appspec-grant-scope)` — same-origin reads apply canView+RLS
  but not the cross-origin app-grant intersection (`checkAppGrant`); a shared spec app is thus
  more-permissive-not-less. Flagged as a Phase-4 follow-up in DESIGN.md; not built here.
- **Tests:** `served-app.test.ts` (image/legacy/runtime → image-elsewhere; spec+spec → spec;
  spec-mode empty/absent → none) and `set-app-spec.test.ts` (invalid/malformed → issues,
  unpersisted; valid → persisted + `serveMode` flips).

## [os-ui 0.6.117] — 2026-08-12 — Declarative AppSpec Phase 2 (AppSpecRenderer + view-kind renderers; not yet served)

The ONE trusted React component that renders any valid AppSpec (Track 2,
`software-hybrid-declarative-redesign`). Builds on the Phase-1 pure helpers and vendored
`@sovereign-os/ui` + `os` SDK. Wired into NO routes yet (Phase 3 serves it), so it cannot
disturb existing behavior. No version bump, no deploy.

### Added

- `components/software/appspec/AppSpecRenderer.tsx` — the top component. Props `{ spec, os,
  identity }` DEPENDENCY-INJECT the governed `os` client and the resolved identity (no global
  `useIdentity`), so it is testable and reusable in both the OS same-origin serve context and an
  ejected app. Builds the left nav from `spec.sections`, filtered by `roleGate` via the existing
  `roleAtLeast` ladder; a section the viewer's role can't reach is not shown (advisory — the data
  layer is the real gate). A `null` identity (loading/signed-out) hides gated sections and shows
  them as LOCKED nav entries, never crashes. COMPOSITION: renders inside the vendored `AppShell`
  (nav + active section body) — the spec's sections map 1:1 onto `AppShell.nav`.
- One renderer per view kind, each owning loading/error/empty HONESTLY (Spinner / Alert `error` /
  Alert `info`), all reusing the Phase-1 `render-logic` helpers:
  - `TableViewRenderer` — `os.datasets.query` → `resolveColumns` (by NAME) → `applyView`
    (search/filter/sort/paginate); `formatCell` per column; a `badge` format wraps in `<Badge>`;
    search `<Input>` + filter `<Select>`/`<Input>` (range as `min-max`) + click-to-sort headers + pager.
  - `DetailViewRenderer` — query, pick a row by `keyField` (a `<Select>`), show `fields` as a label/value list.
  - `MetricChartRenderer` — `os.metrics.query`; renders with ECharts (an ALREADY-present
    dependency — tree-shaken like `dashboards/PanelChart.tsx`, no new dep) for line/bar/area, a
    summed big-number for `kpi`, and an HONEST table fallback when the result has no chartable measure.
  - `FormViewRenderer` — renders `fields` as inputs; on submit calls `os.records.add`; shows the
    governed result or the honest `Forbidden` reason verbatim (writes are envelope-gated) — success
    is never fabricated; a `demo-seed` result is labelled as not-really-saved.
  - `MarkdownViewRenderer` — the repo has NO markdown dependency (none added); renders content as
    pre-formatted `white-space: pre-wrap` text (the Software tab's existing prose treatment), no XSS surface.
- `lib/software/appspec/render-select.ts` — pure, DOM-free section selection the renderer and tests
  share: `visibleSections(spec, role)` (role-filtered via `roleAtLeast`; null role → ungated only) and
  `pickSection(spec, activeId, role)` (defaults to the first VISIBLE section; never lands a viewer on an
  unreachable section; `undefined` when nothing is visible).
- Tests: `render-select.test.ts` (8 new, all green) — ladder filtering, null-role safety, default pick,
  unreachable-section fallback, empty-sections safety. The JSX is covered by `tsc --noEmit` + `next build`
  (the 0.6.115 pattern — no React test renderer in this project).

## [os-ui 0.6.116] — 2026-08-12 — Declarative AppSpec Phase 1 (schema + validators + pure render logic; not yet wired)

First foundation slice of the declarative AppSpec (Track 2, `software-hybrid-declarative-redesign`).
A NEW, self-contained module under `os-ui/lib/software/appspec/` — it wires into nothing yet
(Phases 2–5 add the renderer, serving route, authoring tools and eject), so it cannot change
existing behavior. No version bump, no deploy.

### Added

- `appspec/schema.ts` — the closed AppSpec grammar as a HAND-WRITTEN validator (Zod is not a
  repo dependency and was not added). `parseAppSpec(input)` returns `{ ok, spec } | { ok, issues }`
  with typed `{ path, reason, fix }` issues over the tiny grammar (version/name/description/sections,
  the `View` union: table/form/metric/detail/markdown, and the format/control/chart/roleGate enums).
- `appspec/validate.ts` (`server-only`) — author-time semantic validation of the DESIGN.md
  invariants against the REAL stores: dataset EXISTS (`peekDatasetMeta`) + GRANTED (`app.grants.data`),
  a Personal owner-only WARNING (reusing `isPersonalDataGrantRisk`/`PERSONAL_DATA_GRANT_WARNING`),
  every `columns[].field`/`keyField`/`filters[].field` present in the dataset's real columns
  (the fix LISTS them), and metric EXISTS + GRANTED. Issues block; warnings allow; every store
  peek is fail-soft.
- `appspec/render-logic.ts` — pure, client-safe view logic the Phase-2 renderer and the tests
  share: `resolveColumns` (map spec columns to live `QueryResult` indices by NAME),
  `formatCell` (text/number/currency-eur/date/badge, locale-stable), and `applyView`
  (generic search/filter/sort — numeric-aware for number/currency — and pagination).
- Unscoped, non-throwing dataset store peeks for the validator: `peekDatasetTier`,
  `peekDatasetColumns`, `peekDatasetMeasureNames` (`lib/data/store.ts`) and `peekMetricExists`
  (`lib/metrics/store.ts`) — alongside the existing `peekDatasetMeta`.
- Tests: `schema.test.ts`, `validate.test.ts`, `render-logic.test.ts` (41 new, all green).

## [os-ui 0.6.115] — 2026-08-12

Safety-net hardening from three build-path audits (build-agent guidance, build loop,
data/deploy). Prompt/telemetry/guard fixes only — no version bump, no deploy.

### Fixed

Group A — build-agent guidance taught a broken (Next.js `app/`) layout that
contradicted the real Vite `sovereign-app` scaffold (the same failure class as the
just-fixed `useIdentity` bug):
- **`chat-modes.ts` + `mcp-stages.ts` (via `modeDirective`) described a Next.js
  App-Router `app/` layout, but the default template is Vite + React under `src/`.**
  Rewrote `CODE_STRUCTURE_CONVENTION`, `BUILD_PRINCIPLES` item 3, and the PLAN/TEST
  directives to the real `src/template/ · src/core/ · src/epics/<epic>/<story>/` layout
  with `src/main.tsx`+`src/App.tsx` as the thin entrypoints — no `app/` dir anywhere.
- **`build-brief.ts` told the model to `createOsClient()` (wrong: the SDK takes an
  options object, and a client with no `appSlug` throws on every `os.records.*` call).**
  Now teaches the ready singleton rule: `import { os } from '../../../core/store'` (created
  once as `createOsClient(APP_SLUG)`); the `src/os.ts` factory is never called directly.
- **Section auto-registration claim was unscoped.** Scoped it to `template==='sovereign-app'`
  and stated the discovery rule (exact depth-4 `src/epics/<epic>/<story>/<PascalCase>.tsx`,
  one page per story folder, `general/` skipped) across `chat-modes.ts`, `build-brief.ts`,
  and the scaffold's own seeded `sections.tsx` comment + README (now "auto-generated on
  commit; do not hand-edit", replacing the stale "add entries here").
- **`(e.target as HTMLSelectElement).value` cast guidance** → `e.currentTarget.value`
  (already typed by the vendored forwarded props; mirrors `Admin.tsx`).
- **Removed the non-existent `nextjs-supabase` from the advertised template list**
  (`platform-mcp.ts`) and the "Next.js + Supabase" stack line + `app/ stays thin` framing
  (`build-brief.ts`, `platform-mcp.ts`).
- Clarified `os.datasets.query(id,{nl})` answers across ALL the app's granted datasets
  (the `id` is only used for the no-arg row preview).

Group B — the build loop could not stop or give up:
- **No server-side guard against an identical failing re-commit (the observed loop).**
  The dedup ledger only short-circuits a prior SUCCESS, so a `commit` that failed the
  compile gate re-ran the byte-identical rejected code up to the error-streak cap. Added an
  opt-in same-signature WRITE guard (`agentic.ts` `writeToolNames`, wired as `['commit']` on
  the build route via `runtime.ts`): a byte-identical failed re-commit is short-circuited
  WITHOUT re-running and fed a stronger corrective note carrying the exact prior diagnostics
  ("you MUST change the code before committing again"). Stops the loop at n=1. No tier
  escalation added (build already runs on the reasoning tier).
- **`compile-gate.ts formatGateError` now appends the type's REAL members** for a
  `@sovereign-os/*` `TS2339`/`TS2305`/`TS2322` error (e.g. "accepts: tone (you used
  'variant')"), best-effort and fail-soft — a blind retry becomes a first-try fix.
- **Empty-changeset honesty:** a `build` turn that committed 0 files now prefixes the final
  bubble text with "No files were committed this turn — the build did not land." so the UI
  can't render a green success over a no-op build (`build-run.ts` `honestBuildFinalText`).

Group C — "builds but shows no data":
- **Granting an existing Personal dataset gave no warning** though a Personal
  (`tier:'dataset'`) dataset is owner-only at runtime → other app users get a silent 403.
  `SoftwareContextGrants.tsx` now shows an inline warning on a ticked personal-scoped DATA
  grant ("Only you can read this dataset — promote it to Domain…"); display-only, no
  governance change (`isPersonalDataGrantRisk` in `grant-granularity.ts`).
- **Cross-origin session misconfig was silent.** `instrumentation.ts` now emits a LOUD
  boot-time warning (nodejs runtime, telemetry only) when the OS host + apps domain share no
  registrable parent so `sessionCookieDomain` is null (deployed apps would carry no session).
- **Section-registration silent drop** (the generator fail-opens): `commitToApp` now surfaces
  an audited build-activity hint when a `.tsx` under `src/epics/` looks like an intended page
  but won't register (lowercase-first, wrong depth, or a 2nd page in a story folder) —
  `unregisteredPageHints` in `sections-registry.ts`. Generator behavior unchanged.

## [os-ui 0.6.114] — 2026-08-12

### Fixed
- **Role-gate build brief taught a broken `useIdentity()` shape, looping the build agent
  on `TS2339: Property 'id' does not exist on type 'IdentityState'`.** The 0.6.113 role
  guidance was ambiguous, so the model wrote `const { id } = useIdentity(); id.phase === 'ready'`
  — but `useIdentity()` returns `IdentityState`, a discriminated union (`{phase:'loading'} |
  {phase:'signed-out'} | {phase:'error',message} | {phase:'ready',user}`) with **no `id`
  field**. All three brief surfaces (`build-brief.ts` OS_SDK_BRIEF, `chat-modes.ts`
  CODE_STRUCTURE + BUILD directive, `platform-mcp.ts` build_software description) now teach
  the exact copy-pasteable snippet (`const identity = useIdentity(); const user =
  identity.phase === 'ready' ? identity.user : null; …`), mirror the scaffold's own
  `Overview.tsx`, and warn "narrow on `.phase` first; never destructure `{id}`". Guardrail
  tests pin it.
- **`commit` falsely warned "dataset NO LONGER EXIST (likely deleted)" for a LIVE dataset.**
  The software dataset-reference guard resolved `ds_…` ids with `getArtifact()`, whose
  registry holds knowledge/metrics/dashboards/agents/software/bigbets — **not** datasets
  (those live in `lib/data/store.ts`), so every referenced dataset resolved to null and was
  flagged deleted. Added an unscoped `peekDatasetMeta(id)` existence+name peek against the
  real dataset store (archived counts as existing); the guard now names a live-but-ungranted
  dataset and only flags a truly-absent id as deleted.
- **`get_software_status` said "runner unreachable / URL pending" while the pod was 1/1
  Running.** The status reader emitted the stale `app.deploy` captured at `start_preview`
  (pod not yet up) and never re-polled. It now calls `reconcileDeployStatus` at read time
  (self-heals + sets `previewUrl` when the pod is running) and derives the honest note from
  the fresh runner status: running → served URL, provisioned-not-running → "image build in
  progress", genuinely offline → the unreachable note (fail-soft for a non-owner read). The
  honesty rule is intact — it only stops saying "unreachable" when the runner is reachable.
- **`list_capabilities` advertised `design_software`/`build_software` a client couldn't
  call.** They ARE registered, callable MCP tools; the mismatch is pure client-manifest
  staleness (a client fetches its tool list at connect). Added a terse `note` to the
  `list_capabilities` result: reconnect the MCP server to refresh the tool list. A test pins
  that every advertised name is a registered tool and the note is present.

## [os-ui 0.6.113] — 2026-08-12

### Fixed
- **Build agent now knows the vendored-app API, so generated code compiles first try —
  no more `react-router-dom` / `<AppShell>`-in-a-page reject loops.** Two failures seen
  live building a real app: (1) `import { useNavigate } from 'react-router-dom'` →
  `TS2307: Cannot find module` (there is no router in a Sovereign app — navigation is the
  auto-registered section registry, `src/template/sections.tsx`); (2) a story page wrapped
  its content in `<AppShell>…</AppShell>` → `TS2741: Property 'nav' is missing`
  (`AppShell` is the TEMPLATE shell's job, `src/template/shell.tsx`; a page must return its
  CONTENT — `<Section><Card>…` — mirroring `src/template/pages/Overview.tsx`). The build
  brief now carries a tight, ACCURATE **Generated-app API contract** (grounded in the real
  `lib/app-ui/*` + `lib/app-sdk/*` source): the **only 3 import sources** that exist
  (`react`, `@sovereign-os/ui`, the OS `os` client) with an explicit ban on routers / any
  3rd-party lib, the **exact `@sovereign-os/ui` signatures** (AppShell requires `nav` and is
  template-only; `Alert` `variant`; `Badge` `tone`; `Select`/`Input` controlled `value`
  +`onChange`), the **onChange DOM-event gotcha** (read
  `(e.target as HTMLSelectElement).value`), and **pages return `<Section>` content, never
  `<AppShell>`**. Hardened in `lib/software/build-brief.ts` (`OS_SDK_BRIEF`) and
  `lib/software/chat-modes.ts` (`CODE_STRUCTURE_CONVENTION` + BUILD directive), so it rides
  BOTH the UI build path and the MCP `build_software` path; mirrored terse into the
  `build_software` tool description (`lib/software/platform-mcp.ts`) for external agents.
- **Build agent no longer falsely refuses an un-built story as "already implemented".**
  Asked to build a story that is NOT `status:'done'` and has no committed files, the agent
  sometimes recited the acceptance criteria back and claimed *"already implemented,
  committed, and live — no further build needed"*. The BUILD directive + brief now state:
  **"done" is grounded in FACTS (status:'done' AND committed source files), never in the
  spec** — the acceptance criteria describe what to BUILD, not evidence it was built — so an
  un-built story must be **built** (`read_app_files` the `src/epics/<epic>/<story>/` path
  first if unsure), never restated.
- **Build agent now gates roles the RIGHT way — no more `role === 'admin'` hard-blocking a
  real admin.** Generated apps invented checks like
  `if (role !== 'admin') error('Only admins can…')`, which fails even for a higher role and
  hard-blocks the user, and invented app-specific roles/permissions that don't exist in the
  OS. The brief now teaches the REAL scaffolded pattern (grounded in `src/template/roles.ts`
  + `src/template/identity.tsx`): get the user from `useIdentity()`, gate with
  **`roleAtLeast(user.role, '<floor>')`** (a FLOOR, never an exact match) over the real OS
  ladder (`creator < builder < domain_admin < admin`), only when the role is KNOWN (never
  hard-fail while identity loads or `role` is null), and treat client checks as **advisory
  UX** — hide/disable the control, not a scary blocking error (the OS data layer / OPA is the
  real enforcement).
- **Self-correction:** the BUILD directive now instructs the agent to FIX the exact
  rejected diagnostics before re-committing and never resubmit unchanged code (an identical
  rejected commit just loops).

## [os-ui 0.6.112] — 2026-08-11

### Fixed
- **Choose Context now creates APP-READABLE datasets — "I granted it but the app can't
  read it" is fixed.** An OS-built app reads its granted data AS WHOEVER opens it (the
  ambient end-user session), not a fixed app principal. Choose Context's "create sample
  data" created the dataset **Personal + private** (`dataset` tier), which `canView` makes
  **owner-only** and Trino does not govern — so the app could be read ONLY by the dataset's
  owner; every other domain user 403'd at `getDataset`→`canView`. `resolveDataPlanItem`
  (`lib/software/data-plan-server.ts`) now, after landing bronze, **builds Silver + Gold**
  from it (the SAME honest `commitLayerVersion` the Data tab / MCP `add_dataset_version`
  use) and **promotes** the dataset to a **Domain `asset`** via the sanctioned publish
  (`publishPromotionLive`), approving AS the app owner when they are **Builder+** — so
  `canView` admits domain peers, Trino governs the asset, and the domain-schema FQN
  resolves for ANY domain user. The app is then granted **read-only** on the now-Domain
  dataset.
- **Honesty fallback — no more silent owner-only grants.** When the caller is only a
  **Creator** (cannot self-approve a promotion), the materialization backend is **offline**
  (bronze did not land), or the **publish returns `{ok:false}`**, the dataset stays Personal
  and the resolve returns a LOUD, explicit `warning` — "«…» was created in your PRIVATE
  space and only YOU can read it — a Builder must promote it to the domain before the app
  can read it for OTHER users." — surfaced in `DataPlanPanel`. It never pretends the app is
  domain-readable when it is not.
- **Build agent stops hallucinating "no dataset" when the data IS present.** The BUILD
  directive (`lib/software/chat-modes.ts`), `build_software` description
  (`lib/software/platform-mcp.ts`) and build brief (`lib/software/build-brief.ts`) now state
  explicitly: when a "## Granted context" block WITH dataset columns is present, the data
  need is already met and the agent MUST build against those columns — the grant IS the
  authorization (resolved as you, DLS-scoped); it must NOT refuse or claim the app has no
  data. Only when the granted-context block is genuinely empty of the dataset a story needs
  does it stop, and then it points back to Choose Context rather than dead-ending.

## [os-ui 0.6.111] — 2026-08-11

### Fixed
- **Science now auto-detects the ML task from the target column — content-first, dtype
  as a tiebreaker.** A model to predict a continuous `duration_days` (a `double`) was set
  to `binary_classification` and aborted training ("InferenceService not found"); in the
  Simple user flow there is **no task selector** at all, so the assistant's wrong guess
  could not be corrected by hand. The Design grounding layer now reads the target column's
  real **type AND content** (one cheap, governed, DLS-scoped query — `count(*)`,
  `count(distinct)`, `count(non-null)`, and for numeric targets whether every value is
  integer-valued) and infers the task from the DATA: exactly two distinct values →
  binary classification (any type — 0/1, true/false, Y/N); a numeric column with fractional
  values or many distinct values → regression (the `duration_days` case); a small set of
  string/integer categories → multiclass; a boolean → binary; a high-cardinality string
  (likely an id) → left to the assistant. `validateDefinition` **uses** the inferred task
  when the assistant omitted one and **overrides** a clearly-wrong one (classification on a
  continuous target → regression; regression on a binary target → binary), flagging it
  (`autoDetectedTask` + a plain-language reason). The Simple flow shows the resolved task
  with that reason transparently on the Apply card and under the target picker (e.g. "Task:
  Regression · auto-detected from target"). New pure module `lib/science/infer-task.ts`
  (heuristic, fully unit-tested). Fail-soft throughout: a failed profile query degrades to
  type-only inference, and an unknown case keeps the assistant's proposal. The 0.6.109
  metric↔task backstop in `normalizeSpec` is left intact for the non-assistant / MCP path.

## [os-ui 0.6.110] — 2026-08-11

### Added
- **Direct Kaniko digest-build path enabled on the STACKIT self-hosted overlay
  (A3).** `values.stackit-selfhosted.yaml` now sets `softwareBuild.enabled: true`
  + `namespace: agentic-apps`, which emits `SOFTWARE_BUILD_SERVICE=true` on os-ui
  and activates the build-Job RBAC (`templates/software/apps-build.yaml`). os-ui
  then submits an in-cluster Kaniko `batch/v1` Job per app commit that builds the
  app's Dockerfile from its Forgejo tree at the commit SHA and pushes a
  DIGEST-tagged image the runner serves pinned. `HARBOR_REGISTRY` is deliberately
  **not** overridden — Kaniko pushes to the default `forgejo-http:3000/gitea_admin`
  registry (nodes already trust it); `kanikoImage` inherits the chart default.
  This is **additive + reversible**: the Forgejo-Actions build path still ships in
  every app scaffold and existing live apps keep serving until they next commit;
  set `softwareBuild.enabled: false` + `helm upgrade` to revert. Requires a
  `helm upgrade` (chart change) to take effect.
- **A bounded iteration budget for the Software Build chat (B2).** New
  `SOFTWARE_BUILD_MAX_STEPS` config knob (default **24**), passed as
  `maxIterations` to the agent run for **build mode only**. The Build route
  previously passed none, so `runAgentic` fell back to its bare
  `DEFAULT_MAX_ITERATIONS` (6) and a real build (orient → `get_dataset` → several
  compile-checked commits) ran out of steps mid-way. Read-only modes
  (plan/test/review) stay on the default. The token/budget caps in `runAgentic`
  still apply.

### Fixed
- **Build failures no longer all lie as "LiteLLM unreachable" (B1).** The streamed
  Build run's catch (`app/api/apps/[id]/chat/route.ts`) labelled *every* non-abort
  exception a gateway outage. It now routes the thrown error through the existing
  typed `classifyTeamError` (`lib/agents/build/phase-router.ts`) via the new
  `lib/software/build-run.ts` helper: a model 400, a tool error, a compile error or
  a repo error surface their **real** message, and only a genuine
  ECONNREFUSED/ENOTFOUND/fetch-failed says unreachable. The real message is emitted
  in a `{ type: 'error', message }` SSE event. A client-abort stays silent
  (as-is), and an unconfigured assistant remains a soft note.

## [os-ui 0.6.109] — 2026-08-11

### Fixed
- **Science serving deploy no longer CrashLoops on a runtime coin-flip (root-cause).**
  The generated KServe `InferenceService` (`lib/science/deploy.ts`
  `buildInferenceService`, sklearn + `protocolVersion: v2`) pinned **no runtime** and
  relied on auto-selection. On the live cluster (KServe 0.15) TWO
  ClusterServingRuntimes claim `sklearn` with identical `autoSelect: true, priority: 2`
  (`kserve-mlserver`, the v2 one we want, and `kserve-sklearnserver`, v1+v2). Auto-select
  binds the wrong one, whose container args (`--model_name=… --model_dir=…`) land in the
  exec position → `exec: "--model_name=…": executable file not found` → predictor
  CrashLoopBackOff → the model hangs "Publishing/Deploying" forever. We now set
  `spec.predictor.model.runtime: 'kserve-mlserver'` **explicitly** in the generated
  manifest (and mirrored the pin in the chart's `templates/science/kserve.yaml` sample +
  `kserve-served-models.yaml`). We do **not** add a duplicate ClusterServingRuntime — the
  runtime is KServe-shipped; the manifest pin is the real fix. (A)
- **Honest training-failure surface.** When a training Job fails, the train poll route now
  best-effort reads the `train` container's pod log tail and folds its **first real error
  line** (the trainer's own `FATAL` or a Python exception) into the recorded
  `lastTrainingError`, falling back to the generic k8s Job reason when no log is available.
  Timeout-boxed + fully guarded — never blocks or throws. So the user sees the actual cause,
  not "Back-off restarting failed container". (B)
- **Task↔metric consistency guard.** `normalizeSpec` now refuses a classification metric
  (auc/f1) on a regression task and a regression metric (rmse/mae/r2) on a classification
  task with a friendly 400 steering to the right task — instead of the trainer silently
  degrading `auc` to accuracy on a mislabeled continuous target. The trainer's `score()`
  now also **fails loudly** when `auc` is requested on a non-binary target (was a silent
  accuracy fallback). NOTE: the deeper target-column-dtype check (rejecting classification
  on a clearly-continuous column) needs the column dtype, only available at the
  Design/assistant grounding layer, and is deferred there. (C)
- **Training-failure vs deploy-failure honesty.** In the fused "Train & launch", a failed
  serving deploy now records the model as `deploy_failed` with the real (admin-directed)
  reason instead of silently resting at `trained`. The user is no longer told "no model
  artifact was produced" when the artifact exists and only the InferenceService failed —
  the timeline shows a `publish` (deploy) failure, still retry-able. (D)

## [os-ui 0.6.108] — 2026-08-11

### Changed
- **Software Build is now WRITE-ONLY over a frozen context (the core fix).** The Build
  stage used to get the FULL software MCP surface (commit **plus** `list_datasets` /
  `get_dataset` / `profile_dataset` / `query_data` / `design_*` …). But the granted
  datasets' schema is ALREADY injected as static "## Granted context", so those extra
  data-discovery tools only confused the build — the model wandered, re-queried, and
  dead-ended mid-build on "no granted dataset". New `BUILD_MODE_TOOLS` (in
  `lib/software/chat-modes.ts`) = the orientation set (`whoami` · `list_capabilities` ·
  `get_guide` · `list_software` · `get_software` · `read_app_files` · `get_software_status`)
  **plus `commit`** (the one write door) **plus `get_dataset`** (fallback, see below), and
  **nothing else**. The chat route (`app/api/apps/[id]/chat/route.ts`) now wires build mode
  to `BUILD_MODE_TOOLS`; read-only modes keep `READ_ONLY_MODE_TOOLS`. Context is
  bound/created in **Choose Context**; Build writes code against the frozen schema.
  - `get_dataset` is kept as a deliberate fallback because `ColumnDoc` carries **no
    per-column SQL type** (only name + description — `lib/data/dataset-schema.ts`); the
    injected schema lists column names + docs (only *measures* carry a type), so Build can
    still fetch a granted dataset's exact column types when needed. Scoped to the app's own
    grants, so it is not a discovery back-door.
- **Choose Context: "Link existing" vs "Create new" is now explicit and legible.** The
  stage presents two clearly-labelled paths per data need — **(1) Link an existing dataset**
  (bind; the app reads it in place, governed; best for read-only shared data) and **(2)
  Create a new dataset** (the app's own — empty or with AI sample rows; best when the app
  owns/writes data or you want dummy rows to build against) — with one line of guidance on
  when to pick which. Copy/presentation only (`SoftwareBuilder.tsx` ContextStage +
  `DataPlanPanel.tsx`); no backend change.
- **MCP + guide parity.** `build_software`'s description, the BUILD directive
  (`chat-modes.ts` → surfaced via MCP `stageDirective`) and `software.guide.md` now state
  that context is bound/created in **Choose Context** (`design_software` grants +
  `create_dataset`) and that **build writes code against the already-granted context — it
  does not discover or query data**. Tool NAMES unchanged; guidance/description only. (Also
  corrected the guide's stale "standard tier" note for Build → reasoning.)

### Deferred
- **"Create a new dataset *based on an existing one*" (derive/copy).** Not shipped: the
  data-plan resolve path (`SuggestedDataset` → `resolveDataPlanItem`) has no source-id /
  schema-or-row copy surface, so deriving-from-existing needs real data-copy backend work.
  The clear Link-vs-Create choice + guidance ship now; derive-from-existing is a follow-up.

## [os-ui 0.6.107] — 2026-08-11

### Fixed
- **Software Build now runs on the REASONING model (root-cause fix).** The build's
  code-generation loop was silently running on the platform assistant/**standard** model:
  `runTabAgent` hardcoded `resolveAssistantModelId()` for both plan and act and **ignored**
  the per-stage tier `modelRoleForMode` computed in the route. So the 0.6.95 "all stages
  reasoning" change never reached the actual build — code was written by the weak tier,
  tripped the compile gate on trivial errors (e.g. TS null-narrowing), and only escalated to
  reasoning after repeated failures ("passing on to Reasoning Model"). `runTabAgent` now
  accepts an optional `model`; the Build route passes the reasoning tier; the redundant
  standard→reasoning escalation is removed. Context window + token budget follow the model
  that actually runs. Other tab assistants are unchanged (default = platform assistant model).

## [os-ui 0.6.106] — 2026-08-11

### Changed
- **Software:** renamed the 3rd builder stage `Create Context` → `Choose Context` (label +
  all prose/docs/tutorials/MCP stage descriptions). Behaviour unchanged; internal id stays `context`.

## [os-ui 0.6.105] — 2026-08-11

**Software builder stage restructure.** The Software guided flow is re-shaped from five stages (Define · Design · Build · Test · Publish) to five differently-organised stages: **Define App · Design Epics · Create Context · Build App · Test & Publish**, with tighter gating so the flow reflects real progress. Owner-directed.

- **Renames are display-only; internal ids stay stable** (the OS scope-vocabulary pattern). `SwStageId` keeps `define`/`design`/`build`/`publish`; only their labels moved (Define→**Define App**, Design→**Design Epics**, Build→**Build App**). The standalone `test` stage id is **retired from the flow** and merged into `publish`; the assistant/MCP `test` verb (`verify_software`, `stage="test"`) is a separate vocabulary and is unchanged.
- **NEW "Create Context" stage (id `context`), inserted at position 3** — the app's context resolution now lives in one place. `SoftwareContextGrants` (bind an existing connection / data / knowledge / files / metrics) **moved out of Define** into Create Context, and the `DataPlanPanel` (create-new datasets: empty / AI-sample, 0.6.101) **moved out of Design** into Create Context. Define App is now purpose + template only; Design Epics is epics/stories/specs only.
- **MERGE: Test + Publish → one "Test & Publish" stage.** Its body hosts both the Test verification surface (LLM-verify built stories vs spec + the live-pod preview) and the Publish/deploy controls (request_deploy / approve / self-serve go-live). Both flows kept working.
- **Tighter gating (stage state machine, `components/software/stages.ts` `SwCtx` + `lib/core/stages.ts`):**
  - **Create Context** is enterable once Design Epics has a backlog; its ✓ = every data-needing story is resolved (a dataset bound/created, or no story needs data — the same honest `unresolvedDataNeedWarning` signal, now labelled "Create Context").
  - **Build App** is gated on **a specced backlog AND a resolved context** — empty design ⇒ can't Build; an unresolved data need ⇒ can't Build (guiding gate, mirrors the design-before-build gate).
  - **Test & Publish** is blocked until **at least one user story is actually BUILT** — real code committed for it (a story marked `done` by a successful build commit), not merely that the user clicked into Build. Reaching Test/Publish with an empty app is blocked with a friendly reason. (Owner: "you can go to Test and Build without writing a single line of code, which does not make sense.")
- **MCP parity + copy.** The Platform MCP stage descriptions are renumbered/relabelled to the new five governed stages (`lib/software/platform-mcp.ts`, `mcp-stages.ts`) — **tool names are stable** (`create_software`/`design_software`/`build_software`/`verify_software`/`request_deploy`…); only the STAGE labels/descriptions changed. Create Context has no dedicated MCP verb this wave — it is expressed through `design_software`'s `grants` (bind-existing); a fuller `resolve_context` verb is a deliberate follow-up. Tutorial + guide + anchor copy updated (`lib/tutorials/content/software.ts`, `anchors.ts` adds `software.context`, `lib/tabs/guides/software.guide.md`).
- **Deliberately deferred:** generalising **create-new** to the non-dataset kinds (metrics/files/knowledge/connections). Bind-existing already covers them via `SoftwareContextGrants`; datasets get create-new via `DataPlanPanel`. The seam is left clean.

Stage-model tests updated to the new flow (`lib/software/stages-model.test.ts`): empty app can't enter Test & Publish; after one story is built it can; Build gated on design-spec + resolved context.

## [os-ui 0.6.104] — 2026-08-11

Metric tiles are readable again: the tile face no longer shows the domain-namespaced Cube **member** (`<VIEW>.<measure>`, e.g. `AGENTIC_LEADER_Q3_2026__SERVICE_PERFORMANCE.open_cases_count`) — just the clean metric **name** (+ description). The full member and the source dataset moved to the name's hover title for discoverability.

## [os-ui 0.6.103] — 2026-08-11

Three fixes to adding components to a **Big Bet** (the solution-design workspace — an interplay graph of referenced artifacts), all reported by the owner while building one out.

- **Graph nodes now show the artifact NAME, not just the type.** Before, an agent node and a knowledge node looked identical — each showed only its TYPE ("Agent"/"Knowledge"), so you couldn't tell components apart. The interplay canvas (`components/bigbets/InterplayCanvas.tsx`) now renders each node's real **name** (from the bet view's `labels`/`meta` map) as the PRIMARY text, with the type as the glyph + a small caption. A new pure, unit-tested resolver (`resolveNodeLabel` in `lib/bigbets/interplay-layout.ts`) returns the name when known and a short id-tail fallback when not (redaction "Members only" wins), so an unresolved ref is still distinguishable rather than collapsing to its type. On-brand (calm, no purple; truncated to fit the box).
- **"Anchor" → "Business Process"; the anchor links a WORKFLOW; placeholders.** The Anchor concept is renamed to **Business Process** in the Big Bet UI (band label in `interplay-layout.ts` `BAND_LABEL`, the canvas band tag, the wizard step + copy + chip). The rename is **DISPLAY-ONLY** — the load-bearing internal names (`role: 'anchor-workflow'`, `blueprint.anchorWorkflowRefId`, `bandFor`, the `setAnchor`/`set_bet_workflow` surfaces) are unchanged, per the OS scope-vocabulary pattern. Step 1's picker now clearly prompts to **link an existing Workflow** (it was labelled "Attach an existing Knowledge") and deep-links "Create a new Workflow →" to `/workflows`. **Placeholder components** are new: add a named stand-in (`ComponentRef.placeholder` + `placeholderName`, a synthetic `placeholder:*` artifactId, no real artifact) to any wizard step; it renders distinctly in the graph (dashed/faded, a PLACEHOLDER tag) and in the component list; a **"Create real <kind>"** button (`createFromPlaceholder` in `lib/bigbets/store.ts`) scaffolds the real artifact through that tab's OWN governed create flow (reuse, not a fork), **rebinds the ref in place** (the ref id is stable, so interplay edges + the Business-Process anchor survive), and deep-links the user to that tab (prefilled with the name) to finish it. Wired end-to-end for all nine kinds — the rebind is real; the deep-link is the finish hand-off.
- **Software App attachment is enabled.** The picker no longer shows "Software app listing is coming — attach it from its own tab…". The server/MCP always accepted a software id; only the UI listing was missing. Software is now listed in the available-components route (`app/api/big-bets/[id]/components/available/route.ts`) via the tab's own async `listAppsForUser(user)` gate (domain-scoped, same visibility as every other kind — the sync reader seam couldn't wire it because that gate is async, so the already-async route lists it directly), and chosen apps attach exactly like knowledge/agents. Only `connection` remains deferred in the picker.

Unit tests: the node-label resolver, the placeholder→real rebind (edges + anchor survive), the workflow-anchor attach, and the software-app attach path.

## [os-ui 0.6.102] — 2026-08-11

Self-serve go-live for My Software: a **Builder deploying their OWN Personal-tier app now publishes in one action** — `requestDeploy` auto-approves (folds request+approve) instead of opening a review card the builder would then approve themselves, so no separate approval or admin is needed. Still fully security-gated: it only self-serves on a **passing security scan** with **no ungranted-dataset warning** (either falls through to the Builder review card). Shared/Domain/Company tiers keep the review gate, and promotion to a higher tier stays separately role-gated. Also moved the dev-default-secret boot guard from module-load into `instrumentation.register()` (real server start) so it never bakes into a prerendered page.

## [os-ui 0.6.101] — 2026-08-11

Software builder gains an **explicit data-resolution step**: the Design assistant now proposes a **data plan** and each data need is resolved UP FRONT — bind an existing dataset, create a new **empty** one (schema only), or create one with **AI-generated realistic sample rows** — instead of the build discovering the need mid-flight and failing with a cryptic empty commit. (The trigger: a story needed employee data, the app had zero granted datasets, and the build model refused with an empty commit + a generic "commit needs at least one file" — the owner never asked for an "employee dataset", so the need must surface + be resolved during Design, not at build.)

- **The Design assistant proposes a DATA PLAN (`suggestedDatasets`):** a new suggestion field (`lib/software/data-plan.ts` `SuggestedDataset` = `{ name, purpose?, columns: [{name,type}], fill: 'empty'|'dummy', rows? }`) validated in `normalizeAssistantReply` — a real, non-empty column list is REQUIRED; a malformed item is dropped; an unknown `fill` defaults to `empty`. The Design system prompt (`app/api/apps/[id]/assistant/route.ts`) now identifies the app's data ENTITIES from the stories/specs and, per need, PREFERS binding a suitable existing dataset via `suggestedGrants` (never duplicating one) and otherwise proposes a create-new dataset with an inferred schema.
- **Three resolve actions:** (a) **bind existing** stays the existing `suggestedGrants` apply path; (b) **create empty** and (c) **create dummy** go through the new server twin `lib/software/data-plan-server.ts` `resolveDataPlanItem` → REUSES `createDataset` (personal lane) + `landGridAsBronze` (the SAME bronze ingest a file upload uses: CSV → data-runner → `iceberg.personal_<uid>.bronze_<slug>`, bronze stays raw / all_varchar) → then GRANTS the dataset to the app (read-only) so the build sees its schema (the 0.6.97 granted-only context). Create-dummy generates realistic rows via the reasoning model, **bounded** (default 25, cap 100), folded into the ingest grid and **actually persisted** — never fabricated at read time — and the dataset is labelled `[sample data]` so it is never mistaken for production. Materialization fails soft to schema-only (offline / model-down).
- **Self-contained resolution UI (`components/software/DataPlanPanel.tsx`):** a decoupled panel (per-item empty/dummy choice + Create&grant + honest status) mounted into `StageAssistantChat` via a generic `renderDataPlan` render-prop, so a follow-up wave can lift the whole data-resolution surface into its own "Create Context" stage without untangling it from Design.
- **The build gate now reads honestly:** `unresolvedDataNeedWarning` (`data-plan.ts`) detects the no-data case (zero granted datasets AND a story whose text/spec implies a data entity) and injects a loud, NAMED, actionable warning into the build brief up front (`app/api/apps/[id]/chat/route.ts`) — "N stories need data, but no dataset is bound … resolve it in Design, then build" — mirroring the 0.6.97 ungranted-dataset guard (a warning, not a false-positive-prone hard block). The MCP empty-commit message (`lib/software/platform-mcp.ts`) also now points at data-resolution-in-Design instead of only "populate the files array".

## [os-ui 0.6.100] — 2026-08-11

Science launch now shows the **real** publish failure everywhere and the launch assistant is grounded in it — and the actual publish bug is diagnosed as a **cluster serving-runtime misconfiguration**, not os-ui code. (The live trigger: a user launched a model on a small, clean dataset; it got through Training, died at Publishing with a generic "Couldn't finish launching. failed", and the assistant literally said it couldn't see the logs and asked the user to paste the error. Meanwhile the only KServe predictor in the cluster, `sample-sklearn-predictor`, was CrashLoopBackOff-ing with `exec: "--model_name=sample-sklearn": executable file not found in $PATH`.)

- **Real publish root cause = cluster serving runtime, not os-ui (`SCIENCE-KSERVE-FIX.md`):** os-ui builds a correct DECLARATIVE InferenceService (`lib/science/deploy.ts` → `buildInferenceService`: `spec.predictor.model` sklearn + `protocolVersion: v2` + `modelClass: mlserver_sklearn.SKLearnModel`, NO container command) — verified against the chart's own sample. The malformed `--model_name` exec is the signature of KServe falling back to its built-in v1 `sklearnserver` runtime because the intended v2 `kserve-mlserver` `ClusterServingRuntime` (a bootstrap prerequisite — grep confirms NO ServingRuntime ships in this repo) is missing/wrong on the cluster. Documented the exact `kubectl apply` for the runtime + how to Helm-manage/remove the stale `sample-sklearn` demo. os-ui was NOT guess-patched.
- **os-ui now DETECTS + surfaces the crash honestly (`lib/science/deploy.ts`):** `readDeploy` probes the predictor pod (`predictorCrashReason`) and promotes a CrashLoopBackOff to a terminal `failed` even while the ISVC still reports "progressing" (the crash never shows in ISVC conditions). New `isServingRuntimeMisconfigured` / `humanizeDeployReason` / `SERVING_RUNTIME_MISCONFIGURED_MESSAGE` wrap the malformed-command reason in an admin-directed message. The Launch UI (`components/science/builder/LaunchStep.tsx`) replaces the generic "Couldn't finish launching" with a stage-specific header — **"Serving runtime misconfigured — see your platform admin"** for this case — and disables the (pointless) Retry until an admin fixes it.
- **Launch-stage assistant is now grounded in the real launch signals (`lib/science/launch-grounding.ts`, `app/api/science/assistant/route.ts`):** mirroring 0.6.99's Design grounding, `collectLaunchGrounding` gathers THIS model's captured `lastTrainingError`/`lastDeployError`, the last **30** lines of the REAL training run log (the `train` init-container stdout/stderr via a new plain-text `k8sText` reader + `trainingLogs`), and the live KServe status — rendered by `renderLaunchGrounding` (bounded, DLS/edit-scope respected by the route, never fabricated). The launch system prompt now tells the assistant it HAS the logs and must diagnose + suggest one next step (and flag the admin-fix case) instead of asking the user to paste the error. The Launch panel's auto-explain now calls this grounded launch stage (the old `stage:'train'|'deploy'`→`text` call never worked).
- **Tests:** `lib/science/deploy.test.ts` (+6) — the misconfig detector/humanizer, `predictorCrashReason`, and `readDeploy` promoting a crash-looping predictor to `failed` with the admin message while leaving a healthy-progressing ISVC alone; `lib/science/training.test.ts` (+2) — `trainingLogs` returns the pod's train-container tail and is honest (no pod/log/unreachable ⇒ `''`); new `lib/science/launch-grounding.test.ts` (+5) — the grounding carries the real error + log lines, flags the serving-runtime case as an admin fix, and is honest when there are no signals.

## [os-ui 0.6.99] — 2026-08-11

Science Design assistant now grounds in dataset **columns + sample values** (DLS-scoped, validated) so it can recommend target/inputs; the dataset/target/inputs dropdowns are **always visible** with the assistant on top, and an applied suggestion **physically populates them**. (The trigger: the Design assistant was blind while helping you *choose* — it saw the visible dataset list and only the already-selected dataset's column names, never types or actual VALUES, so it couldn't genuinely recommend the right dataset/predictor/inputs before one was picked; and those controls were hidden behind a "pick a dataset yourself" manual toggle.)

- **The assistant can now SEE columns + values (`lib/science/assistant-grounding.ts`):** a new `designGrounding(user, selectedDatasetId)` builds the Design context turn from the caller's REAL, DLS-scoped feed — every visible dataset with its real columns as `name:type` (read AS the caller through the governed `describe`, so masks/view-rights apply), plus a small sample of REAL rows (first `GROUNDING_SAMPLE_ROWS = 5`) of the SELECTED dataset via the SAME governed preview path the Data tab uses (`previewSql` → `queryRun`, so row filters + column masks ride along). Context is bounded: columns for up to `GROUNDING_MAX_DATASETS = 25` datasets (`GROUNDING_MAX_COLS = 40` each, cells clipped), sample VALUES for the selected dataset only — selecting a different one the assistant proposed re-grounds with its values next turn. New `datasetColumnsTyped` / `datasetSample` helpers; nothing is fabricated (unreadable/unbuilt ⇒ honest "no rows/columns yet"). The Design system prompt now tells the assistant it has columns/types/values and should use them to pick the right dataset, target and inputs. The existing server-side `validateDefinition` still refuses a hallucinated dataset/column so no Apply card renders.
- **Always-visible controls, assistant on top, suggestions populate the dropdowns (`components/science/ModelBuilder.tsx`, `NewModel.tsx`):** removed the `manualOpen` gate — the Design stage for a new model now renders the assistant as a calm panel ON TOP, then the dataset / predictor(target) / inputs controls ALWAYS below it. An applied suggestion (`createFromDefinition` → `prefill`) now physically populates ALL THREE: the DATASET selection drives the picker + fires the column fetch (new `selectDataset` with a `keepChoices` path), and the proposed target + inputs land pre-selected — the user SEES the assistant's choice and can tweak anything before creating. Prefill is identity-guarded so a re-render never clobbers subsequent manual edits.
- **Tests:** extended `lib/science/assistant-grounding.test.ts` — `datasetColumnsTyped` returns real columns WITH types and `[]` for a dataset the caller can't see; `datasetSample` returns real rows and `null` (never fabricated) for an invisible dataset; `designGrounding` lists visible datasets with `name:type` and sample VALUES for the selected one, omits values when none selected, and is honest when the caller has no datasets.

## [os-ui 0.6.98] — 2026-08-11

Graceful artifact-lifecycle spine — a lifecycle transition (promote/demote/archive/delete) should WARN before it breaks dependents, and dependents should DEGRADE with an honest message instead of white-screening a tab. (The live trigger: a user demoted a Shared dataset that a metric, a dashboard and an app depended on — Metrics + Dashboards threw client-side exceptions and the app got an opaque Forbidden.)

- **`dependentsOf` — one cross-tab dependency primitive (`lib/core/dependents.ts`):** a server-side, read-only, unscoped walk over the existing reference edges that returns every artifact which would lose access if a given one were demoted/archived/deleted. Edges covered: dataset → dashboards (a panel charts the dataset's metric member), dataset → apps (`isGranted(app.grants,'data',id)`), dataset → agents (per-item `grants.data`), metric → dashboards (a panel uses that metric's member), and knowledge/file/connection → apps + agents via grants. Deduped, fail-soft (unknown id ⇒ empty, never throws), and unit-tested per edge. Client-safe shape + summary in `lib/core/dependents-shared.ts`.
- **Warn-then-ALLOW on every lifecycle transition, wired ONCE:** a new `GET /api/artifacts/{id}/dependents` preflight feeds the ONE shared `ConfirmDialog`, which now renders a direction-aware, NON-BLOCKING line — demote/archive/delete → "Used by N metrics, M dashboards, K apps — this will break their access"; promote/certify → "… will re-point to the promoted copy once it materializes." Because it lives in the shared dialog + the three shared lifecycle controls (`LifecycleActions`, `DemoteButton`, `PromoteButton`), every tab that drives them inherits it; the transition is never gated on the warn.
- **`SourceUnavailable` degradation applied to Metrics + Dashboards:** a new reusable `components/core/SourceUnavailable.tsx` (backed by the pure predicate `lib/core/source-availability.ts`) renders a calm inline "source dataset unavailable — it was demoted to Personal, archived, or deleted" state for the AFFECTED tile only. A dashboard panel whose metric members no longer resolve to a live metric degrades that panel (instead of firing a doomed query / dereffing an undefined metric), and a metric tile whose source dataset fell out of the visible set degrades that tile — the rest of the surface stays live. Belt-and-suspenders with the `app/error.tsx` boundary; the actual derefs are guarded, not just caught.

## [os-ui 0.6.97] — 2026-08-11

App data-access correctness — an OS-built app should only ever reference datasets it can actually reach, and denials should read like a person wrote them.

- **Nav-label humanize (pt1):** PascalCase / ALL-CAPS story-folder names in the app nav are now humanized into readable labels.
- **`os.records.*` auto read+write by default (revocable):** an app now has automatic read AND write to its OWN records store out of the box — `os.records.add/list/get/export` work right after a normal deploy, with no separate write-approval step. The default is enforced in the one write gate (`envelopeAllowsRecordTool`): the app's own record writes (`add_record`/`export_records`) are allowed unless the owner explicitly REVOKES them (`app.recordWritesRevoked`), at which point writes fall back to the Builder-approved deploy envelope (the prior behaviour). This only ever affects the app's OWN records — it never widens access to any dataset/knowledge/file/connection.
- **Friendly, cause-aware grant denials:** a grant denial now NAMES the real artifact instead of showing an opaque id, and distinguishes the two real causes. If the dataset EXISTS but isn't granted → `«Service Centers» (ds_09qqomar3y)` + "grant it in Software → <app> → Context". If the dataset NO LONGER EXISTS (a hard-coded id that was deleted — ungrantable, so "grant it" is wrong) → "references dataset ds_… which no longer exists (it may have been deleted) — rebuild against a current dataset or restore the deleted one." Name resolution is server-side via `getArtifact` and fails soft (never throws).
- **Granted-only dataset references, guarded at commit AND deploy:** the build/design context was already granted-only (the model is only ever shown the schemas/ids of datasets in `app.grants` — added a test that proves an ungranted-but-visible dataset never leaks). New pure, unit-tested helpers (`referencedDatasetIds` / `ungrantedDatasetRefs`, `lib/software/dataset-refs.ts`) scan committed code for `ds_…` references and flag any not in `app.grants.data`. This is surfaced as an unmissable WARNING (not a hard block — the scanner reads code as text, so a hard block risks false positives) in BOTH places: on the commit's audited activity/detail, and on the deploy review card (a deploy that references ungranted/deleted datasets can no longer auto-deploy silently — it re-opens the review gate). The build brief + data-plane contract now state explicitly: only reference dataset ids in the granted-context block; never hard-code a `ds_…` id that isn't granted.

## [os-ui 0.6.96] — 2026-08-10

An OS-built app's OWN write data now persists durably. The app's write door — `os.records.*` (list/get/add/export) — is backed by a new OS-side app-records store, so records survive even though the default app template is a static SPA with no backend of its own (previously the record tools fell back to honestly-labelled demo-seed and nothing persisted). The store reuses the existing OpenSearch durable-mirror pattern (a new `os-app-records` index + in-memory cache with hydrate-on-first-use and fire-and-forget write-through — no new infra), degrading to in-memory when OpenSearch is off. Records are scoped My + Domain (owner sees their own; a same-domain peer sees the app's owning-domain records; other domains see nothing) and are isolated per app. Writes stay envelope-gated in the routes; results are honestly labelled `source: os-records-store`. Both record doors (the app's own by-slug records routes and the agent MCP-tool route) thread the caller identity through so every read/write is scoped to what that user may see. The build guidance now makes it explicit that app-internal/persistent data uses `os.records.*` and that an app must never create OS datasets for its own writes (datasets are read-only).

## [os-ui 0.6.95] — 2026-08-10

Software tab now runs the reasoning model on ALL stages, including Build (code generation). Build was previously pinned to the standard tier, which proved too weak for getting the vendored SDK/UI surface and governance right in one pass — the recurring compile-gate rejections. Build now starts on reasoning (the ci-repair escalation becomes a safety net rather than the norm). An admin per-stage model override is the planned follow-up.

## [os-ui 0.6.94] — 2026-08-10

Build stage de-noise: the primary Build button now stays visible and live as you move between user stories — ticked features win, otherwise it builds the story you clicked (only when that story has a Design spec), instead of greying out after a build clears the checkboxes. The per-step build activity is no longer interleaved in the chat transcript; it lives collapsed under the Build-status block below the button, showing just the latest step as a one-liner and expanding on demand — or automatically when a run actually fails.

## [os-ui 0.6.93] — 2026-08-10

Design assistant: every suggestion card now has a Decline action (not just Add); and proposing/creating epics & stories now includes and persists their features, NFRs, rules and epic requirements in one step (full tree, not just titles); Build stage now shows a bold, clear "stories need features & requirements — add them in Design" callout with a Back-to-Design button instead of confusing small print.

## [os-ui 0.6.92] — 2026-08-10

App-SDK build fix: datasets.query/metrics.query now return a typed QueryResult ({columns, rows, rowCount}) instead of unknown (normalized in the SDK client + vendored types), and the build brief teaches the real Badge `tone` API + query-result usage — killing the recurring TS18046/Badge-variant compile-gate rejections in generated apps.

## [os-ui 0.6.91] — 2026-08-10

Talk-to-Data answers now auto-render an ECharts graph when the result is chartable (Bar/Line/Pie/Table toggle, inline), built only from the returned rows with honest numeric parsing + truncation labeling; table fallback for non-chartable results.

## [os-ui 0.6.90] — 2026-08-10

Software Design-stage UX: guided artifact ladder (Epics→Requirements→Stories→Features/NFRs/Rules) with orientation + progress checklist; never-a-dead-end assistant that proposes the next step (incl. features & requirements, not just stories); roomy auto-growing editors replacing the cramped text boxes.
## [os-ui 0.6.89] — 2026-08-10

Behavior-preserving refactors: hoisted the shared esbuild VFS resolver; lifted fat route handlers (software/apps tool+chat) into lib + unified cleanTurns; repointed metrics/dashboards off data-tab internals via the data barrel. No behavior change.

## [os-ui 0.6.88] — 2026-08-09

Security/governance hardening: agent authz fails closed when OPA unreachable (opaFailOpen-gated like the data spine); SSRF deny for metadata/loopback literals; first-run credential gate on 5 governance routes; boot guard on dev-default secrets in production; server-derived subject for files/retrieve; grants-context fallback + unified honest agent safety-preset copy.

## [os-ui 0.6.87] — 2026-08-08

Codebase cleanup (behavior-preserving): removed 21 verified-dead symbols/files, dropped stray exports, collapsed no-ops, deduped helpers, and corrected stale docs/comments across data/metrics/dashboards/connections/files/knowledge/software/agents/governance/mcp. No behavior change.

## [os-ui 0.6.86] — 2026-08-07

### Changed
- **Docs + MCP truth-sync for 0.6.83–0.6.85:** `build_gold_join` accepts own personal
  datasets, `define_metric` dimensions parity + upsert, guide/tutorials/tab-context updated for
  curated-from-own-data + metric dimensions + dashboards-on-your-metrics.
  - `build_gold_join` (MCP) description + `datasetId` pick guidance now state a join partner is a
    governed asset/product OR your OWN personal (My-tier) dataset built to Silver/Gold — each still
    re-resolved through the canView guard, the CTAS still runs AS you.
  - `define_metric` (MCP) already exposed `dimensions`; its description now documents the
    define-is-an-upsert-by-name semantics (re-defining the same name updates in place) and that
    dimensions persist + rehydrate on edit.
  - Tab-context + guide files (`data`, `metrics`, `dashboards`) reconciled: curated-from-own-data,
    metric dimensions/upsert, and dashboards on your own metrics (My · Domain · Company picker).
  - Hand-authored guide (`docs/Sovereign-Agentic-OS-Guide.md`) Data / Metrics / Dashboards
    sections + Golden path 1 updated; Data / Dashboards tutorials updated for the new journeys.

## [os-ui 0.6.85] — 2026-08-07

### Changed
- **Dashboard panel metric picker — grouped by My / Domain / Company, name-only chips,
  hover details.** The palette of selectable metrics (a panel still charts ONE Cube view) is
  now sliced into **My · Domain · Company** sections using the tier each metric carries
  (threaded through via new pure helpers `groupMetricsByTier` / `metricTierSections` in
  `components/dashboards/shared.ts`; empty tiers render nothing — no bare headers). Each chip
  shows the metric **name only**; the source dataset (friendly `datasetName`, never the raw
  `UPPER_SNAKE` view id), a composite/formula flag, its scope and its description live in a
  **hover + focus popover** with an **"Open in Metrics"** link to `/metrics?focus=<id>`
  (plain CSS hover-card — keyboard accessible, never a browser dialog).
- **Honest picker label.** The misleading `Governed metrics on <RAW_VIEW> — click to chart`
  caption (which showed the raw view identifier and wrongly called My-tier metrics
  "governed") is replaced with a calm **"Charting from _\<friendly dataset name>_ — pick one
  or more metrics (multi-select)"**. Tier is now explicit via the grouping, so "governed" is
  dropped; the view→friendly-name mapping is the new `viewDatasetName` helper. The
  single-view constraint and its empty-state are kept (reworded honestly). Multi-select, the
  single-view narrowing, the group-by/time controls and the preview query path are unchanged
  — this is presentation only.
- **Metrics tab tiles — name-only with dataset on hover.** The tile face drops the muted
  `datasetName` line; the source dataset moves to a hover `title` + `aria-label` on the
  member line, keeping it discoverable without cluttering the card. The bold metric name,
  value and tier/DomainTag badge are unchanged.

## [os-ui 0.6.84] — 2026-08-07

### Fixed
- **BUG A — Metric edit now hydrates its saved dimensions and no longer 409s "already
  defined" on a re-save.** Two coupled defects: (1) the activated slice-by dimensions were
  never persisted onto the `Measure` (`measureFromForm` ignored `form.dimensions`) nor
  rehydrated (`formFromMeasure` hardcoded `dimensions: []`), so re-opening Edit showed no
  dimensions activated; (2) the save path always ran `defineMeasure`, which was create-only
  and rejected an edit re-save of the same (frozen) measure name with `Measure '…' already
  defined` (409). Fix: `Measure` gains an optional `dimensions` (a curation hint, kept off
  `sameMeasure`/convergence); `measureFromForm` persists them and `formFromMeasure`
  re-activates them; `parseMeasure` round-trips the field through the store (serialize
  already dumps the whole measure); and `defineMeasure` is now an UPSERT keyed by the
  measure name — the same name updates in place (preserving the display `label`), a new name
  appends. There is never two same-named measures on one dataset, so this is the correct
  edit-in-place semantic.
- **BUG B — Dashboard "group by" shows dimensions again.** While designing the FIRST panel
  of a new dashboard, the group-by picker was empty. Root cause was NOT the registry (both
  ingested and curated Gold return dimensions correctly): the panel builder bound its
  dimension palette to the dashboard's committed view, which is empty until the first panel
  is added, so `viewMeta` never resolved. Fix: `PanelBuilder` derives an `effectiveView`
  from the selected metric when no view is bound yet, and keys the group-by palette, live
  preview and metric filter off it — the single-view guard still holds once a view binds.
  (A and B did NOT share a root cause.)
- **BUG C — "Suggest quality rules" for curated datasets.** Investigation (systematic
  debugging) found the suggester is layer-agnostic and already proposes the standard
  `not_null`/`unique`/`accepted_values`/`range` rules for a curated Gold-only dataset (it
  profiles whatever built layer `builtLayerFqn` resolves — the composed Gold — exactly like
  an ingested Silver/Gold; verified live in the #236 fix: 300 rows → 9 suggestions, and by
  repro here). "Zero rules" is the honest empty-state when the curated Gold isn't
  built/queryable yet, which is already surfaced with a machine-readable reason. Added a
  regression test pinning curated-Gold-only → standard rule classes so the guarantee can't
  silently regress.
- **BUG D — Metric-tile title is fully visible, bold and prominent.** The tile name used a
  single-line `nowrap` + ellipsis, so a longer metric name clipped out of the tile. It now
  renders at 19px/700, wrapping to a two-line clamp (full text on hover) with the tier badge
  top-aligned — surgical to the metric tile, other artifact tiles keep the shared treatment.

## [os-ui 0.6.83] — 2026-08-07

### Fixed
- **Curated datasets can now be composed from your OWN personal (My-tier) datasets.**
  The Compose / Gold-join source picker (`listJoinable`) previously excluded every
  personal-tier dataset outright (`tier === 'dataset'`), so a participant could not build a
  curated dataset from their own data — they had to promote each source to Domain first.
  Now a personal dataset is reusable **by its owner** (owner-only `canView` already isolates
  it; Shared/Company tiers stay open to all who can view). A new `reuseSourceFqn` resolver
  points a personal source at the owner's personal lane (`personal_<owner>.<layer>_<slug>`)
  instead of the domain schema, so the join hits the real table instead of `TABLE_NOT_FOUND`;
  the build already runs AS the owner when the target is a personal lane. Materialization
  (Silver/Gold built) is still required. Asset/product resolution is byte-identical.

## [os-ui 0.6.82] — 2026-08-06

### Fixed
- **Connections integrity wave 2 — the functional-audit MODERATE/MINOR fixes.** Follow-up
  to 0.6.81's CRITICAL wave; makes the half-wired connector templates actually usable and
  closes the remaining honesty/governance gaps in the Connections tab.
  - **Configurable half-wired templates (M2).** `POST /api/connections` and the MCP
    `create_connection` tool now forward the non-secret config blocks the store already
    supported: Atlassian **account email** (Basic auth cannot authenticate without it),
    OData **OAuth-CC token URL**, the Airflow **auth kind / Basic username / trigger
    allowlist**, and — the big one — the Workday **RaaS report catalog** (each report IS an
    entity, so a Workday connection had no data until now). `ConnectorWizard` renders
    metadata-driven fields per template, including an add/remove **report-list editor** for
    Workday RaaS.
  - **Operational adopt gate (M1).** Adoption no longer hard-requires
    `EXTERNAL_CONNECTORS_ENABLED` — a new `adoptionEnabledFor(template)` gates on
    *(flag OR operational)*, so operational exposures (Salesforce/Kajabi/OData/Workday),
    which are user-facing without the flag, are adoptable, and warehouse adoption still
    requires the flag with an honest reason.
  - **Exposure recompile on domain move (M4).** `moveConnectionsDomain` now recompiles the
    OPA exposure bundle when it moves a warehouse/operational connection, so
    `data.governance.tables` (and the action intersection) re-key under the new domain
    instead of leaving stale old-domain grants.
  - **Egress-request ordering (M5).** The custom-connector builder files the egress request
    *before* the create, so the auto-request fires in exactly the case it exists for (the
    create 403s on the not-yet-allowlisted host); on refusal the user is told to retry after
    approval instead of losing the request.
  - **Honest test-connection (M7).** The warehouse test returns `ok:false` + `untested` when
    the catalog is not queryable or the platform has no safe live probe (config-valid is not
    connectivity-verified); the generic fallback no longer writes `health:healthy` on a mere
    credential-presence + unauthenticated HEAD — it reports `ok:false` + `untested`.
  - **Honest data-usage labeling (M8).** "Use as data source" runs the offline mock (the live
    dlt/Drive sync client is not wired), so the connection record now carries
    `dataUsageMode:'offline-mock'` and the UI badges/panel say "(mock)" — a fabricated count
    is never presented as a real ingest.
  - **Credential rotation (M13).** New `rotate-credential` action + generic Reconnect/Rotate
    affordance: `rotateConnectionCredential` writes a new secret over the same vault ref,
    re-fingerprints, and clears a stale `needs-reconnect` to `untested` — keeping grants +
    exposures (no delete+recreate). Service connections only; Drive/Notion use Connect,
    warehouse re-registers.
  - **MCP lifecycle twins (m3).** `retire_connection` (archive/unarchive/delete),
    `configure_connection` (rename/move/demote/capabilities), and `revoke_action_adoption`
    — the MCP peers of the connection-detail controls, each running the SAME edit-scoped lib
    as the UI.
  - **Minor sweeps.** generic-api/generic-mcp install guides (m2); operational connections
    included in the `catalogRefresh` sweep (m5); `createExposureSet` refuses a non-warehouse/
    non-operational connection (m6); rewrote the stale "three genuinely-wired connectors"
    comments + pruned 74 dead imports in `discovery-connection-tools.ts` (m1); reconciled the
    promote-floor doc drift — the connection Personal→Shared floor is `domain_admin`, the
    security-correct floor the code enforces (m4).

## [os-ui 0.6.81] — 2026-08-06

### Fixed
- **Connections integrity wave — the functional-audit CRITICAL/MAJOR fixes.** Security-
  and honesty-critical corrections to the Connections tab's governed action surface:
  - **Delete/archive full teardown (C1).** Deleting a connection now tears down everything
    it GRANTED before forgetting the record: its exposure sets are revoked + propagated
    (freeze/notify/trace + OPA withdraw), the action adoptions bound to them are revoked,
    and a live-registered warehouse connection has its Trino catalog key + its
    `trino-ext-<catalog>` credential-copy Secret removed and Trino rolled — each outcome
    appended honestly to the delete report (the report previously falsely implied the
    credential copy was purged). Called from both delete paths + the folder-cascade delete.
  - **Labelled offline-mock results + legacy SF preset removed (C2).** Every `executeMock`
    envelope is now stamped `mode:'offline-mock'` + an honest note, carried through the
    tool-result UI and the agent tool-result path. The legacy per-object Salesforce preset
    (`read_account`/`read_opportunity`/`update_opportunity_amount` — the last auto-allowed
    mocked write) is deleted; the entity-generic `sf_*` tools replace it. SAP-OData/OData-V4
    and Workday RaaS reads now run through REAL thin executors; Kajabi `tag_contact` defaults
    Off (no live writer wired).
  - **Inbox approvals execute the held write (C3).** Approving a held `connection_write` in
    Policies & Approvals now EXECUTES it through the governed `approveOnce` path AS the
    approver (profile re-checked server-side, so the payload can't smuggle a wider write) and
    returns the executor's honest `{ok, reason}` — never "applied (mock)".
  - **Cross-domain action adoption fixed (C4).** The four-layer intersection now keys the
    exposure-grant + adoption layers on the CALLER's domains (`e.domains ∩ callerDomains`),
    not the connection's — so a Sales connection exposed to Commerce actually arms a Commerce
    caller (the flagship consent flow was dead). A Sales caller / un-adopted domain is denied.
  - **Slug uniqueness (C5).** Two same-named connections no longer share a slug → principal →
    vault secret name (credential clobber / OPA cross-talk / cross-delete); the record-id
    suffix de-dupes on create.
  - **Archive disables tools (M3); approveOnce handles `sf_*` (M6); action arming only where
    tools exist (M9); action-adoptions route DLS (M10); registry-driven discover (M11); honest
    approval previews (M12).** An archived connection denies every tool call and its exposures
    drop to the OPA floor; approveOnce re-checks `sf_*` via the four-layer intersection; the
    expose panel offers action toggles only for templates with a registered action-tool set;
    the action-adoptions GET is DLS-scoped and verifies the exposure belongs to the connection;
    discover dispatches through the operational registry (SAP/Workday no longer mis-routed to
    Salesforce); and the Write-approval preview shows a REAL read where one exists, else an
    explicit "unavailable" — never a fabricated before-state.

## [os-ui 0.6.79] — 2026-08-06

### Added
- **OKF v0.2 compatibility — Knowledge + Marketplace interchange.** Knowledge artifacts,
  domain operating manuals, and certified Marketplace knowledge products export to and import
  from Open Knowledge Format (OKF v0.2, Apache-2.0; `github.com/GoogleCloudPlatform/knowledge-catalog`).
  Boundary interchange only — the OpenSearch hybrid retrieval engine is untouched.
  - **Export** — an artifact/manual/product becomes an OKF bundle (directory of `.md` + YAML
    frontmatter, spec-correct `index.md`, internal links rewritten relative, zipped). Our five
    kinds ride OKF's open `type` field; owner/domain/tier/workflow structure travels in a
    namespaced `sovereign_os:` extension block; certification maps to `verified` events and tier
    to `status`. Round-trip is lossless for our own artifacts (workflow steps/actors/rules/tacit
    survive). Certified Marketplace products carry a bundle **frozen at certify time**.
  - **Import** — a bundle is validated (the three OKF conformance rules; unknown fields/types are
    accepted per spec, not rejected) then lands as **Personal-tier** artifacts owned by the
    importer, through the normal author→index→publish ladder — never a governance bypass. Foreign
    frontmatter preserved; re-import matches on the `resource` URI to create a version, not a
    duplicate. Extraction is **zip-slip-safe** with size/file-count caps.
  - **Link navigation** — markdown links between Knowledge artifacts resolve to first-class refs
    (`get_knowledge` returns them) so an agent can deterministically walk a certified bundle
    (workflow → rule → term) as the governed alternative to probabilistic retrieval.
  - **MCP twins** — `export_okf_bundle` (writes a Files artifact, returns its ref) and
    `import_okf_bundle`, both OPA-gated as the signed-in user. A vendored Google sample bundle
    imports successfully in CI.

## [os-ui 0.6.80] — 2026-08-05

### Changed
- **Connections tab — visual redesign (presentation-only, zero behavior change).**
  The crown-jewel connectors feature reads like one now: business-power-user first,
  jargon demoted (never deleted). Every action, gate, role floor and flag behaves
  byte-identically — routes, stores and payload shapes are untouched.
  - **Create doors.** The two-path "New connection" chooser (formerly the plain "Door A /
    Door B" cards) is now two generous, distinct choice cards — **Bring a connector**
    (gold cast) and **Wire up your own** (teal cast) — each with a monogram mark, a
    plain-language headline and a one-line business-value subline, real hover/focus
    affordance, and accessible focus rings. Copy killed the techy framing ("Use a
    connector" → "Bring a connector", "Build a custom connector" → "Wire up your own").
  - **Connector gallery as a showcase.** Tiles now lead with a refined **monogram mark**
    (per-service accent hue, consistent geometry — *no trademarked logos*) and the
    connector's business value; protocol/auth detail is demoted to a quiet mono meta line.
    Polished search field, scannable vendor-stack headers (accent bar + count, collapsible),
    a calm "ready" signal, and a density tuned for scanning 30–50 connectors. New shared
    identity vocabulary (`lib/connections/connector-identity.ts`: curated monograms/accents/
    value lines with an honest label-derived + hashed fallback) and a token-driven stylesheet
    (`app/styles/connections.css`, `.conn-*`). The list tiles and the detail header adopt the
    same monogram so the whole tab is one visual voice — still one elevation, no cards-in-cards.
  - **Copy pass.** List lead, tile meta ("personal OAuth" → "signs in as you", "service creds"
    → "service account"), gallery card meta and the wizard endpoint step now read business-first.
    Terminology contracts (My/Domain/Company, Certified, promote/propose, health vocabulary)
    are unchanged.

### Fixed
- **Connector wizard — paste-the-key footgun (live incident).** Adding a connector whose
  endpoint is a known fixed host (Kajabi, GitHub, Slack, …) now **prefills** that endpoint
  from the template's hint (editable) instead of showing an empty box — so a credential can't
  be pasted into the address field. Generic/placeholder templates stay empty as before. Both
  create paths (the wizard and the custom-connector door) now run a **client-side URL-shape
  check** before submit: an obviously-non-URL value is stopped with the plain message *"That
  doesn't look like a URL — did you paste a credential here? The API key goes in the next
  step."* — never shipped to the egress path where the error could echo it back.
  (`lib/connections/connector-identity.ts`, `components/connections/shared.ts`,
  `ConnectorWizard.tsx`, `ConnectionBuilder.tsx`; server-side redaction handled separately.)

## [os-ui 0.6.78] — 2026-08-05

### Changed
- **Docs truth-sync — the guide + tutorials caught up to 0.6.63–0.6.77.** The end-user manual
  (`docs/Sovereign-Agentic-OS-Guide.md`, regenerated to `.pdf` via `scripts/build-docs.sh`) and
  the in-product tutorials now describe what actually shipped, not the pre-redesign product:
  - **Science redesign.** The guide's Science surface is now **Design · Launch · Monitor**
    (was "Define · Train · Deploy · Predict · Monitor"): chat-first, granted-dataset-grounded
    Design; one fused **"Train & launch"**; a Monitor that scores real rows with honest health,
    usage and score-distribution (no fabricated metrics/drift). Honest capability statement
    (classification + regression on CPU; algorithm/metric/split chosen automatically; no
    forecasting/clustering). The Science tutorial is rewritten to the same three-stage journey
    (the stale "model-as-a-service — define · predict · promote" framing removed).
  - **Lakehouse import & exposure.** New guide chapter *Lakehouse — bringing external tables in,
    governed*: the admin **Connect → Snapshot → Organize → Expose** flow (Catalog · Organize ·
    Assign · Review, the four-way taxonomy seed chooser, AI "suggested, not verified") and the
    domain-admin **Adopt** via **＋ New → 🔗 From a connection** (curated Domain-tier, live/sync,
    fail-closed floor, honest frozen-copy revocation, MCP parity). "Pull from a product" is gone
    from the Data narrative (ingest = upload). The Data + Connections tutorials cover the
    "From a connection" adopt path and the expose→adopt journey (honestly flagged where it needs
    an admin-registered warehouse).
  - **Operational systems.** New guide chapter *Operational systems — Salesforce, SAP, Workday as
    a source and a surface*: sync-only expose→adopt, per-entity cursor honesty, and the action
    surface (four-layer fail-closed intersection, two-layer write approvals, service-account
    labels, `OPERATIONAL_ACTIONS_ENABLED` **off by default**; SAP/OData/Workday data-only this
    wave, with their honest v1 caveats).
  - **Apps least-privilege.** The Software chapter now documents the app-origin data plane —
    reads capped at (user ∩ app grants), the honest **Granted context** panel + members directory
    in the Admin section, grant-scoped "ask", the `os.records` write surface, and the **Refresh
    SDK** action.
  - **Simplified domains.** The Science/ML layer is described as a plain per-domain toggle
    (domain templates were retired in 0.6.68 and were never documented, so no stale claim
    remained to remove).

## [os-ui 0.6.77] — 2026-08-05

### Added
- **Operational system connections — Phases 4–6 (final wave)**
  (operational-system-connections.md). SAP (generic OData core), Workday RaaS, and
  the MCP/assistant/quota parity that finishes the operational journey.
  - **Generic OData core** (`lib/connections/odata/`) — a pure, heavily-tested EDMX
    `$metadata` parser (V2 + V4: entity sets, entity types, properties with
    name/type/nullable/keys, and SAP annotations `sap:label`/`sap:creatable`/
    `sap:updatable`/`sap:pageable` where present; nav properties, complex/enum types,
    functions and non-Nullable facets deliberately ignored — a catalog reader, not a
    full CSDL); V2/V4 dialect objects (`$inlinecount=allpages`/`__next` vs
    `$count=true`/`@odata.nextLink`, date literals); a server-only client (Basic
    communication-user or OAuth2 client-credentials, `fetchMetadata`, dialect-honoring
    `pullPage`, all through `fetchWithBackoff`); and a page-streaming slice runner that
    lands to `/ingest-rows` with timestamp-cursor support ONLY where a change-timestamp
    property is detected in `$metadata` (never guessed), else full-refresh-only.
  - **Two OData templates** — branded `sap-odata` (S/4HANA Cloud communication
    arrangement; honest v1 caveat: cloud-reachable only, on-prem behind the SAP Cloud
    Connector NOT supported) and unbranded `odata-v4` (Dynamics 365 / Business
    Central) — both registered in the operational registry (discover from `$metadata`
    with `sap:label` labels, cursorFor from detection), with a real `$metadata`
    health probe, install guides, and egress-allowlist hosts. NO action tools this
    wave (SAP actions are a later decision).
  - **Workday RaaS** (`lib/connections/workday-raas.ts` + `workday-raas` template) —
    reports-as-entities (the admin registers report URLs; there is no cheap global
    describe, said plainly), fields inferred from a sampled first page and labeled
    "inferred from a sample", record counts omitted; full-refresh-only by default with
    an optional incremental window on an admin-configured report date prompt; ISU Basic
    auth. Install guide states the SOAP WWS punt (true incremental = v2) plainly.
  - **MCP action-adoption parity** — `adopt_entity_actions { exposureId, entities[] }`
    + `list_adoptable_actions` (domain_admin; thin delegates over `action-adoptions.ts`,
    governance re-resolved server-side); exposure CRUD tools (`create_exposure_set` /
    `update_exposure_set`) gain the `actions` arg validated exactly like the routes
    (write actions trigger the same `exposure_action_enable` approval).
  - **ExposeChat** grounding gains operational-source + action-scope + cursor honesty,
    a new starter ("Expose Accounts and Opportunities to Commerce, with read actions
    for agents"), and exposure cards may carry `actions` (validated server-side; write
    actions render with "requires admin approval to enable").
  - **Salesforce quota surfacing** — a `/limits` (DailyApiRequests) pre-flight in the
    sync path: near quota, the run skips honestly ("throttled — resuming next window")
    with the real numbers in the Developer view and the cursor unadvanced — never a
    hard 429 mid-slice. Nil-safe: absent `/limits` data changes nothing.

## [os-ui 0.6.76] — 2026-08-05

### Added
- **Operational system connections — Phase 3, the action surface**
  (operational-system-connections.md). Salesforce operational connections gain
  real, entity-generic action tools behind a four-layer fail-closed intersection,
  two-layer write approvals, and domain action adoption — all inert behind
  `OPERATIONAL_ACTIONS_ENABLED` (default OFF, nil-safe).
  - **Entity-generic Salesforce tools** (`lib/connections/salesforce-tools.ts`)
    replace the hardcoded per-object preset: `sf_get_record` /
    `sf_search` (Read; `sf_search` bounded to LIMIT ≤ 200 with a `truncated`
    flag), `sf_create_record` / `sf_update_record` (Write-approval; bounded
    variant via the connection's `argConstraints`), `sf_delete_record` (Blocked).
    SOQL is built server-side from validated parts only (`buildSearchSoql` +
    `safeSObjectName` + record-id validation) — raw user input is never
    interpolated into SOQL (single-quoted, escaped, control-char-stripped).
  - **Real executor** in `CONNECTION_EXECUTORS['salesforce-api']` (was the
    `executeMock` gap): never throws (`{ ok:false, reason }`), secret injected
    server-side, `fetchWithBackoff` for honest 429/503, and every result envelope
    carries the service-account identity label ("as the integration account —
    records it cannot see are absent").
  - **The four-layer intersection**, recomputed FRESH per call (no cache outlives
    a revoke): capability profile ∩ non-revoked exposure actions (write needs
    admin approval) ∩ non-revoked domain adoption ∩ agent/app grant. No exposure /
    no adoption / flag off ⇒ the tool is invisible AND uncallable (fail closed).
  - **Two-layer write approval.** Enable-time: create/update on an exposure's
    `actions` enqueue an admin `exposure_action_enable` approval; write scopes stay
    compiled-out (`writeApproved`) until approved; read/search activate
    immediately; a broadening edit re-triggers approval. Runtime: writes flow
    through the existing held-with-preview `Write-approval` gate.
  - **Domain action adoption** (`lib/connections/action-adoptions.ts`,
    `os-action-adoptions` mirror + `POST /api/connections/[id]/action-adoptions`):
    a `domain_admin` adopts an exposure's entity actions into their domain — the
    consent step that keeps an exposure from silently arming another domain's
    agents; audit `entity_actions_adopted`; soft revoke kills the tools at once.
  - **UI**: the Expose "Assign" stage gains a collapsed "Agent actions (optional)"
    section (per-entity read/search/create/update, all off by default; Developer
    shows the compiled tool names); the Review impact card states the action grant
    plainly; the Adopt panel gains an "Adopt actions" affordance; agent run results
    render the service-account label.

## [os-ui 0.6.75] — 2026-08-05

### Added
- **Operational system connections — Phases 0–2** (operational-system-connections.md):
  operational (Salesforce/Kajabi) API connections become a snapshot/expose/adopt data source
  alongside warehouses.
  - **Registries (Phase 0, no behavior change).** New `lib/connections/operational-registry.ts`
    (with pure, client-safe `operational-platform.ts` + `operational-cursor.ts`) replaces the
    two hardcoded seams: the `liveApiPlatform` `salesforce|kajabi` switch in
    `sync-run-server.ts` (now `platformForTemplate` + `pullOperationalSlice`) and the
    warehouse-only discovery in `buildCatalogSnapshot` (now dispatched per template). Existing
    warehouse/Salesforce/Kajabi syncs + snapshots stay byte-identical.
  - **Salesforce entity catalog (Phase 1).** A `salesforce-api` connection gets a real catalog
    snapshot through the registry (honest "snapshot from <takenAt>"; unreachable never
    fabricated). The `describe` route dispatches per template — Salesforce returns
    `{name, type, label}` per field (business label alongside the API name); a new on-demand
    `count` route surfaces a REAL `SELECT COUNT()` only on row expand (absent, never estimated).
    Browse rows carry a cursor-honesty chip ("Incremental (SystemModstamp)" / "Full refresh
    only") derived from the registry, never guessed. Smart-seed already defaults to Starter for
    a single-schema source.
  - **Operational expose + adopt (Phase 2).** `exposed-tables.ts` widens past warehouse to
    operational templates (`catalog:null`, `operational` flag, per-entity cursor honesty); an
    operational exposure is forced to sync and an explicit `live` is refused ("Operational
    sources sync; there is no live mode"). The staged ExposePanel + adopt dialog work for a
    `salesforce-api` connection with Sync locked on; adopt records `connected.source` with the
    platform pseudo-catalog (byte-consistent with the snapshot + api-batch sync source) and
    locks cursor options to what the registry says the entity supports (full-refresh-only
    entities refuse an incremental mode honestly; merge is unavailable). Landing/schedule/
    quarantine/freshness/revocation reuse the existing sync engine verbatim.

## [os-ui 0.6.74] — 2026-08-05

### Added
- **Lakehouse finale — Expose Phase C+D + lakehouse Phase 4** (lakehouse-expose-experience.md,
  lakehouse-import-exposure.md): the AI assistant across the Expose flow, MCP parity for the
  whole expose/adopt journey, and the shared classified folder tree on the adopt side.
  - **ExposeChat** (`components/connections/expose/ExposeChat.tsx`) — ONE persistent, governed,
    multi-turn assistant mounted across all four Expose stages (Catalog · Organize · Assign ·
    Review), following the ScienceChat `.sac-*` pattern. Its one-turn route
    (`app/api/connections/[id]/expose-assistant`, on the shared model — honest 503/402
    passthrough, admin-gated like the mutations) grounds each turn in the REAL snapshot summary
    (schema/table counts, takenAt, drift), the classification state (category counts +
    lastRunDetail), the current selection, the REAL domain list, and the existing exposure sets.
    Suggestion cards are VALIDATED SERVER-SIDE before an Apply renders: `classify` runs the
    classifier; `selection {tables[]}` merges real tables into the selection Set and jumps to
    Organize; `exposure {name, domains[], mode, tier, tables[]}` prefills Assign and jumps to
    Review — the admin still clicks Create. A hallucinated table/domain is refused with the
    honest reason and no card (only the prose stands). Starters: "Organize this catalog with
    AI", "Expose everything in Customer and Orders to Commerce as gold, live", "What changed
    since the last snapshot?".
  - **MCP parity** (`lib/mcp/exposure-write-tools.ts`) — the expose/adopt journey through the
    front door, each tool a thin adapter over the EXACT lib the UI calls: exposure CRUD
    (`list_exposure_sets`, `create_exposure_set`, `update_exposure_set`, `revoke_exposure_set`
    — admin); catalog (`get_catalog_snapshot`, `refresh_connection_catalog` — admin,
    `get_catalog_classification`, `classify_catalog` — admin, returning honest counts +
    lastRunDetail); adopt (`list_exposed_tables` — domain-scoped read, `adopt_exposed_table` —
    roleAtLeast domain_admin, live and sync). `get_dataset` gains a `connected` block (mode,
    tier, status, source, real freshness — null for live, last successful sync landing else).
    `import_warehouse_table` stays; its description now points at expose→adopt.
  - **Shared seams (front-door invariant)** — the revoke propagation (recompile OPA → freeze
    bound datasets → tear down each sync CronJob → notify each owner → trace per dataset) is
    factored into `lib/connections/exposure-propagation.ts` and the adopt validation/creation
    into `lib/data/adopt-connected.ts`, so the UI routes (`/exposures/[exposureId]` DELETE/PATCH,
    `/api/data/adopt`) and the MCP tools run byte-identical logic instead of duplicating it.
  - **Adopt browser shares the classified tree** — `AdoptConnectionPanel` now mounts the shared
    `CatalogBrowser` with `readOnlyCategories` + the classification GET, so a domain admin sees
    the same AI folders/labels as the platform admin (corrections stay admin-side). All adopt
    behaviour (gating, sync config, required description) is unchanged.
- **Docs truth-sync** — `lib/tabs/connections.context.md` + `connections.guide.md` document the
  full journey (connect → snapshot → organize → expose per domain → adopt → live/sync → honest
  revocation); `lib/tabs/data.context.md` documents the from-a-connection ingestion path
  (pull-from-product retired); `lib/mcp/prompts.ts` points the connect pathway at expose→adopt.

## [os-ui 0.6.73] — 2026-08-05

### Added
- **Lakehouse Expose experience — Phase B** (lakehouse-expose-experience.md): AI catalog
  classification + the Organize category tree. The Organize stage now groups the same
  selection by an admin-owned folder taxonomy the AI fills — never a fabricated placement.
  - **Taxonomy seed chooser** (owner-designed) — on first entering Organize, a "How should
    folders be organized?" chooser with four sources: **mirror the source structure** (folders
    from the snapshot's schemas), **mirror the OS domains** (folders from the tenant's real
    non-archived domains), **starter set** (the 10 categories), or **empty** (admin builds
    folders, AI classifies only into them). Smart default: ≥3 meaningfully-named source schemas
    → pre-select "source", else "starter". Invariants regardless of seed: taxonomy stays
    admin-extensible (add/rename via a taxonomy PATCH); the AI only ever places into the CURRENT
    taxonomy (never invents a folder); a human move is stored as an override that permanently
    wins; Unsorted always exists.
  - **Classification engine** (`lib/connections/warehouse/catalog-classification.ts`) — Pass 1
    names-only, batched 100 tables/call at concurrency 2, run standard-first with one reasoning
    escalation per malformed batch (`completeWithEscalation`; models via the role resolver,
    never hardcoded). A validator drops hallucinated table keys (counted), degrades unknown
    category ids to Unsorted (never invented), and rejects out-of-range confidence; a table no
    batch answered is retried once, then lands in Unsorted `not-classified`. Pass 2 (capped 50
    lazy column DESCRIBEs + one enrichment call) re-places sub-threshold tables (threshold 0.7).
    `run-new` classifies only added/missing tables; overrides are never touched by any run.
  - **Honest degradation** — a 503/402/gateway failure stops the run and is reported in the
    run detail ("132 classified, 12 unsorted, 3 of 8 batches escalated, stopped early after 144
    of 200 (Cost cap reached)"); the Organize UI falls back to the schema view with a plain
    notice and never blocks exposure. Every AI placement carries an "AI" chip + hover-why; a
    moved table shows no chip (a human fact). Header: "Organized by AI — suggested, not verified".
  - **`GET/POST/PATCH /api/connections/[id]/classification`** — merged read (override ?? AI ??
    Unsorted) under the same visibility gate as the snapshot route; POST actions
    `run | run-new | override | seed` and the taxonomy PATCH are admin-only and audit-traced
    (`catalog_classified`). The run executes server-side; progress is the polled run detail.
  - **Organize category tree** — one folder level, count-sorted with Unsorted last, tri-state
    folder checkboxes feeding the shared selection Set, per-row "⋯ → Move to" and bulk
    "Move N selected to", search matching names + folder names + why text, and Simple/Developer
    (Developer surfaces confidence, model id, and re-run controls).

## [os-ui 0.6.72] — 2026-08-05

### Added
- **Lakehouse Expose experience — Phase A** (lakehouse-expose-experience.md). The admin-only
  Expose surface on a warehouse connection is now a staged flow on the OS-wide StageShell:
  **Catalog → Organize → Assign → Review**. The exposure-set list stays the landing
  collection above the rail — New enters at Catalog, Edit loads the set and enters at Review
  (all gated stages reachable to walk back), Revoke keeps its confirm. Selection is one
  `Set<'schema.table'>` shared across Catalog + Organize with a persistent "N tables selected"
  badge in the rail aside.
  - **Shared `CatalogBrowser`** — one browse component (schema mode fully implemented:
    schema-grouped, tri-state schema checkboxes, instant client-side search over ≤ ~1k rows;
    category mode falls back to schema grouping with a quiet "AI organization arrives with the
    next release" note in Phase A). Row click expands → **lazy governed column DESCRIBE** with
    honest loading/error states (an unreachable catalog shows the real error — never fabricated
    columns).
  - **`GET /api/connections/[id]/describe`** — wraps the governed `describeTable` (same
    auth/visibility gate as the sibling snapshot route). `describeTable` now returns Trino's
    per-column **Comment** additively (empty when the metastore carries none) for the Phase-B
    classifier.
  - Catalog stage: snapshot health line, Refresh / "Take a snapshot", a drift chip that filters
    to added/removed tables, honest refreshing/unreachable/empty states. Assign stage: name
    auto-suggested from the selection (editable), domain chips, Live/Sync (default Live), tier,
    note — Simple hides cron with a one-line hourly note; Developer shows cron + full-refresh.
    Review stage: a human-impact card, a grouped read-only list, drift warnings for selected
    tables removed since the last snapshot, and (Developer) the compiled governance preview.
  - No AI in this phase (Organize's AI classification + the ExposeChat assistant ship in
    Phases B–C).
## [os-ui 0.6.71] — 2026-08-05

### Added
- **Adopt "From a connection" — Sync mode** (lakehouse import & exposure, Phase 3).
  Sync-mode exposures are now adoptable: scheduled incremental replication of an exposed
  table into the adopting domain's schema at the curated tier
  (`iceberg.<domain>.<tier>_<slug>`), running as the domain principal (entitled by the
  Trino-OPA write floor). The proven sync engine — watermark-before-write, `_batch_id`
  idempotency, quarantine, Iceberg maintenance — is retargeted verbatim from the personal
  bronze lane to the domain copy; the tier version lights (earned) only after the first
  successful landing verifies. Preview / profile / DQ / Talk / metrics read the local copy
  through the one FQN seam with no special-casing.
- **Metrics on synced copies.** The Phase 2 metric-source exclusion now applies only to
  LIVE connected datasets; a synced copy with a built Gold defines metrics like any native
  gold dataset (Cube handover via the normal governed registration path).
- **Adopt dialog sync setup.** When the exposure is sync-mode, the adopt dialog shows sync
  configuration prefilled from the exposure's `syncDefaults` (mode, cursor, schedule) in the
  SyncPanel vocabulary — Simple keeps it minimal (defaults + schedule), Developer exposes
  the full config. Full-refresh of a large table is warned honestly (15 s governed-statement
  ceiling) and steered to a cursor.
- **Source stage for synced datasets.** The connected Source card gains a Sync face:
  mode badge, freshness = last successful sync run (real, from sync-runs), next-run schedule,
  run-history summary, and drift flags — with the SyncPanel available to adjust cadence /
  "Sync now".

### Changed
- **Frozen-copy revocation.** Revoking an exposure now freezes bound SYNC datasets instead
  of blanking them: sync is disabled, the per-dataset CronJob is removed
  (`reconcileSyncCron(id, null)`), but the last-landed copy is KEPT (sovereign data) and
  stays fully queryable — the Source stage banners "copy frozen as of <last successful run>".
  Live datasets keep the Phase 2 behavior (no data shown until re-adopted).

## [os-ui 0.6.70] — 2026-08-05

### Added
- **Adopt "From a connection" — Live/federated datasets** (lakehouse import & exposure,
  Phase 2). A domain admin can now adopt a table a platform admin exposed to their
  domain into a governed dataset. `+ New dataset` gains a third card ("From a
  connection", `components/data/AdoptConnectionPanel.tsx`) — visible only when
  `EXTERNAL_CONNECTORS_ENABLED` and the caller is `roleAtLeast domain_admin` and a table
  is actually exposed. A new server helper (`lib/connections/exposed-tables.ts`) resolves
  the exposures whose domains intersect the caller's, grouped connection → exposure set,
  served by `GET /api/data/exposed-tables`; adoption (`POST /api/data/adopt`) re-resolves
  governance server-side, requires a short description, and creates the dataset at
  **Domain tier** with `origin:'connected'`.
- **Connected datasets read live through one FQN seam.** The `connected` block on the
  dataset schema (`{ connectionId, exposureId, source:{catalog,schema,table}, mode, tier,
  status }`, byte-stable/back-compat) drives `versionTarget`/`builtLayerFqn`: a live
  connected dataset resolves to the verbatim `<catalog>.<schema>.<table>` read as the
  viewer's domain principal (never a personal lane); only `versions[tier].built` is true
  and bronze never exists. Preview/profile/DQ/Talk/`query_data` inherit through that seam.
- **Source stage** (`components/data/ConnectedSourcePanel.tsx`) replaces Ingest/Refine for
  connected datasets in `DataBuilder`: connection link, source FQN, Live/tier badges,
  snapshot freshness ("snapshot from <takenAt>"), drift flag, and the honest guardrail
  notes (preview LIMIT; profile sampled).
- **Honest sampling labels.** A live profile computes stats/top-values over a bounded
  sample subquery (`lib/data/profile.ts sampledSource`) and the payload is labeled
  "sampled, approximate — computed on ~N rows"; executable DQ on a live table now asks for
  explicit confirmation and recommends a synced copy.
- **Revocation & drift propagate honestly.** Revoking an exposure flips every bound
  dataset to `connected.status='source-revoked'` (no data shown, preview/Talk disabled with
  an explicit banner), notifies each owner, and traces `dataset_source_revoked`; a catalog
  snapshot that removes a bound table flags the dataset `drifted` and notifies its owner.
- **Metrics are excluded on live connected datasets** (v1): `metricSqlReady` and the metric
  source picker steer to "define metrics on a synced copy".

## [os-ui 0.6.69] — 2026-08-05

### Changed
- **Data ingestion is upload-only** (lakehouse import & exposure, Phase 0). Retired
  the Data tab's "Pull from a product" free-SQL Trino extract from the Ingestion
  stage (`components/data/BronzePanel.tsx`) and its tutorial copy
  (`lib/tutorials/content/data.ts`): the section now only uploads a file, and the
  guidance says external lakehouse data arrives governed, via a connection. The
  governed `pull-extract` server action (`/api/data/sandbox`) is unchanged and stays
  for Developer/personal-lane use.

### Added
- **Exposure sets + catalog snapshot + fail-closed external-catalog policy floor**
  (lakehouse import & exposure, Phase 1 — security-critical, shipped as one unit).
  - **Fail-closed floor** (`charts/sovereign-agentic-os/policies/trino.rego`): a table
    in a NON-internal catalog (not `iceberg`/`system`) with no `data.governance.tables`
    entry now reads zero rows for everyone and cannot be written — closing the gap
    where a live-registered external warehouse catalog was readable by every
    authenticated principal. Additive; iceberg/internal access unchanged. Rego-bundle
    tests in `tests/policies/trino_test.rego`.
  - **Exposure sets** (`lib/connections/exposures.ts`): admin-only CRUD
    (`roleAtLeast 'admin'`), persisted via the registry mirror (`os-exposures`),
    audit-traced (`exposure_set_created/updated/revoked`). Each non-revoked set
    compiles to a `data.governance.tables` shared-with entry per table
    (`compileExposures` in `lib/data/policy/compiler.ts`), pushed per-key to OPA
    (`lib/connections/exposure-policy.ts`) so it is additive to dataset governance and
    durable across a pod roll; create/update/revoke recompile immediately.
  - **Catalog snapshot** (`lib/connections/warehouse/catalog-snapshot.ts`): per-connection
    cached listing built by looping the governed `discoverWarehouse`
    (`SHOW SCHEMAS` + per-schema `SHOW TABLES`) as the connection's domain; columns
    served lazily via a governed `DESCRIBE`; consecutive-snapshot drift diff; honest
    `live`/`stale`/`unreachable` status; never fabricated freshness.
  - **API + UI**: `GET/POST /api/connections/[id]/exposures`, `PATCH/DELETE
    …/exposures/[exposureId]`, `GET/POST …/snapshot`, and a service
    `POST /api/connections/catalog-refresh` sweep. Admin-only Expose section on the
    warehouse connection detail (`components/connections/ExposePanel.tsx`): snapshot
    browser (search, group-by-schema, multi-select, select-whole-schema, Refresh) +
    exposure form (name, domains, mode Live/Sync, tier silver/gold, note) + existing
    sets with Edit/Revoke and a Developer view of the compiled governance entries.
  - **Chart**: optional `connections.catalogRefresh` CronJob
    (`templates/connections/catalog-refresh-cronjob.yaml`) — nil-safe under
    `--reuse-values`, default OFF.

## [os-ui 0.6.68] — 2026-08-05

### Removed
- **Domain templates.** Dropped the create-domain template dropdown
  (Blank / Analytics / Data Science / Big Data) and all its plumbing: the
  `DomainTemplate` type + `TEMPLATES` array, the `template` provenance field on
  the `Domain` type, and the `template` param on `createDomain` /
  `hydrateDomains` and the `POST /api/platform-admin/domains` route
  (`lib/platform-admin/domains.ts`, `app/(govern)/platform/domains/page.tsx`,
  `app/api/platform-admin/domains/route.ts`). The concept was dead — a template
  only ever preset one flag (`layers.ml`), which is already an independent
  per-domain Science-layer toggle. A new domain now starts with the Science
  layer off; enable it per domain in Admin → Domains as before. The per-domain
  Science gate (`layers.ml`, `requiresLayer: 'ml'`, policy-compiler `ml` grant)
  is unchanged. Legacy persisted domain records that still carry `template` load
  silently — the stale field is ignored, never migrated.

## [os-ui 0.6.67] — 2026-08-05

### Added
- **Science Phase D — MCP parity for the full model journey.** Three new governed write tools
  (`lib/mcp/science-write-tools.ts`, `minRole: 'creator'`, same edit-scope + Langfuse tracing as
  every sibling write tool) let an external agent carry a model from data to live predictions
  WITHOUT the UI: `create_model { name, goal?, dataset, target, features?, taskType? }` applies the
  Simple defaults and VALIDATES the dataset/target/features against the caller's real, RLS-scoped
  data (a hallucinated dataset/column is refused by name via `validateDefinition`, never invented);
  `train_model { model }` is the fused "Train & launch" (submits training, auto-deploys on success)
  returning a run handle + the read→train→publish `LaunchStatus`; `get_model_status { model }` is
  the poll that ADVANCES the same state machine the UI does (training→trained→deploying→deployed),
  returning the phase, a plain-language reason and the real trained metric once produced. Honest:
  all 404 when `ml.enabled=false`; a metric is stated only once a run actually produced it; an
  unreachable cluster is a real error, never a fake success.

### Changed
- **Richer `get_model` card** (MCP): now includes `buildState`, real `usage` (count/denied/
  lastCalledAt), `lastErrors` (training/deploy), and the headline metric NAME + value (auc/rmse,
  never a mislabeled AUC) — previously omitted.
- **Science guide + context truth-sync** (`lib/tabs/guides/science.guide.md`,
  `lib/tabs/science.context.md`, `lib/mcp/prompts.ts`): rewritten from score-and-wire only to the
  full Simple-first journey (goal → create_model → train_model → get_model_status → science_predict
  → promote), with the honest capability statement (classification + regression on CPU; algorithm,
  metric and split chosen automatically; no forecasting/clustering).
- **Shared MLflow metric reader** (`readMlflowMetric` extracted to `lib/science/training.ts`): the
  train route and the new MCP status poll now read the real trained metric through ONE function, so
  both front doors record the same honest (or honestly-untracked) value.

### Monitoring
- No new Monitoring wiring: model health is ALREADY surfaced there via the real `model_train` /
  `model_deploy` / `predict` Langfuse traces the science paths emit (which `list_runs` /
  `get_run_trace` read). The Monitoring overview spine reads traces, not the `ModelUsage` histogram,
  so feeding that histogram in would be a new signal source rather than a thin, real fit — skipped.

## [os-ui 0.6.66] — 2026-08-05

### Changed
- **Science Phases B+C — Design·Launch·Monitor Simple UI + a persistent, grounded assistant.**
  The Science tab's 5-stage builder (Define·Train·Deploy·Predict·Monitor) collapses to three
  plain-language stages a business user reads: **Design** (a prompt-first chat is the primary
  surface; the manual form — dataset browser + target/features as COLUMN PICKERS from the real
  dataset profile — is progressive disclosure; the free-text FQN override / algorithm / metric /
  split are gone from Simple, and forecast/clustering are dropped), **Launch** (one "Train &
  launch" button rendering the fused `LaunchStatus` timeline verbatim; the real trained metric is
  phrased in business language — auc → "ranked positives above negatives NN%", rmse → "typical
  error ±NN" — computed only from the real value and hidden when absent; `deploy_failed` retries
  the deploy route; the plain-language failure explanation auto-fetches), and **Monitor** (a
  governed-preview ROW PICKER to try the model on a real example → plain verdict; live health;
  the real `ModelUsage` count/denied/last-called + a score-distribution chart from `buckets`
  (honest empty state when nothing has been scored; no fabricated drift badges); Govern
  unchanged). Developer mode re-exposes everything that exists today (algorithm/metric/split, the
  raw feature-vector predict + JSON + traceId, job/ISVC/MLflow handles, the spec+policy JSON).
- **AI-first Science assistant.** ONE persistent, governed, multi-turn chat (`ScienceChat`)
  replaces the five one-shot StageAssistant buttons, mounted across all three stages. Each turn
  is grounded in the model's real state, the caller's VISIBLE datasets + the selected dataset's
  real column profile, and the honest capability statement. Structured **one-click Apply**
  suggestion cards (Design → create a draft; Launch → start training & launch; Monitor → score a
  real example) — the assistant only proposes; every mutation runs through the existing governed
  routes on explicit click. A Design suggestion naming a dataset/column is VALIDATED server-side
  against the real feed (`validateDefinition`) and refused-with-reason if hallucinated, so no
  Apply card can reference a dataset/column the user can't see or that doesn't exist. Honest
  503/402 surfacing preserved. Removed the Science DevConsole's Featureform tile (not wired) and
  the "model-as-a-service" jargon crumb.
- **`parseJsonReply` fix for ALL stage assistants.** `lib/assistant/stage-route.ts`'s
  `parseStageJson` now delegates to the tolerant `parseJsonReply` (object stages) and a new
  `extractJsonArray`/`parseJsonArrayReply` (array stages), so a reasoning model that wraps its
  JSON in preamble prose or a ```json fence still yields structured suggestions instead of an
  empty result across Data · Metrics · Dashboards · Science · Software. The object/array shape
  guard contract is unchanged.

### Removed
- **The inert `monitored` build state.** Dropped the `monitored` `ModelBuildState` union member
  (types + UI mirror) and every `=== 'monitored'` comparison (`computeLaunchStatus`, the stages,
  the predict/launch surfaces) — `deployed` is terminal-live and monitoring rides on the deployed
  model. Deleted the old `builder/TrainStep`, `builder/DeployStep` (absorbed by `LaunchStep`) and
  the one-shot `StageAssistant` (replaced by `ScienceChat`).

## [os-ui 0.6.65] — 2026-08-05

### Changed
- **Science Phase A — fused "Train & launch" orchestration (server).** On a successful
  training run the train poll route now auto-submits the deploy (`trained → deploying`),
  so "Train & launch" is ONE action (auto-deploy is the Simple default). The deploy poll
  carries `deploying → deployed` honestly. Both train and deploy routes expose ONE coherent
  `launch` status a timeline renders: ordered steps (reading data → training → publishing),
  each with a coarse `state` plus the real underlying `detail` (job name / ISVC phase+reason)
  for the Developer view (`computeLaunchStatus`, `LaunchStatus`/`LaunchStep` in
  `lib/science/types.ts`). The standalone two-step Deploy route + `deploy_failed` retry path
  are unchanged. If the cluster refuses the fused deploy submit, training's success stands and
  the model rests at `trained` with the deploy error recorded — never a faked deploy.
- **Science Simple-mode server defaults + honest algorithm refusal.** `algorithm`,
  `optimizeMetric` and `trainTestSplit` are now OPTIONAL in the create/spec input
  (`ModelSpecInput`); when omitted the server fills task defaults (classification: the real
  default learner + auc; regression: linear/rmse; split 0.8) via `normalizeSpec`. An algorithm
  the runtime cannot actually train is REFUSED (400) naming the supported set — fixing the old
  lie where typing "xgboost" silently trained logistic.
- **Metric-name-correct model versions.** `ModelVersion` now carries `metric` + `metricName`
  (e.g. `rmse 12.3`), so a regression version is no longer mislabeled "AUC". The old `auc`
  field is retained as a deprecated back-compat mirror of the value (Phase B removes it).

### Added
- **Real per-model prediction usage.** `servePredict` records usage on EVERY predict (allow
  AND deny): `count`, `denied`, `lastCalledAt`, and a day×band score histogram (score deciles
  for classification, coarse value bands for regression) — enough for a
  score-distribution-over-time chart later. Persisted on the model registry record through the
  existing durable mirror; exposed on each model in `GET /api/science/model`. Cheap and real,
  no new infra (`recordUsage`, `ModelUsage`).

### Removed
- **Science fabrications removed (honesty).** Deleted the churn SEED model that planted invented
  facts a fresh tenant never earned (`auc 0.871`, `runId 'mlf-run-2a9c'`, `kserveService
  'churn_model'`) — fresh tenants start EMPTY; existing persisted seed records are left alone
  (no migration). Removed `monitoringAdapter.triggerRetrain()` (it fabricated a
  `dagster-retrain-<ts>` runId without ever calling Dagster) and the `op:'retrain'` route path
  (now an honest 410 "not wired"). Removed the placeholder `drift()`/`DriftPoint`/`driftSeed`
  plumbing and the dead `drift` payload on the model GET (no UI consumed it; the Monitor stage
  already renders an honest "not yet monitored" placeholder from `model.metrics`). Removed the
  orphan `lib/science/agent-control.ts` (exported but unconsumed) + its barrel export + tests.
  Gutted the dead-in-Science `featuresAdapter` to an honest `probe(): false` stub (Featureform
  is not wired — training reads Gold through Trino; the DevConsole tile is Phase B's deletion).

## [os-ui 0.6.64] — 2026-08-05

### Security
- **Grant-scoped "ask your data" for app origins (replaces the 0.6.63 blanket deny).**
  0.6.63 denied the free-form NL→SQL surface (`/api/data/ask`) to any app origin outright,
  because it scoped to every dataset the user could see with no way to cap it. It now
  NARROWS the askable set to (user access ∩ the app's `grants.data` ids) instead: the same
  filtered list is used for BOTH the model's prompt context AND — since the only tables the
  model is shown are the ones it can target — the executable SQL scope. An app origin with
  ZERO dataset grants gets an honest 403 ("no dataset grants — grant one in the OS Software
  tab → <app> → Context"); an unknown slug fails closed (empty grant set → the same 403);
  non-app (OS UI) requests are completely unchanged (`appSlugFromRequest` → null, no I/O).
  This fixes the live incident where a Software-tab BUILD-generated app Search page hit the
  deny when querying its single granted dataset via the ask surface.

### Changed
- **BUILD assistant grounded in granted-dataset schemas + a spec-vs-schema rule.** The
  build directive already injects each granted dataset's REAL columns via the grants-context
  block; 0.6.64 adds explicit SDK ground rules to the data-plane contract: the dataset schema
  is AUTHORITATIVE over story-spec field names (do NOT invent `status`/`tenant`/`SKU` fields
  the schema lacks — build with the real columns and note the gap); read granted datasets via
  `os.datasets.query('<id>', { limit })` (returns `{ columns, rows }` where rows are ARRAYS in
  column order — zip before use); `os.datasets.query(id, { nl })` is scoped to THIS app's
  granted datasets only; and the app can only reach artifacts in its grants (never list the
  user's full catalog). This closes the other half of the incident, where the generated page
  re-invented columns the dataset (`northpeak-products`) does not have because the spec text
  mentioned them.

## [os-ui 0.6.63] — 2026-08-04

### Security
- **Least-privilege data plane for app origins (governed reads).** Generated apps run
  under the user's ambient `soa_session`, so an app could read ANY dataset / knowledge /
  file / metric the USER can see — regardless of what the app was granted. A new helper
  (`lib/software/app-origin.ts`) attributes a request to an app by its `Origin`/`Referer`
  (`<slug>.<domain>.<appsBaseDomain>`, reusing the SAME `isAllowedAppOrigin` source of
  truth as CORS) — and, for the same-origin runtime serve mode, by the
  `/api/apps/runtime/<slug>` referer path. When a governed read comes from an app origin
  it is capped at (user access ∩ app grants):
  - list routes (`/api/data/datasets`, `/api/metrics`, `/api/knowledge/docs`,
    `/api/files`) FILTER to the app's granted ids (the `total` count follows suit);
  - single-artifact routes (`/api/data/datasets/[id]`, `…/preview`,
    `/api/metrics/explore`, `/api/files/[id]`) return **403** with an honest, actionable
    reason naming the app + artifact and pointing at the Software tab grant flow;
  - the free-form NL→SQL surface (`/api/data/ask`) spans every dataset the user can see
    with no dataset-id to scope it, so it is **denied outright for app origins** (the
    simplest safe behavior) — apps query a specific granted dataset via
    `os.datasets.query` instead;
  - an unknown slug from an app origin fails **closed** (denied). Requests with NO app
    origin (the OS UI itself) are COMPLETELY unaffected — the helper does no I/O on the
    non-app path.

### Fixed
- **Honest app "Granted context".** The scaffold surfaced `os.context()`, whose SDK
  composed from `/api/context/available` — which returns everything the SIGNED-IN USER
  can see, not what the APP was granted; labelling that "Granted context" was a lie. New
  app-scoped route `GET /api/apps/by-slug/{slug}/context` returns ONLY the app's actual
  grants (`app.grants`) resolved to display names from the same canView/RLS-scoped stores
  the grant picker uses (an artifact that no longer resolves is kept honestly as
  `name: id`, never dropped). The vendored SDK's `context()` now hits this endpoint when
  an `appSlug` is set (the scaffold sets it), and keeps its legacy five-feed behavior when
  it is not (the OS UI). The `OsClient` interface is unchanged (its closed-interface
  regression stays green).
- **Scaffold nginx cache bug — stale bundle after every deploy.** The Vite scaffold's
  `nginx.conf` set no cache headers, so browsers heuristically cached `index.html` and
  users kept running an old bundle after a deploy. It now sends `Cache-Control: no-cache`
  for `/index.html` (via the `= /index.html` location the SPA `try_files` redirects into)
  and `public, max-age=31536000, immutable` for the content-hashed `/assets/`.

### Changed
- **Granted context moved from Overview → Admin (scaffold).** The starter Overview page
  is now a plain honest landing (app name + the OS-delegated signed-in user); the
  app-scoped "Granted context" panel now lives in the Admin section below "App members"
  (zero grants → "No context granted yet — grant datasets, knowledge or metrics to this
  app in the OS Software tab.").
- **"Refresh SDK" action in the Software tab.** The `POST /api/apps/{id}/refresh-sdk`
  route (re-vendors `@sovereign-os/app-sdk` into an existing app) had no UI. A small
  owner/in-domain-admin "Refresh SDK" button now sits in the app-detail header with honest
  result feedback (re-vendored / no-op for a non-frontend template / gate rejection).

## [os-ui 0.6.62] — 2026-08-04

### Added
- **Generated-app WRITE SDK — `os.records.*` (the bridge, not an invention).**
  The vendored app SDK (`lib/app-sdk`) was read-only, so the build assistant kept
  hallucinating `os.datasets.update` / `os.files.create` — methods that never
  existed. It now has the real write door: `os.records.list/get/add/export`, the
  SECOND door onto the SAME governed store the app's MCP tools already reach.
  New governed routes `GET/POST /api/apps/by-slug/{slug}/records`,
  `GET …/records/{id}`, `POST …/records/export` run AS the signed-in user, gated on
  (a) the app's visibility/entry rule (404 when not visible) and (b) the app's
  Builder-APPROVED deploy envelope's `writeTools` (403 with an honest, governance-
  naming reason when a write is not approved; reads are always-on). Both the MCP
  tool route and these routes call ONE shared executor (`executeAppTool`,
  `app-records.ts`) — one store, two doors. Datasets/metrics/knowledge/files stay
  read-only; the `OsClient` interface is closed, so a hallucinated `os.datasets.update`
  is a TS2339 the compile gate catches. Existing apps pick up the new SDK via
  `refreshVendoredSdk` (`POST /api/apps/{id}/refresh-sdk`) or the next re-scaffold;
  new scaffolds get it automatically. The BUILD directive now names the true surface.

### Fixed
- **The compile gate no longer fails OPEN on a missing esbuild wasm.** The
  `esbuild-wasm` binary is loaded at runtime (never require()'d), so standalone
  packaging dropped it — the bundle pass threw and the WHOLE gate skipped
  ("gate error — skipped, fail-open") on real commits, letting bad trees through.
  The image now ships `esbuild.wasm`; when it is ever missing again, the
  authoritative **tsc** pass STILL gates (catching hallucinated members / import
  depth) and only the bundle net is skipped, honestly ("bundle check skipped —
  asset missing"), instead of the whole gate failing open.

## [os-ui 0.6.61] — 2026-08-04

### Added
- **Direct build service + digest-pinned runners (redesign Phase B).** The
  serving image comes off the Forgejo-Actions critical path. After a gated live
  commit, os-ui submits an in-cluster **Kaniko** `batch/v1` Job (daemonless —
  no DIND, passes the apps namespace's `baseline` PSS) that builds the app's
  committed Dockerfile straight from its Forgejo git tree at the exact commit
  SHA (Kaniko's native git context — no tarball, no ConfigMap size limit),
  pushes an immutable `:sha12` tag to the in-cluster registry, and writes the
  pushed **digest** to the pod's termination message, where os-ui captures it
  with plain pod reads. The runner Deployment then serves that app
  **digest-pinned**: a new digest IS the pod-template change, so Kubernetes
  rolls honestly — the `deployed-at` roll-on-same-tag hack and the
  `imagePullPolicy: Always` reliance are deleted for pinned images (`:latest`
  fallback keeps both, unchanged). The pipeline's `harbor` (image-build) stage
  now narrates WHICH system built, truthfully: "OS build service" submit /
  build / digest-pin notes vs the Forgejo-Actions notes, and
  `get_software_status` reports `builtBy` + an `osBuildNote`. Feature-flagged
  end-to-end: chart `softwareBuild.enabled` grants the build-Job RBAC
  (namespaced batch Jobs + pod/log reads, nil-safe under `--reuse-values`) and
  sets `SOFTWARE_BUILD_SERVICE`; when OFF — or when the submit hits missing
  RBAC/namespace — the pipeline says so specifically and Forgejo Actions keeps
  building exactly as before. `ci.yml` stays in every scaffold as the
  export/CI-confirmation path (demoted, not deleted), and the Phase C repair
  loop keeps riding its unchanged Actions detection.

### Fixed
- **The compile gate no longer false-rejects in production.** The deployed
  standalone image was missing the TypeScript lib .d.ts files and @types/react
  (never require()'d, so packaging dropped them) — every tree looked like
  hundreds of errors and GOOD commits were rejected ("342 compile errors" on a
  one-page change). The image now ships the type assets, and the gate
  self-checks its environment first — if the assets ever go missing again it
  skips honestly ("compile check skipped, CI will verify") instead of
  fabricating diagnostics.

### Added
- **Runtime serving (beta, redesign Phase D — opt-in per app).** Flip
  "Runtime serving" on a Vite-shaped app and the OS serves it directly from
  the committed tree in a sandboxed, strict-CSP iframe — no image build, no
  CI, no pod. Only compile-green trees serve; a red tree shows its
  diagnostics honestly. The status card says "OS runtime serving — no image
  build required" with image stages marked n/a. Image serving stays the
  default.

## [os-ui 0.6.60] — 2026-08-03

### Added
- **Bounded CI auto-repair (redesign Phase C).** The compile gate (Phase A)
  stops compile errors pre-commit, but a build can still go red in CI for a
  build-env-only reason (a missing asset, a dependency that won't install, an
  imported-repo dep the gate honestly skips). Those failures used to just sit
  there — honest but inert. Now, when the pipeline records a FAILED run, the OS
  fetches the failing run's log tail (timestamps + docker layer noise stripped,
  error-dense tail capped) plus the failing commit's changed-file list, and
  opens exactly ONE bounded REPAIR build turn (reasoning model) instructed to
  fix ONLY what the log names, then commit — the compile gate still applies and
  the commit is prefixed `repair(ci):`. Bounds are strict: at most one
  auto-repair per failed run, and if the repaired commit fails CI again it does
  NOT loop — the surface says so plainly ("auto-repair attempted, CI still
  failing — needs a human/build turn"). Every surface labels the spend
  honestly ("auto-repair turn (reasoning model)"); an app-level opt-out
  (default on) turns it off. Detection rides the existing status refresh (any
  app view) plus a best-effort in-process one-shot check ~2.5 min after a build
  commit — no cron, so a pod restart simply defers to the next on-load refresh.

## [os-ui 0.6.59] — 2026-08-03

### Added
- **Verify-before-commit (redesign Phase A).** Every build commit is compiled
  IN-PROCESS before anything is written: TypeScript against the real vendored
  @sovereign-os/ui + app-sdk types, then an esbuild bundle pass — ~0.4-0.7s.
  A red check rejects the commit with exact file:line diagnostics fed back
  into the same build turn (and counts toward the bounded reasoning
  escalation). Non-compiling app code can no longer be committed, from the UI
  or MCP. CI becomes confirmation, not discovery.
- **App membership (least-privilege).** The generated app's Admin page listed
  the entire domain directory as if it belonged to the app. Apps now carry
  explicit membership: the creator is the sole implicit admin; app admins add
  users by name (admin | member) through a governed route. Entry to deployed
  apps remains domain-wide by design — now stated honestly.

## [os-ui 0.6.58] — 2026-08-03

### Fixed
- **"Repository missing" banner clears after a recovery.** The pipeline's
  forgejo flag downgraded honestly on a 404 but nothing upgraded it back when
  the repo answered again — Publish kept claiming the repo was missing while
  commits, CI and the live app were all green. The status refresh now flips
  the flag symmetrically.

## [os-ui 0.6.57] — 2026-08-03

### Added
- **Suggested quality checks arrive documented.** Accepting an AI-suggested
  rule persists a plain-language description derived deterministically from
  the profile evidence ("Every row must have a value in <col> — the profile
  found no missing values."). No model call, no extra step; the ✨ describe
  stage remains for custom rules.
- **Datasets document themselves after ingestion.** On the first successful
  Bronze, an AI draft (grounded in the real landed schema + preview) fills the
  EMPTY description and column notes in the background — never overwriting
  human words, marked "✨ AI-drafted from the data — review to confirm" until
  a human save clears it; an unreachable model skips silently.

### Fixed
- **Heal adopts orphaned repositories.** When a repo's files exist on
  Forgejo's disk but its database record is gone (disk/DB desync), Heal now
  ADOPTS the repo — preserving every commit — instead of failing to create
  over the existing files; re-scaffold only when truly absent; specific
  errors for credential or unadoptable states. Auto-heal-on-commit and the
  durable file mirror inherit this.

### Changed
- **Build progress lives under the button.** The live stepper (Plan →
  Generate → Commit → Preview), current-step line and STOP moved to a fixed
  panel under the Build button — no longer scrolling away with the chat; the
  transcript keeps the messages, plan and activity feed.

## [os-ui 0.6.56] — 2026-08-03

### Added
- **Context grants are now real.** Granting data, knowledge, files, metrics or
  connections to a software app finally does what the panel implies: the
  Design assistant and every Build agent receive a "Granted context" block
  with the ACTUAL content — dataset schemas and measures, knowledge text,
  file bodies, metric definitions, connection descriptors (never secrets) —
  resolved as you, DLS-scoped, token-budgeted with loud truncation, and the
  directive to build against the real names instead of inventing fields. At
  deploy, grants compile into the app's OPA tool access (read-only data-plane
  tools added to the template baseline; recompiled the moment grants change;
  fail-closed with no grants).

### Fixed
- **App source code is now durably mirrored — a lost repo is fully recoverable.**
  Previously an app's file tree lived only in Forgejo plus an in-process
  `globalThis` snapshot that died on every pod restart; the app record stored
  file NAMES only, so a vanished repo meant unrecoverable source (two built
  stories were lost live on northpeak-products). Every verified commit now
  write-throughs the app's FULL current tree (path + content) to a durable
  OpenSearch mirror (`os-app-files`, one doc per app), on the SAME best-effort
  mirror infrastructure the app record uses. The offline `read_app_files` tree,
  the deploy security scan's offline fallback, the instant preview and
  `healAppRepo`'s restore source all hydrate from this mirror, so a pod restart
  no longer loses the tree. `healAppRepo` now restores every mirrored file on top
  of the scaffold — a lost repo comes back with its real code, even after the
  process that built it is gone. Legacy apps with no mirror doc are lazily
  backfilled from the next successful live-tree read or commit; an app whose repo
  AND mirror are both gone stays honestly template-only (no fabrication). Respects
  the honest-commit contract: a rejected commit persists no mirror doc.

## [os-ui 0.6.55] — 2026-08-03

### Fixed
- **A commit into a vanished repository heals itself.** Per-file write failures
  are now classified (sha-conflict / unreachable / backend); only when the
  whole changeset failed on plain backend errors is the repo probed — a
  repo-level 404 triggers one audited re-provision (full scaffold incl. the CI
  workflow, even with an empty snapshot) and one retry. Sha conflicts and
  outages can never be papered over by a heal. Errors now name the cause per
  file instead of a bare FAILED list.
- **"Heal repository" button** on the Publish surface when the pipeline
  reports the repo missing — the manual fallback for the same governed heal.

## [os-ui 0.6.54] — 2026-08-03

### Fixed
- **Story "built" status is now EARNED, never self-reported.** A story flips to
  done only on an app with real committed code; a backend-rejected commit
  throws instead of phantom-persisting; a reconcile demotes existing
  phantom-built stories to their true state on load. The disabled Test button
  was the honest signal all along — the badges now match it.
- **Build turns can no longer end as an apology essay.** A file-less commit
  gets a corrective error carrying the exact call template; the BUILD directive
  shows the commit signature and forbids the "here's a plan you can copy"
  wrap-up — if the agent cannot commit, the turn fails plainly with Retry.

### Added
- **Bounded reasoning escalation in Build.** If the standard model keeps
  shape-erroring on tools or exhausts its step budget, the turn retries ONCE
  on the reasoning model — labelled honestly in the activity feed, never
  silent, never on the happy path.

## [os-ui 0.6.53] — 2026-08-03

### Fixed
- **Orphaned deploy-approval cards self-clear.** "Approve & go live" on a card
  whose app no longer exists (deleted/re-created across sessions) returned a
  bare "App not found" — it now answers with an actionable message and retires
  the stale card and its governance approval.
- **Pipeline status can't claim "ok" on a missing repo.** A 404 repo downgrades
  both the Forgejo and Actions stages to failing (the note said 404 while the
  stage stayed green).

### Added
- **Repo heal + delete guard.** `POST /api/apps/[id]/deploy?action=heal-repo`
  re-provisions a vanished Forgejo repo from scaffold + snapshot (edit-gated,
  audited, idempotent); repo deletion now refuses to remove a repo that is
  still the home of another active app record.

## [os-ui 0.6.52] — 2026-08-03

### Fixed
- **Orphaned app runners self-heal.** If `deployApp` ran while the cluster was
  transiently unreachable, the app stayed image-built + approved but WITHOUT a
  runner forever ("runner unreachable"). The status reconcile now re-applies
  the deployment idempotently when the runner is absent and the cluster is
  reachable — never touching a running/deploying/failed runner, and never
  "healing" what is actually offline.

## [os-ui 0.6.51] — 2026-08-03

### Fixed
- **Build-stage tool ergonomics (three live failures, one root class).**
  (1) `commit({})` no longer answers "App not found": the run's app id is now
  BOUND server-side into every build tool call (empty → filled, mismatched →
  rejected loudly), and a commit without files gets a corrective error the
  agent can act on. Cross-replica ruled out (single replica + durable-mirror
  re-hydration). (2) `read_app_files` on a directory returns the directory
  listing (files + subdirs) instead of a dead-end rejection; empty path lists
  the root. (3) The app's Repo link is now always built from the external
  Forgejo URL — the API's `html_url` carried the cluster-internal host, which
  404s in a browser; persisted apps heal on load. The repos were always there.
- **Publish surface says why there is no app link.** The "open app" link is
  gated on a served preview; when the app's image/runner isn't serving yet the
  surface now states that honestly instead of showing nothing.

## [os-ui 0.6.50] — 2026-08-03

### Changed
- **Creating a software app shows honest progress.** The create form now mounts
  the core BusyProgress the moment you click — one live step naming the real
  work (Forgejo repo provisioning, scaffold seeding, MCP profile compile) with
  an elapsed counter — instead of a silently disabled button. The request stays
  a single round-trip, so no fabricated checkmarks; streamed per-file
  milestones would need an SSE create route (noted, not done).

## [os-ui 0.6.49] — 2026-08-03

### Added
- **Demote everywhere.** Metrics, Dashboards and Science models gained the way
  back down the governance ladder (every other tab already had it): "Unshare"
  on Domain artifacts (owner / in-domain Domain admin) and "Revoke from
  Company" on certified ones (Admin). A metric shares its tier with its
  dataset, so demoting a metric moves the dataset and every metric on it — the
  confirm dialog says so explicitly.
- **Metric creation type chooser.** ＋ Metric first asks "Simple metric or
  Complex metric?" on the same two-card picker the Data tab uses. The complex
  path is a first-class formula editor: the dataset's existing metrics as
  clickable [name] chips, live validation, honest empty state. The formula
  option left the aggregation dropdown (it was buried third and undiscoverable).
- **Dashboard panels expand.** Every panel opens full-screen (title or ⤢) —
  the chart large, and below it the same rows as a table with ⬇ CSV. The table
  appears only for graph panels; a table panel renders once, large.
- **Notification bell.** In-app notifications now have a real surface: a bell
  with an unread badge in the sidebar foot, newest-first panel, mark-read.
  This is the single delivery surface for metric alerts, DQ alerts and
  scheduled reports.

### Changed
- **Alerts and scheduled reports deliver in-app only.** Email and Slack options
  removed — Slack never had a delivery path (the checkbox was fiction) and
  email silently depended on a mailer. Legacy rules/configs coerce safely.
  "Trigger a governed agent on breach" renamed to "Trigger an Agent".
- **Talk-to always on top of View, never in Edit.** Metric View's duplicate
  Talk-to removed; every context-tab View leads with its Talk-to; Edit keeps
  only stage-assist AI.
- **Lifecycle from View.** Promote/Demote/Archive/Version history are reachable
  from an artifact's View (like Knowledge) — Data no longer hides them in Edit.
- **Context tabs de-cluttered.** ~40 explanatory paragraphs removed and ~40
  compressed to one clause across Data, Metrics, Files, Knowledge and
  Connections; headings normalized to short sentence-case.

### Fixed
- **Raw Trino errors translated.** "Cannot apply operator: varchar * integer"
  now reads "This calculation mixes text and numbers — cast the column or fix
  its type in Transformation", raw error behind Show details; wired at every
  Data-tab query-error site. Derived fields state "Numeric columns only" upfront.
- **Curated quality suggestions: silence explained.** The DQ pipeline was
  correct (live repro produced 9 suggestions on the curated dataset) — but a
  failed/unbuilt Gold returned an empty list with the reason swallowed. The
  route now reports why and the Checks section says it honestly.
- **Outdated metric hint corrected.** A metric serves from any dataset with
  built Gold — even personal, no promotion needed; the old "promote to Shared
  first" hint misdescribed the system.

## [os-ui 0.6.48] — 2026-08-02

### Added
- **Metric descriptions.** Every metric can carry a plain-language "what does
  this metric mean?" sentence — written right under the name when creating,
  proposed by ✨ Suggest-with-AI, editable any time, shown as the lead line in
  the metric's View and as a quiet line on its tile.
- **Human-readable data-quality rule descriptions.** Each rule has an editable
  description; one "✨ Describe checks with AI" drafts descriptions for every
  rule missing one (always a draft you review — never auto-saved). The View
  quality scorecard leads with them.
- **Dataset demote is back**: "Demote to My" on Domain datasets (edit-scoped)
  and "Demote to Domain" on certified products (admin) — with confirmation;
  the store's protection gates (named grants, domain imports) still apply.

### Changed
- **Dataset detail's technical strip moved to a bottom "About this dataset"
  footer** — owner, ids, table name, and status chips; the top keeps just the
  name, tier badge and the ✎ Edit dataset button.
- **Tile polish**: metric names truncate before the domain/tier badges;
  the dataset select-checkbox no longer overlays the title.

### Fixed
- **Composite metrics no longer lose their formula on reload** — the source
  formula now round-trips through the store (the Edit box re-hydrated empty
  before; the compiled SQL was never affected).

## [os-ui 0.6.47] — 2026-08-02

### Changed
- **Dataset Edit speaks plain language: Ingestion → Documentation →
  Transformation → Checks** (curated: Composition → Documentation → Checks),
  each section closing with its own action — Save Data, Save Documentation,
  Save Transformations, Save Data Quality Checks, Save Composition. No
  Bronze/Silver/Gold words in Edit; no layer previews or stats (View owns
  those); no "Continue to …" remnants. Lineage moves to the Developer view.
  Keep-columns + derived fields live only in curated Composition; legacy
  datasets with stored joins keep their join editor.
- **Gold materializes automatically for ingested datasets** — after every
  successful ingest or transformation build, the governed pass-through runs
  behind the scenes ("…served for metrics automatically"); the manual button
  is gone. Failures surface loudly.
- **Checks unifies Default checks** (freshness/volume/schema monitors) **and
  Custom checks** (authored rules + AI suggest + Run) in one section.
- **Opening a file is a full-page reading surface** — the half-screen overlay
  with its own scrollbar is gone; long text flows with the page (CSV keeps
  horizontal scroll only). Knowledge and Connections verified already correct.
- **Tile lists group by kind**: "Ingested Data" / "Curated Data" and
  "Simple Metrics" / "Complex Metrics" (headers only when both kinds exist).
- **Nav order**: Context = Data, Metrics, Files, Knowledge, Connections;
  Build = Agents, Dashboards, Software, Science, Console.
- **MCP guides, tutorials and the user guide are truth-synced** to the whole
  0.6.40→0.6.47 redesign — golden paths describe ingested-vs-curated with
  auto-gold, tutorials anchor only to UI that exists, the guide's journeys
  use the same vocabulary as the screens.

## [os-ui 0.6.46] — 2026-08-02

### Changed
- **Dataset View reads in usage order: Talk to Data → data preview →
  statistics → data quality → configuration.** The Talk box drops its example
  chips; the bronze·silver·gold layer toggle moves into the preview heading
  (Gold default).
- **The data-quality section is a scorecard**: pass-rate hero + colored bar +
  one bordered card per rule with ✓/✗ and real violation counts — unrun rules
  show as unrun, never as passing.
- **Dataset View header is calm: one big "✎ Edit dataset" button.** The
  promote/certify, archive and version-history controls move to the EDIT
  header — governance itself is unchanged, it just lives where changing
  things is the point.
- **The dataset header chip "not published" is renamed "not certified"** — it
  reports certification (the Company-tier trust badge), not whether the data
  is built or shared; the tooltip now says so.

## [os-ui 0.6.45] — 2026-08-02

### Changed
- **Dataset Edit is calm: layer previews are opt-in.** The Bronze/Silver/Gold
  statistics and previews no longer render inline in Edit — each stage shows a
  "👁 Preview …" button that fetches the governed rows on demand.
- **Dataset View shows Gold by default** (the highest built layer) with a
  bronze · silver · gold toggle at the top of the data preview; only built
  layers are offered.

### Fixed
- **Domain datasets/metrics no longer appear under "My folders".** The folder
  tree renders any item without an explicit scope under BOTH roots; Data and
  Metrics were the last two tabs passing unpinned items (the same leak fixed
  for the other tabs in 0.6.40). Every item is now pinned to its own root.

## [os-ui 0.6.44] — 2026-08-02

### Changed
- **Every context tab now speaks ONE artifact language: create with a type →
  land in Edit; tiles in folders; click a tile → View; ✎ Edit to change.**
  Metrics and Dashboards already worked this way — Knowledge, Files,
  Connections and Data now join them.
- **Knowledge**: ＋ New offers *General knowledge* (opens the markdown editor)
  or *Workflow* (routes to the Business Processes editor). A tile opens the
  RENDERED markdown in View; ✎ Edit (edit-scope gated) opens the editor.
  Promote/demote, Move and lifecycle live in the detail header.
- **Files**: ＋ New offers *Upload a file* or *New note (markdown)*. A tile
  opens the inline preview (text/markdown/CSV/media rendered; honest
  "no inline preview" + Download for binaries); ✎ Edit gives a real text
  editor for text files (saving a proper new version) or Replace/rename/move
  for binaries.
- **Connections**: ＋ New offers the two doors — *Use a connector* (the
  grouped, searchable template gallery) or *Build a custom connector*. A tile
  opens View: live health, Test connection, what it connects to and the
  capabilities it exposes; ✎ Edit opens configuration (secrets stay
  write-only).
- **Data — the ingested vs curated split lands.** An INGESTED dataset's Edit
  is the full journey in one surface: ingest → clean into Silver → bring to
  Gold as a single-table projection (columns + derived fields) → quality
  rules — the "Join to" section is gone; combining datasets is now
  exclusively a curated-dataset capability. A CURATED dataset's Edit picks an
  EXPLICIT base dataset and composes: joins, kept/renamed columns, derived
  fields, then documentation and quality. Both open in View (talk ·
  statistics · preview · quality). Legacy datasets with stored joins keep
  their join editor — nothing breaks. The staged walk retires for Data.

### Fixed
- **File text edits no longer leave stale bytes behind.** Editing a text file
  previously updated the reader but left `/raw` and `/download` serving the
  old content; a version rewrite now keeps bytes, extracted text and the
  search index consistent.

## [os-ui 0.6.43] — 2026-08-02

### Changed
- **Curated datasets walk their own path: Compose (Gold) · Document · Validate ·
  View.** A dataset born curated (composed from existing governed datasets) no
  longer shows the Ingest stage or the Silver cleaning tooling — there is
  nothing to ingest, and cleaning belongs to the source datasets. It opens
  straight in Compose (the join builder, now billed as the curated build
  itself), then Document (describe the composed output — still required for
  promotion), quality checks, View. Ingested datasets keep the full 5-stage
  medallion path unchanged.
- **Composite metrics are findable.** *Formula — combine other metrics* moves
  up to third in the aggregation dropdown, and the metric-name step carries a
  one-line signpost to it.

### Added
- **Derived fields in the Gold builder.** Define new row-level columns computed
  from the joined data — `margin = price − cost`, `total = price × quantity`
  (column-op-column or column-op-constant; division is null-safe). Compiled
  through the same guarded SQL compiler as everything else (no free-text SQL),
  persisted with the dataset spec, re-editable on reopen, and the new columns
  flow into the metric builder and dashboard palettes automatically.
- **Transparency badges on tiles**: curated datasets show a quiet *curated*
  badge; composite metrics show *formula* instead of the opaque "number" type.

## [os-ui 0.6.42] — 2026-08-02

### Added
- **Viewer-side time drilling.** Any panel that trends over time gets a quiet
  day · week · month · quarter · year switcher in its header — drill the time
  hierarchy up and down without editing the dashboard; every re-query runs
  under your row-level security.
- **Panel sizes.** Each panel can be ⅓, ½ or full width (12-column grid) —
  a KPI tile can sit beside a full-width trend, the Power BI/Tableau layout
  feel without a drag canvas. Dashboards saved before this keep their layout
  until a panel size is touched.
- **Default filters that survive reload.** Saving a dashboard with active
  filter chips persists them as its defaults; View opens with them applied.
- **Filter chips in the Metrics explorer** (same vocabulary as dashboards) and
  an **"Open in Metrics ↗"** link from the drill drawer.
- **Live formula validation.** The composite-metric editor validates as you
  type: position-anchored errors inline, resolved `[metric] ✓` chips when
  valid. The server stays authoritative.
- **⬇ CSV on every table panel** — downloads exactly the rendered rows (your
  governed, row-level-secured result), including the drill drawer's table.
- **BusyProgress — the OS-wide progress surface for long saves.** The ~30 s
  metric save and the dashboard save now show the shared progress bar with a
  plain-language sentence naming what the server is doing and a live elapsed
  counter — never a silently disabled button, never fabricated step progress.

### Changed
- **Viz dropdown order: pie · bar · table first.**
- **Panel queries are resilient**: a panel's measures now query the governed
  engine in parallel, and a query that exceeds 30 s shows an honest
  "engine may be busy — Retry" state instead of an infinite spinner (never a
  stale or mock fallback).

### Removed
- **Connected tools (dashboards View) and Connect Power BI (metric View)** are
  unmounted until each connection is verified working; the components stay in
  the tree for one-line restoration.

### Fixed
- **Talk-to-Data cited datasets from every domain while one domain was
  active.** Its dataset enumeration applied only the entitlement gate (which
  the owner passes for their other domains' datasets, and certified products
  pass tenant-wide); it now applies the same active-domain narrowing as the
  catalog and JOIN picker, with regression tests across all three tiers.

## [os-ui 0.6.41] — 2026-08-02

### Added
- **Cross-filtering (the Power BI page interaction).** Clicking a bar, pie
  slice or table row filters the WHOLE dashboard: a chip bar appears above the
  grid (`region = DE ×`) and every panel re-queries with the filter pushed into
  its governed SQL `WHERE` — same viewer identity, same row-level security.
  One value per member (slicer behavior); click the same value again to clear;
  `▸` on a chip opens the drill drawer for that slice; a KPI click opens its
  breakdown directly.
- **Metrics ⇄ Dashboards are one system now.** Every panel's measure label
  links to the metric's definition (`/metrics?focus=`), and a metric's View
  gains **"On dashboards"** — tiles of every visible dashboard charting this
  metric's view, plus **＋ Add to a dashboard**, which opens the builder with
  the metric pre-selected. Dashboards now supports the `?focus=<id>` deep-link.

### Fixed
- **Two panels charting the same metrics DIFFERENT ways no longer silently
  collapse into one on save.** The panel identity key now includes dimensions,
  time grain and filters — "revenue by region" and "revenue by product" are
  two panels, as designed.
- **The dashboard's live/mock badge is honest about mixed states.** It now
  aggregates every panel's resolution mode and shows a loud
  `mixed · N live / M mock` instead of whichever panel happened to resolve last.

## [os-ui 0.6.40] — 2026-08-02

### Changed
- **Metrics builder is now a plain View/Edit surface too — the 5-stage flow is
  gone.** A NEW metric opens in **Edit** (source dataset → name → AI-fillable
  form → Save); an EXISTING metric opens in **View**: the definition in plain
  terms, the governed Trino SQL it compiles to, the data underneath, the
  dimensions it can slice by, the live explorer preview, Talk to Metrics and
  Alerts. Promote moves into the detail header left of Archive, with a
  View⇄Edit toggle. Editing an existing metric hydrates the saved definition
  (new tested `formFromMeasure` inverse) and re-saves **onto the same member**
  — dashboards and alerts keep working.
- **Data tab: the Publish stage becomes View.** Talk to Data on top, then
  statistics, the (layer-named) data preview, and a data-quality dashboard
  built from the dataset's rules; Promote moves to the header. Stage previews
  are framed per layer (Bronze/Silver/Gold Data Preview) and Harmonize no
  longer shows the preview twice.
- **Metrics Define reads naturally: pick the dataset first, then the name;
  ✨ Suggest with AI moves to the form it fills** (it needs the dataset's
  columns, so its old placement was always disabled).

### Added
- **Composite metrics — formulas over other metrics (the Power BI
  "measures reference measures" pattern).** A new *Formula (other metrics)*
  option defines e.g. `([revenue] - [cost]) / [orders]` over the dataset's
  existing basic metrics, with click-to-insert metric chips. Compiled to the
  same governed serve path as every metric; division is null-safe
  (÷0 → empty, DAX-DIVIDE style) and integer counts divide correctly. The
  grammar is a strict DAX subset, so a future one-way Power BI export can
  compile these metrics to DAX measures.
- **Dashboards drill-down.** Click a bar, pie slice or table row to drill into
  that category — the same governed metrics narrowed to the clicked value
  (pushed into the SQL `WHERE`, under your row-level security) and broken down
  by another dimension of your choice; click a KPI number for its breakdown.
  A filter on a member the governed view doesn't expose is dropped LOUDLY,
  never a silently unnarrowed number.

### Fixed
- **Dashboard charts no longer overlap themselves.** Multi-measure legends get
  their own scrolling band above the plot, the pie sits clear of a one-line
  scrolling bottom legend with overlap-hiding slice labels, and long bar
  category labels rotate + truncate instead of colliding.

### Changed
- **Dashboards builder is now a plain View/Edit surface — the 5-stage flow is
  gone.** A NEW dashboard opens in **Edit** (name + panel builder + Save); an
  EXISTING dashboard opens in **View** — the native ECharts grid — with a clear
  **✎ Edit** button that switches to Edit, and Save returns to View. Save stays
  an **upsert under the existing id** (editing updates in place, never
  duplicates). The `StageShell`/`DASH_STAGES` machinery (and its unit tests) is
  deleted; the per-stage assistant slot is removed with it.
- **The Govern stage is dropped.** Its two real actions move to sensible homes:
  **Promote** now sits in the detail **header** next to the Archive/lifecycle
  controls (mirrors the Metrics builder), and **Reports** + **Connected tools**
  (Power BI / Tableau / Superset) fold into a calm section **below the grid** in
  View — reachable, but no longer a whole stage.

### Removed
- **The "View as" viewer-region dropdown (DE/FR/US) is gone from the dashboard
  view.** It was a Cube-era per-viewer-region RLS demo affordance; on the
  governed-SQL path RLS comes from OPA identity, so the dropdown was misleading.
  The panel-query request no longer sends `viewerRegion` (the server stays
  tolerant of the field).

### Added
- **Existing panels are editable, not just deletable.** In Edit, each panel has
  an **Edit** button that loads its spec (metric, viz, group-by, time) back into
  the panel builder — the add button reads **"Update panel"** — and replaces the
  panel in place on confirm.
- **Table panels can group by a dimension (and optionally time).** The panel
  builder's group-by/time controls now apply to `table` too; the governed-SQL
  resolution path already handled a dimensioned slice and the table renders the
  dimension column.

### Fixed
- **Folder-tree scope leak on the new foldered tabs.** `FolderTreeItem.scope` is
  optional; when omitted an item rendered under BOTH "My folders" and "Domain
  folders" roots. Every nav list rail now pins each item to its own root:
  Dashboards, Agents, Connections and Science (models → domain-only) pass an
  explicit `scope`, so a root-level item shows in exactly one tree.

## [os-ui 0.6.39] — 2026-08-01

### Added
- **Folders + rename across EVERY artifact tab (parity rollout).** Dashboards,
  Science, Agents, Software, Connections, Big Bets, Pillars and Business
  Processes/Workflows now have the same governed folders Files and Data already
  had — a per-domain My/Domain folder tree in the list header, a "Move to
  folder…" picker on each artifact, and the folder surviving serialization —
  all through the ONE shared `ArtifactAdapter` registry (`lib/folders`), so the
  move/archive/restore/delete cascade is written once and can't drift per tab.
  Folders stay **domain-scoped**: a folder in domain A never shows in domain B.
- **Rename for Metrics, Dashboards, Science, Agents, Software, Connections, Big
  Bets, Pillars and Business Processes.** Each artifact's detail header gains a
  labelled **✎ Rename** button (inline input, Enter/blur to commit, error shown
  inline) — the same affordance the Data tab has. Rename is **display-name only**
  and edit-scoped to the same authority as editing the artifact; every rename is
  snapshotted to the artifact's version log where it has one.

### Changed
- **Physical identity is frozen across every rename.** Renaming never moves an
  artifact's derived/physical identity: a dataset's slug, a dashboard's Cube
  view, a software app's image/repo slug, a connection's Trino catalog + K8s
  secret name, a science model's serving key, and an agent/bet/pillar/workflow's
  stable id all stay pinned — so no live table, image, secret or member is ever
  orphaned by a rename. A **metric** is `dataset.measure`, so renaming writes a
  new measure **`label`** and freezes the Cube member `${View}.${name}` (the
  honest analogue of the dataset slug-freeze), keeping its sql/member identity
  stable everywhere the metric is served.

## [os-ui 0.6.37] — 2026-08-01

### Changed
- **Metrics builder: AI in the natural flow (the Data-tab pattern).** Define opens
  with **Metric name** on top and a ✨ **Suggest metric** button right beside it —
  the name doubles as the goal, and the AI fills aggregation/column/dimensions for
  review. The separate "Suggest metrics" box, the goal textarea and the boxed
  Define/Refine assistants are gone; Refine carries one big ✨ **Refine with AI**
  action at the top instead.
- **Dashboards: the false "Cube is not serving …" warning is gone.** Panels serve
  as governed SQL resolved through the registry (Phase 2), so the design-time Cube
  probe was checking something that no longer decides anything. The panel palette
  is now registry-only — what it offers is exactly what the executor computes —
  and the two dashboard meta routes no longer call Cube at all.

## [os-ui 0.6.36] — 2026-08-01

### Added
- **Central build-result popup (Data tab).** Silver/Gold build outcomes announce
  as a centered modal with a big **Continue to next stage →** confirmation —
  replacing the easy-to-miss bottom-right toasts. Failures show the honest error
  large and central.

### Changed
- **Pass through Gold** is a top action in the Harmonize stage, same style and
  left of ✨ **Propose a clean/join** (the bottom pass-through box is gone).

### Fixed
- **Store writes can no longer vanish across a deploy.** The durability mirror
  silently dropped writes while marked unhealthy — a freshly defined metric was
  lost on the next pod rollout. Writes now queue during unhealthy windows and
  replay on recovery (bounded; overflow drops oldest loudly).

## [os-ui 0.6.34] — 2026-07-31

### Changed
- **Dashboards read via governed SQL — Cube is off EVERY read path now.** A native
  ECharts panel resolves its numbers through the **same compiled-SQL metrics path**
  the Metrics tab uses (`exploreMetric`), not Cube: each panel measure is resolved
  to its governed metric (RLS-scoped registry) and served as one governed `SELECT`
  over the physical Gold mart, run **as the viewer** (Trino/OPA row & column
  security). A chart's number is therefore **the explorer's number by
  construction** — same measure member, same slice, same viewer identity, same
  honesty gate — so the BI layer and the Metrics tab can never disagree. The panel
  API response shape is unchanged (rows / mode / pending / warning / missingMembers
  / securityContext / sql), so the UI is untouched — a pure backend resolution swap.
- **Alerts evaluate via governed SQL, as the rule's owner.** An alert now resolves
  its metric value through `exploreMetric` (Cube off the read path) evaluated **as
  the rule's OWNER** — an owner-delegated token minted from the governed user
  directory (never a service account, never the cron-triggerer's identity) — so the
  threshold fires on exactly the number the owner sees under their own RLS. This
  also fixes the prior broken lookup that assumed a member's prefix was the dataset
  id (it is the cube view name); the member is now resolved through the metrics
  registry, the same way dashboards resolve it.
- **Window metrics are served as SQL.** Rolling-window and running-total measures —
  which used to return "pending, serves via Cube after Publish" — now compile to a
  faithful Trino window query: the base measure is aggregated per time bucket, then
  a window accumulator runs over the bucketed series (`SUM(…) OVER (ORDER BY bucket
  ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)` for a running total; a trailing
  `ROWS BETWEEN n-1 PRECEDING AND CURRENT ROW` frame for a last-n window; a group-by
  dimension `PARTITION`s the series). A window measure **requires a time dimension +
  granularity**; without one (or when the trailing unit doesn't match the
  granularity) it returns the honest pending/unusable answer with a clear reason —
  never a wrong number. The frame counts existing buckets, not calendar units
  (documented), and the executed SQL carries no comments.

### Fixed
- **Alert honesty: an unreachable lakehouse SKIPS, never fires.** When Trino is
  unreachable, alert evaluation returns status **`unavailable`** and is skipped —
  never a fabricated value and never a false alarm; an un-computable/empty metric is
  **`pending`** (skipped, retried next tick). Only a genuinely computed number is
  compared to the threshold.

## [os-ui 0.6.33] — 2026-07-31

### Fixed
- **Builds ALWAYS run in the owner's personal lane — the promoted-dataset rebuild
  hole is closed.** Rebuilding a promoted dataset's Silver targeted the domain
  schema, whose Bronze never physically exists (promotion copies only the top
  built layer) → TABLE_NOT_FOUND. The personal lane is now the build workspace
  for every tier; the governed domain copy is written exclusively by the
  publish/re-materialize CTAS. A Builder+'s Silver rebuild auto-refreshes the
  domain copy when Silver is the published layer; with a Gold on top it stays
  honestly STALE until the Gold rebuild republishes. Seeded governed datasets
  whose only physical table is the domain copy are still adopted honestly.
- **A disabled Silver Build button always says why** ("Can't build yet — …") —
  the reason used to hide inside the collapsed "Show the code" section.
- **Client preview FQNs match the server exactly** (hyphenated domains map to
  underscored physical schemas; personal-lane rule mirrored client-side).
- AI Clean-it-up renames are sanitized to identifier-safe names on apply.
- The Silver type dropdown's no-op reads **text** (Bronze is all-text) instead
  of the opaque "keep".

## [os-ui 0.6.32] — 2026-07-31

### Added
- **Silver stage: type autodetect with approval.** The Silver panel reads the
  governed 50-row Bronze preview and deterministically infers each column's
  likely type from the ACTUAL values (integer/bigint/double/date/timestamp/
  boolean — including yes/no → boolean, the original Bronze-honesty case). A
  calm banner shows the detections; **Apply suggested types** fills the type
  dropdowns — the user approves, then builds. Never auto-applied; columns the
  user already typed are left alone.

### Fixed
- **Boolean cast accepts yes/no.** The Silver cast op maps yes/y/no/n
  explicitly; other values still fall through to the strict Trino cast, so
  genuine garbage keeps failing loudly.
- **avg/sum on text-typed numeric columns.** Metric aggregations cast their
  operand to double explicitly — a Gold column that skipped a Silver cast now
  aggregates instead of failing with FUNCTION_NOT_FOUND; non-numeric values
  still fail loudly naming themselves.

## [os-ui 0.6.31] — 2026-07-31

### Changed
- **Metrics are served by direct governed Trino SQL — Cube is off the metric read
  path.** A metric is now a **virtual declaration** compiled to one governed
  `SELECT` over the physical Gold mart, run **as the viewer** (Trino/OPA row &
  column security applies — the same governed path the working "live (sql)"
  preview already used). Both saved metrics (`/api/metrics/explore`) and unsaved
  drafts (`/api/metrics/preview`) resolve through this SQL path; every result is
  honestly labelled `live (sql)`. The **honesty gate is preserved**: if the query
  backend is unreachable on a real deployment, the metric returns the honest
  *unavailable* answer — never a fabricated number. Cube stays running for
  **dashboards only** (Phase 2 migrates those; dashboard/Cube-registration code is
  untouched — this is a dual-run).

### Added
- **Metrics on PERSONAL datasets.** Defining, previewing and exploring a metric now
  require only a **built Gold of any tier** — no promotion. A personal dataset's
  metric reads the owner's private lane (`iceberg.personal_<owner>.gold_<slug>`) as
  the owner (OPA `is_owned_personal`); a governed dataset reads the domain mart as
  before. The gate is split into **`metricSqlReady`** (built Gold, any tier — the
  define/serve rule) and **`metricCubeReady`** (built Gold **and** a governed tier
  — the Cube-registration rule); `metricGoldReady` remains a back-compat alias for
  the Cube rule, so no broken cube is ever registered on personal Gold.
- **MetricFlow-style semantic declarations.** Defining a metric now emits a
  portable dbt-MetricFlow YAML (`semantic/<slug>.yml`: `semantic_models:` with the
  Gold-mart `ref`, primary-key entity, join-aware dimensions with time grains, and
  measures + `metrics:`) alongside the (Cube-only) cube artifact. It is the
  tool-agnostic contract our compiler serves as Trino SQL. Rolling-window / running-
  total measures stay honest: no SQL form yet — they serve via Cube post-Publish
  (Phase 2).

## [os-ui 0.6.30] — 2026-07-31

### Changed
- **Gold stage (Data tab): no more Measures section.** Measures are defined once,
  in the **Publish** stage (and the Metrics tab) — Gold is now a pure row-level
  projection/join. A Gold rebuild **never wipes** measures already defined in
  Publish (guarded in the store + regression-tested).
- **Gold "Keep columns" starts full.** All columns are kept by default — remove
  the ones you don't want, or **Remove all** and hand-pick. **Add all columns**
  fills every column of the base *and* any joined datasets in one click.
- **One clear build flow on Bronze, Silver and Gold.** Each build stage now has
  exactly one main action (upload / **Build Silver version** / **Build Gold
  version**); the result and a big **Continue →** appear only after the work
  actually succeeded. The always-visible bottom "next stage →" shortcut on those
  three stages — which looked primary but built nothing — is gone. Stages remain
  voluntarily skippable via the stage rail on top.

## [os-ui 0.6.29] — 2026-07-31

### Security
- **Gold "JOIN TO" picker leaked datasets across domains.** The join picker was
  gated only on `canView`, which passes for an owner's assets in their *other*
  domains and for every certified product tenant-wide — so e.g. Kiekert datasets
  were offered while operating in agentic-leader. The picker now applies the same
  active-domain narrowing as the main Data list (My/Domain/Company of the
  operating domain only; the Marketplace catalog stays the only cross-domain
  surface). Covered by a regression test that fails on both bypasses.

### Changed
- **Friendlier duplicate dataset names.** Creating a dataset whose name is taken
  in this domain no longer just refuses: an inline note explains the clash and
  offers a one-click **Open** of the existing dataset, or suggests picking a
  distinguishing name (e.g. "Sales (EMEA)").

## [os-ui 0.6.28] — 2026-07-31

### Changed
- **Data tab: AI is built into each stage's natural flow — the bottom "Assistant"
  box is gone.** Every stage now carries big, clear ✨ actions at the top instead
  of a collapsible helper at the bottom:
  · **Define (Silver):** "✨ Draft documentation" (fills the description, column
    notes and quality rules) and "✨ Clean it up" — a NEW structured assistant
    stage that proposes casts/trim/rename/primary-key/drop/dedupe constrained to
    the real columns and **fills the guided Silver cleaning controls directly**
    (the user reviews, then builds — the AI never builds on its own).
  · **Ingest:** "✨ Explain this error" — appears only when an ingest/preview
    error actually exists, right next to it.
  · **Harmonize:** "✨ Propose a clean/join" in the section-title row.
  · **Validate:** "✨ Explain suggested checks" (with profile suggestions) or
    "✨ Suggest quality rules".
  · **Publish:** "✨ Suggest measures" before the Sharing section.
  Same governed, audited, cost-capped assistant model underneath — only the UX
  moved into the flow.

### Added
- **Two-path dataset creation.** "+ New dataset" now opens a calm chooser first:
  **📥 Ingest new data** (bring a file/extract in — raw Bronze) or **🔗 Create a
  curated dataset** (combine existing governed datasets you can read into one new
  joined dataset — names it, then guides you to the Harmonize join builder). The
  long-planned split, finally first-class; `origin: 'curated'` is recorded
  nil-safely (no migration, byte-stable yaml for existing records).
- **Dataset rename is now discoverable** — the bare ✎ pencil glyph next to the
  name is a labelled "✎ Rename" button (the physical table slug stays stable, as
  before).

## [os-ui 0.6.27] — 2026-07-31

### Added
- **Business Processes: link Data & Metrics to a process.** The workflow detail
  gains a "Data & Metrics" tab (count badge): link governed datasets and metrics
  as calm chips (name + My/Domain/Company scope badge) that deep-link to the
  artifact (`?focus=<id>`), with a viewer-scoped picker; owner/editor manages,
  viewers read. Ids are re-resolved through the same canView guards as the
  Data/Metrics tabs (non-visible ids silently dropped — no existence leak);
  stored nil-safe (`links: {datasets, metrics}`, no migration) and included in
  the PDF export (fail-soft name resolution).

### Changed
- **Business Processes renames (display only):** "Tacit" → **"Expert
  Knowledge"** and "Rules" → **"Business Rules"** across the tab (detail tabs,
  panels, step inspector, empty states, PDF export). Internal enums/fields/MCP
  params (`tacit`, `rules`) stay stable per the OS display-rename convention.

### Fixed
- **Metric Preview no longer fails with "SQL comments are not allowed on the
  query path".** The pre-save preview (`previewTrinoSql`) prepended a two-line
  `--` comment header to the generated SQL, which the governed query guard
  rightly rejects — so every pre-save preview (even a plain count) failed. The
  executed SQL is now comment-free; the guard is untouched; the "Drop to SQL"
  display keeps its explanatory comment. Test-pinned (the preview SQL must
  contain no `--`/`/*` and equal the SQL that actually ran).

## [chart+ops] — 2026-07-31 (afternoon)

### Fixed
- **Cube memory revert closed for good:** Helm v4 SSA upgrades conflicted with
  the live kubectl hot-fixes and one upgrade reverted Cube to 768Mi (OOM
  crash-loop again). Cube's 1Gi/4Gi is now pinned in the RELEASE's user values
  (`--set`, persisted) as well as the chart, and PVC sizes match live reality.
- **Forgejo cleanup cron actually live:** Helm v4 `--reuse-values` did not
  surface the new chart-default `cron.cleanup_packages` into the release;
  applied explicitly via `deploy/forgejo-cron.values.yaml` (`-f`, persisted) —
  verified in the running pod's `app.ini` (reclaim on boot + nightly, >7d).
- Re-materialized cohort dataset gold repair path documented: a Builder+ opens
  the dataset → Edit data stages → Harmonize → Rebuild (auto-refreshes the
  domain table); the MCP `rematerializeOnly` arg needs a fresh MCP connection
  (stale-manifest landmine).

## [os-ui 0.6.26] — 2026-07-31

### Added
- **App-build registry prune — the Forgejo registry stays near-flat instead of
  growing forever.** Every generated CI workflow (both the `apps.ts` template
  seeder and the vite-os/sovereign-app scaffolds) now ends with a FAIL-OPEN
  "Prune old registry versions" step: after a successful image push it lists the
  app's container versions via Forgejo's packages REST API (same host + same
  `REGISTRY_PASS` as the push) and deletes everything older than the **newest 2
  immutable SHA tags**, never touching the protected `latest` the runner pulls.
  JSON is parsed with `node` (the ci-builder job image is node:20 — jq is not
  installed there), and any failure only warns — a prune failure can never fail
  a green build. The pure policy (`containerVersionsToPrune`, keep-N=2) is
  unit-tested, and both generated steps are executed end-to-end in tests against
  a stubbed registry. This is the app-side half of the fix for the Forgejo
  volume filling up (the accumulated `/data/packages` images that broke all
  Software-tab builds); the chart-side half is the `cron.cleanup_packages`
  below. Existing app repos keep their old workflow until their next scaffold;
  the Forgejo cron covers them.

### Verified
- **Domain isolation re-audited across Agents · Software · Dashboards ·
  Science:** all four tabs already narrow My + Domain tiers to the ACTIVE domain
  (`session.domains` via `resolveDomainScope`) for every role including admin,
  with Company/Marketplace intentionally tenant-wide; 17/17 domain-scope tests +
  737/737 tab tests pass. No leak found; no code change needed.

## [chart] — 2026-07-31

### Added
- **Forgejo package-cleanup cron** (`[cron.cleanup_packages]`: daily @midnight +
  at start, reclaim blobs unreferenced >7 days) so the in-cluster registry
  self-manages — the durable chart-side fix for the registry filling
  `gitea-shared-storage` (95% full → docker-push 500s → every app build red).
  Takes effect on the next Forgejo pod restart.
- **Forgejo disk-usage alert CronJob** (`forgejoDiskAlert.*`, default off):
  hourly read-only `df` on the Forgejo pod's `/data`; ≥80% → WARN log + email
  via the in-cluster mail smarthost (log-only when no mail host). Turns the
  silent disk-full failure mode into a heads-up.
- PVCs expanded live (recorded here for ops history): `gitea-shared-storage`
  2→20Gi, `ci-runner-data` 1→5Gi.

## [chart] — 2026-07-30

### Fixed
- **Cube memory raised 768Mi → 4Gi (limit) / 1Gi (request) — the real cause of the
  "wrong metric numbers".** On the live cluster the Cube pod was `OOMKilled` in a
  CrashLoopBackOff (884 restarts over 3.5 days) at the old 768Mi limit, so
  `/cubejs-api/v1/meta` never came up and EVERY metric silently fell back to the
  fabricated offline-mock (the ~286,936 hash noise). Cube.js (Node) holds the whole
  schema + query plans in-heap, so 768Mi is far too small for a real cohort schema;
  the node has ~107 GiB allocatable. Patched live and persisted in
  `charts/sovereign-agentic-os/values.yaml` so a future `helm upgrade` can't
  re-introduce the OOM. After recovery a Northpeak metric resolved to a real number
  with `mode:"live"`. (Pairs with the os-ui 0.6.24 honesty gate, which independently
  guarantees an unreachable Cube can never again show a fabricated number.)

## [os-ui 0.6.25] — 2026-07-30

### Changed
- **Data stages are now voluntarily skippable, each clearly described, with a data
  preview on every stage.** (1) No stage hard-gates navigation any more — you can jump
  straight from Bronze to Publish without building Silver/Gold first (a single-table or
  pass-through Gold is legitimate; not every dataset needs cleaning or a join). The ✓
  stays honest: `completed()` still reads real layer state, so a skipped stage is simply
  left unchecked, never faked. (2) Each stage's description says plainly what it does and
  flags the refinement stages as optional. (3) The governed 50-row **Data preview**
  (the one that was only on Bronze/Silver) now appears on **Gold, Validate and Publish**
  too — one reusable block reading the highest built layer through the governed Trino
  path. (`lib/data/stages.ts`, `components/data/DataBuilder.tsx`; stages test updated.)
- **A published dataset opens in a calm PREVIEW + TALK-TO-DATA landing**, not the
  builder. A dataset shared to the Domain (asset) or certified to the Company (product)
  now lands on a preview + Talk-to-Data view (with its connected metrics/dashboards/agents)
  — because most people want to USE it, not rebuild it — behind a prominent **"✎ Edit
  data stages"** button (top-right) that opens the full 5-stage builder, with a "← Done
  editing" way back. Personal/unpublished datasets open in the builder as before.

## [os-ui 0.6.24] — 2026-07-30

### Fixed
- **Metrics never fabricate a number again — an unreachable Cube is an honest
  outage, not a made-up KPI.** Diagnosed from the "metrics return absurd values"
  report (a count on a 40-row Product table returned ~286,936). Root cause: it was
  NOT a join fan-out — the generated Cube schema is correct (`COUNT(*)` over one
  table, no joins) and real Trino counts 40. The metric explorer's resolver
  (`exploreMetric`, `lib/metrics/build/explore-server.ts`) probes Cube via
  `liveMetricsReachable()`, and when Cube is unreachable it fell back to an
  **offline-mock that fabricates the value by hashing** the member+region
  (`hash % 90000 + 10000` per region, summed over DE/FR/US → the ~287k figure).
  On the live cluster Cube was unreachable, so every metric showed hash noise
  presented as real. Now, on a real deployment (`OS_PROFILE ≠ local`), an
  unreachable Cube returns `mode: 'unavailable'` with **no number** (rows: []) and
  a clear "metric temporarily unavailable — the semantic layer is unreachable"
  notice, wired through the client `ExploreResult` type and the explorer UI. The
  offline-mock stays ONLY on the local/laptop teaching flow (no cluster), where a
  demo value is legitimate and clearly labelled. (The separate infra task — why
  Cube is unreachable on the cluster — is tracked apart; this change guarantees a
  fabricated number can never be shown as a KPI regardless.)

## [data-runner] — 2026-07-30

### Changed
- **DuckDB removed from the ingest service — one query engine (Trino) for the whole
  sovereign stack.** The data-runner was the last place DuckDB lingered (it read the
  uploaded file to infer the Bronze schema). The reader is now **PyArrow** (already a
  PyIceberg dependency), and `duckdb` is dropped from `requirements.txt` and the image.

### Fixed
- **Bronze is now truly RAW — no automatic type coercion on CSV upload.** A CSV
  column of `yes`/`no` was being auto-converted to boolean `true`/`false` in the
  Bronze Iceberg table (also `40`→bigint, `2024-01-01`→date), silently rewriting the
  user's data — DuckDB `read_csv_auto()` inferred types from the text. The PyArrow
  reader forces **every delimited-text (CSV/TSV/TXT) column to string** (raw landing;
  values preserved literally), while Parquet/JSON keep their real embedded types
  (typed source formats). Type conversion becomes an explicit, opt-in step in Silver,
  never guessed in Bronze. (`images/data-runner/app.py` `_read_to_arrow`;
  `test_bronze_raw.py` proves yes/no stays string and DuckDB is absent, against the
  real PyArrow engine.)

## [os-ui 0.6.23] — 2026-07-28

### Fixed
- **A failing CI is now loud in Test + Publish — no more "looks complete" while the
  app is frozen on an old release.** The honest-pipeline derivation force-greened
  EVERY stage for a live app (a fix for stale/cached CI status) — but it also
  force-greened a genuinely `failing` "Build image (CI)" stage, so an app whose
  latest build broke still showed "Build & deploy complete," all green, in both
  stages (the exact "looks good until I open the app" trap). Now a live app's
  stages are still shown complete when the CI status is merely pending/stalled
  (benign reconcile-lag), but a genuinely **failing** stage stays red and both
  Test and Publish show: "The latest build FAILED — the app is live on an EARLIER
  release, so your recent changes are NOT deployed. Fix the build error and
  re-commit: Build image (CI)." Shared derivation, so the two surfaces still agree.

## [os-ui 0.6.22] — 2026-07-28

### Changed
- **A built story page can no longer be left unwired — the section registry is now
  auto-generated.** A `sovereign-app`'s nav is driven by `src/template/sections.tsx`;
  previously the build agent had to hand-edit that central file per story and did so
  unreliably, so a written-but-unregistered page was invisible ("builds fine, no
  feature shows"). Now, on every commit, the OS deterministically regenerates
  `sections.tsx` from the committed page files under `src/epics/<epic>/<story>/`
  (`lib/software/sections-registry.ts`, wired into `commitToApp`) — one top-level
  PascalCase page component per story folder becomes one nav section. Sovereign-app
  only; a no-op for other templates; fail-open (never blocks a commit). The build
  directive now tells the agent to just write the page (registration is automatic;
  don't hand-edit the generated file).

## [os-ui 0.6.21] — 2026-07-28

### Fixed
- **The intermittent "commit → App not found" (and the same class of false
  not-found across every durable-mirror-backed store) is fixed.** The mirror's
  by-id read (`osMirror.getDoc`, `lib/infra/os-mirror.ts`) treated a TRANSIENT
  OpenSearch failure (5xx / auth blip / timeout-with-response) the same as a
  genuine 404 — so a momentary hiccup on an app lookup surfaced as "App not
  found," blocking a real `commit` mid-build (seen in the Software build log).
  `getDoc` now distinguishes: a genuine 404 or an unreachable cluster returns
  null immediately (offline-degrade, unchanged), but a transient non-404 error is
  retried a few times before giving up. Still never throws — the module's
  graceful contract is preserved. Benefits apps, data, connections, bigbets, and
  every other store on the shared mirror.

### Fixed
- **Generated apps no longer fail to build when the agent uses common UI
  components.** Diagnosed on a live app whose Forgejo CI was silently failing —
  the build had written a story page importing `Alert` and `Spinner` from
  `@sovereign-os/ui`, but the vendored package didn't export them, so the app
  never compiled and the live URL stayed frozen on an old release (the app looked
  "live" but showed no stories). Fixes:
  - **Ship `Alert` + `Spinner` in the vendored `@sovereign-os/ui`** (`lib/app-ui/`,
    now vendored into every generated app) so agent-written pages that use them
    compile. Added the `sb-spin` keyframe to the theme.
  - **The build directive now enumerates the EXACT `@sovereign-os/ui` exports**
    and forbids importing anything else (Modal/Dialog/Tabs/… → a compile break),
    with the correct patterns for Alert/Spinner/Textarea/Select — so the agent
    stops inventing components.
  - **The build directive now requires registering each new story page in
    `src/template/sections.tsx` in the SAME build run** — an unregistered page is
    invisible ("builds fine but no feature shows"), which was the other half of
    the "no user stories in the UI" report.

## [os-ui 0.6.19] — 2026-07-28

### Fixed
- **Agent graph: supervise arrows between agents can now be removed.** The graph
  canvas let you delete explicit handoff/supervise edges, but a *derived* supervise
  arrow (auto-drawn from a supervisor's `members`) had no remove control and ignored
  the Delete key, so there was no way to un-wire a supervisor from a member on the
  canvas. Editable graphs now show the `×` on every arrow (and honor Delete) —
  removing a derived supervise arrow drops that membership (the `edges[]` entry AND
  the `members[]` entry, via the existing `removeEdge`). View-only graphs are
  unchanged (no remove control).

## [os-ui 0.6.18] — 2026-07-28

### Fixed
- **Generated-app SSO to the OS now actually completes** (was still failing with
  "The OS could not be reached … Load failed"). Root cause: the OS middleware
  applied credentialed CORS to `/api/*` — but `/api/auth/me`, the endpoint the app
  SDK's `os.whoami()` hits FIRST, sits in the always-public early-return that ran
  BEFORE the CORS block, so that one response carried no `Access-Control-Allow-Origin`
  and the browser blocked the cross-origin whoami. CORS is now computed first and
  applied to every governed surface including the public auth routes (preflight
  answered uniformly). Server-side fix — existing deployed apps start working after
  this rolls out, no rebuild required.

### Changed
- **#146 — governed datasets now enroll in the analytics-as-code mono-repo on
  promotion.** Promoting a dataset (Personal→Domain) marks it `gitBacked`, so the
  existing promote hook records its **dbt model + `schema.yml`** in the `analytics`
  Forgejo repo alongside the Cube model + dbt exposures it already wrote. The runtime
  governed CTAS is unchanged — these are the version-controlled, review-able mirror
  (the source OpenMetadata ingests for lineage).

## [os-ui 0.6.17] — 2026-07-28

### Added
- **Delete controls across the Software Design stage**, each behind the OS-standard
  confirm dialog (matching the archive/delete UX everywhere else):
  - **Delete EPIC** — a whole epic (cascading its user stories + specs) was
    previously impossible to remove in the one-epic detail view; now a danger
    button in the epic's Edit mode, gated by a confirmation.
  - **Delete user story** — the existing remove now confirms first (names the
    story + warns its spec goes with it).
  - **Delete feature / requirement / rule** — each spec item's remove now confirms
    (names the item) instead of deleting on a single click.

## [os-ui 0.6.16] — 2026-07-28

### Fixed
- **Design-stage assistant now creates EPICs & user stories again** (was returning
  a wall of "poorly formatted markdown" with no suggestion cards). Root cause: the
  Design/Test assistant runs on the reasoning model, which routinely wraps its JSON
  in a sentence of preamble or a trailing note; the route's parser only stripped a
  code fence then did a naive `JSON.parse`, so any surrounding prose failed the
  parse and the whole reply fell back to the raw blob with zero structured
  suggestions. Added a tolerant `parseJsonReply` (shared `lib/assistant/json-reply.ts`)
  that recovers the first balanced `{…}` object from within prose — the "Create
  EPICs" / "Add stories" / spec cards fire again and the visible message is the
  model's own clean markdown.

### Changed
- **App context grants now default to Read (read-only)** — a newly granted
  connection/data/knowledge/file/metric starts read-only (the safe default); the
  user raises an individual item to Read+propose / Read+write when it actually
  needs write access. The write ceiling is unchanged (builders may still grant
  writes), only the starting value is safer.

## [os-ui 0.6.15] — 2026-07-28

### Fixed
- **Archiving or deleting a software app now tears down its MCP/API connection**
  — no more orphaned connection lingering in the Connections tab (e.g. "KIEKERT
  NACHVERHANDLUNGS-COCKPIT MCP" surviving its app). The cascade already dropped
  the grant on `archiveApp`/`deleteApp`, but two gaps kept the connection alive:
  (1) the boot **re-hydrate re-registered every app's connection without checking
  status**, so an archived app's MCP (and its OPA grant) came back on the next pod
  restart — `rehydrateConnection` is now the single authoritative guard and never
  resurrects an archived app; (2) `/api/connections/apps` **listed archived apps'
  connections**, now filtered out. Restore is symmetric: `unarchiveApp`
  re-registers the connection so it reappears immediately (not only after a
  restart). Deleted apps already drop out of the list. Security-relevant: an
  archived app is no longer silently callable again after a restart.

## [os-ui 0.6.14] — 2026-07-28

### Fixed
- **Generated-app SSO to the OS now works** (was failing with "The OS could not
  be reached: JSON Parse error: Unrecognized token '<'"). Root cause: nothing
  baked the OS URL into app builds, so the app's `whoami` hit its own origin and
  got HTML. End-to-end fix: (1) the app image build now receives
  `--build-arg OS_API_URL=<OS_PUBLIC_URL>` (injected server-side into the seeded
  CI at scaffold time); (2) the OS **session cookie is scoped to the shared
  parent domain** so app subdomains carry it (host-only fallback when there's no
  safe shared parent — never a bare TLD, OS login unaffected); (3) **CORS** now
  allows the OS origin + `*.<appsDomain>` with credentials (never `*`); (4) the
  app SDK **fails honestly** on a non-JSON/HTML response (clear "sign in to the
  OS" instead of a `JSON.parse` crash), with a runtime OS-origin fallback derived
  from the app host. **Existing apps must be rebuilt** to bake the URL; until
  then they fail honestly rather than crash.

## [os-ui 0.6.13] — 2026-07-28

### Fixed
- **Strict domain isolation across every tab.** Each artifact tab now groups by
  visibility (Personal→My, Shared→Domain, Certified→Company) and narrows ALL
  three tiers to the domain you're acting in — for every role including owner
  and admin (previously `canView`/ownership and some admin special-cases
  bypassed the narrowing, leaking agentic-leader datasets/metrics/big-bets into
  kiekert, and grouping an owned Shared agent under "My" instead of "Domain").
  A domainless/unassigned artifact still shows (assign it via the domain-move
  tool). The **Marketplace catalog stays cross-domain** — it is the single
  adoption surface: publish to Company → it lists in the Marketplace → another
  domain adopts it → it appears under that domain's Company tier. Fixes span
  agents, data, metrics, dashboards, files, knowledge (workflows + personal),
  science, connections, big bets, and software.

### Added
- **Metrics tab: multi-select + bulk archive.** Per-row checkboxes + a bulk
  action bar to archive the selected metrics (confirm-gated, honest per-item
  result). Bulk cross-domain move is intentionally not offered — a metric
  inherits its dataset's domain (move the dataset in Data).
- Test coverage for the Operating Model MCP write tools (`update_operating_manual`
  et al. already shipped; a stale MCP connection is why they weren't visible —
  reconnect the connector to pick them up).

## [os-ui 0.6.12] — 2026-07-28

### Added
- **Superadmin cross-domain artifact move** (Admin only, audited). Platform
  admins can reassign an artifact's domain and bulk-assign every UNASSIGNED
  artifact to a chosen domain, from the Domains admin page (type-to-confirm on
  the bulk op). Covers all primary artifact kinds — datasets, dashboards,
  files, workflows, personal knowledge, agents, science models, pillars, big
  bets, connections, apps, and the base artifact store — persisting through each
  store's durable mirror (datasets/files also update the yaml-embedded domain
  and repoint the domain read-grant). Metrics move transitively with their
  dataset. Creator/builder/domain_admin are denied (403); every move is written
  to the OS audit log.

## [os-ui 0.6.11] — 2026-07-28

### Changed
- **Software tab — refinement lifecycle across Test · Design · Build.** A Test
  "Verify & Improve" finding is now a tracked refinement with a visible
  **Proposed → Designed → Built** state, shown as the SAME list in all three
  stages (dimension-tagged). Per-item **Design** (reasoning drafts the spec and
  shows it), then **Build** (standard) → Built (stays visible), with the
  design-before-build gate; plus **Design all** / **Build all** (8-cap) and a
  **Design & Build** accelerator. Fixes the old dead-end where refinements never
  reached Design.
- **Generated apps are structured by epic/story.** Scaffolds emit
  `src/template/` (fixed), `src/core/` (shared), `src/epics/<epic>/<story>/`
  (per-story code), with thin entrypoints; the build writes each story's code
  into its folder. Build now injects **5 build principles** (aligned to the Test
  dimensions), and **Test verifies across 5 dimensions** — Functionality · User
  Experience · Code Structure · Security · Documentation.
- **Build/Deploy show live progress** via the core `ProgressStepper` (Plan →
  Generate → Commit → Preview for build; Scaffold → … → Live for deploy), so a
  running build/go-live is visible, not a silent flip. Developer view moves the
  BUILD/DEPLOY console to the top full-width, code below.
- **"Connect your AI Tool via MCP" button** is now a prominent gold pill in the
  topbar (was near-invisible).

### Added
- **Software MCP mirrors the five governed stages** — `create_software`
  (Define) · `design_software` (Design) · `build_software` (Build, enforces the
  design-before-build gate + standard tier + epic/story folders) ·
  `verify_software` (Test, 5-dimension) · `request_deploy`/`decide_deploy`/
  `promote` (Publish). Every tool wraps the same governed server function the UI
  uses. Raw `commit` becomes a **developer-mode escape hatch, role-gated to
  builder+** and labeled as bypassing the staged governance.

### Fixed
- **Domain-scoping is now universal.** "My" (and Shared) artifacts narrow to the
  domain you're acting in across dashboards, science, agents, Strategic Pillars,
  Big Bets, Connections, the base artifacts store, and software; Company/
  Marketplace stays tenant-wide; "All Domains" shows everything. (Folders +
  data/files/metrics already did; Operating Manual + Workflows were already
  correct.) Display/scoping only — no artifact ever crossed a domain boundary.

## [os-ui 0.6.10] — 2026-07-28

### Fixed
- **Folders are now domain-scoped.** Switching the active domain diverges the
  folder tree across every tab (files · knowledge · data · metrics). The
  personal read path now honours the existing `FolderNode.domain` (list, path
  lookup, and cascade key on `(owner, domain)`); new folders are stamped with
  the domain you're operating in; "All" (no active domain) shows everything, as
  the artifact lists do. Knowledge's personal "mine"/"domain" lists are narrowed
  the same way (Marketplace stays tenant-wide). This was a display-only issue —
  artifact CONTENTS were already correctly domain-filtered, so no data crossed a
  domain boundary. Migration-free: existing folders keep their stamped domain.
- **Consistent, honest pipeline status across Test and Publish.** Both stages now
  read ONE shared derivation (`derivePipelineView`): a live, serving app (deploy
  state `live` + a shipped release) shows every upstream stage complete in BOTH
  surfaces — a running pod provably built, published and deployed — so a live app
  no longer shows "Build image (CI) did not complete" in Test while Publish is
  green. A genuine failure now surfaces the SAME marked, named stage in both
  (Publish no longer hides a real failure behind a green badge). Non-live apps are
  never force-greened.

## [os-ui 0.6.9] — 2026-07-28

### Changed
- **Software tab redesigned into five single-purpose stages** — Define ·
  Design · Build · Test · Publish, each owning exactly ONE function and ONE
  assistant. Define carries a 4-template picker (Sovereign **Application** —
  OS-session sign-in + Admin section + user directory — as the default).
  Design is the reasoning-tier home of ALL planning: one epic at a time
  (prev/next), read-first with an Edit toggle, assistant-left / epic-right,
  each user story expanding to its Features · NFRs · Rules spec.
- **Build is standard-model execution only.** A hierarchical Epics › Stories ›
  Features tree with capped batch selection (8 features), a selection checkbox
  distinct from a green done-✓ status, an always-visible spec with an honest
  built-vs-pending detail (an item is built only once its story commit lands —
  never fake-ticked), and a design-before-build gate (unspecced features are
  not buildable). Full Define context grounds every generation.
- **Test replaces Preview**: one "Verify & Improve" action (reasoning tier)
  verifies each built story against its spec and turns shortfalls into pending
  Build to-dos (missed-spec → rebuild; scope change → routed back to Design),
  while keeping the live-pod preview. **Publish replaces Operate** (deploy,
  review card, promote/demote, MCP surface, lifecycle).
- **Per-stage model tiers**: reasoning for Design and Test, standard for Build
  code generation (never auto-escalated). Honest tier badge per stage.

### Added
- **Agents tab — in-tab Trigger for API-mode systems.** Systems whose trigger
  mode is `event` get a first-class "Trigger now" affordance (optional input +
  result), available to in-domain consumers of a Shared system — driven by a
  server-computed `canRun` so authorization stays server-authoritative.
- **Connect your AI tool — Codex is now a first-class path** (above ChatGPT):
  short copy-paste setup (`launchctl setenv` + `codex mcp add
  --bearer-token-env-var`) with the full setup, verification and
  troubleshooting in an expandable detail. Token stays out of the config and
  out of any Codex chat.

## [os-ui 0.6.8] — 2026-07-27

### Changed
- Software tab is now one coherent conversational product: the StageConversation
  primitive (context header · structure twin · scoped thread · outcome sink)
  now composes Define, Design, Preview, and Operate — each stage owns exactly
  ONE scoped assistant, redundant shell-level assistants removed. Completes the
  "the assistant is the flow, not a stapled-on addon" recomposition begun in
  the Build stage.

## [os-ui 0.6.7] — 2026-07-27

### Added
- Agents: writes whose target is the owner's own "My" scope now execute
  DIRECTLY (no approval) under both read+write and Write-approval — approval is
  reserved for Domain/Company targets; another user's personal space stays
  unreachable by construction. Metrics is now an agent-grantable write
  capability (define_metric). Run reports state write outcomes prominently
  ("wrote N to My Data" / "N awaiting approval → Governance → Inbox").
- Standard-first cost routing: validated LLM surfaces (suggest_metrics, DQ
  propose, NL→SQL, structured stage assistants) run the standard tier first and
  escalate to reasoning only on validation failure — one admin toggle; traces
  attribute to the model that answered.
- Admin Models & Providers: catalog split into "Managed AI (STACKIT)"
  (not removable) and "Added by administrators" (removable, with reference
  safety listing role-pin/fallback usages before deletion). Master key never
  leaves the server.
### Changed
- Software Build stage recomposed as a one-epic-at-a-time journey: an ordered
  epic checklist with honest per-epic state, a single conversational surface
  (new reusable StageConversation primitive) replacing three stapled-on
  assistant boxes, epic-scoped and human-readable (markdown) chat, visible
  build outcomes, and the real deployed-pod preview (esbuild-wasm InstantPreview
  removed).
### Fixed
- LiteLLM now has a fallback chain (sovereign-default/mock → premium, reasoning
  → reasoning-fast) so a provider rate limit fails over instead of failing a
  student's agent run.

## [os-ui 0.6.6] — 2026-07-27

### Added
- Repair mode for materialization drift: `rematerializeOnly: true` on the gold
  build (route + build_gold_join MCP tool) re-runs just the publish CTAS for an
  already-promoted dataset — heals missing/stale domain tables without
  re-specifying the gold spec. Builder+ only.

## [os-ui 0.6.5] — 2026-07-27

### Fixed
- Promotion materialization (the "single-column dashboard" bug): approving a
  promotion now ALWAYS materializes the physical domain table, and rebuilding
  a promoted dataset's gold re-materializes the domain copy automatically
  (Builder+; creators get an honest "stale" state instead). Pre-existing
  promotions whose CTAS never landed can be healed by re-running the gold
  build. New domainTableStale flag tracks drift honestly.
- Silent dimension loss is gone everywhere: panels whose group-by dimension is
  missing from the served Cube model now show an inline warning naming the
  member and remedy (never a silently un-grouped single bar); chart creation
  with unknown members creates-with-flag or reports rejection (never silent
  discard); the Design assistant can propose dimensions; the dashboard palette
  falls back to the dataset's real gold dimensions when Cube isn't serving the
  view yet; metrics explorer surfaces dropped slice members.

## [os-ui 0.6.4] — 2026-07-27

### Added
- Data Validate stage: run all defined quality checks directly, see per-rule
  pass/fail with sampled failing rows, and get AI-PROPOSED REMEDIATIONS —
  batch fixes (one previewed transformation for a whole failure class) or
  per-row fixes, in a table with per-row Accept / manual edit / Skip plus
  "Apply AI recommendations" and "Apply N accepted changes". Fixes apply via
  governed MERGE under the caller's identity with a remediation batch id and
  pre-apply snapshot recorded; the rule re-runs after apply and stays red if
  the fix didn't fix. LLM-generated expressions pass a strict scalar-expression
  validator — never raw SQL. MCP parity: propose_quality_fixes /
  apply_quality_fixes. Per-row fixes require a documented key column (never a
  guessed one).
- Metrics Define: a real free-text goal input (the assistant previously
  received a hardcoded goal), a grouped dataset picker with layer badges and
  deliverability warnings, an assistant that finally sees column types + docs,
  and "Suggest metrics" — candidates grounded in Strategic Pillars, the
  Operating Model, and Business Processes, each pre-filling the editor with
  the narrowest right dataset. Honest grounding banner when pillars/OM are
  undefined. MCP parity: suggest_metrics.
- Row/column statistics now shown identically on raw, silver, AND gold data
  previews (one shared implementation).
- MCP discoverability: approved synonym aliases on every tool family's primary
  verbs (KPI/measure→metric, BI/report→dashboard, SOP/business workflow→
  business process, project→big bet, north star→pillar, Google/Microsoft/AWS/
  Snowflake/Databricks→connection, ETL/refresh→sync, …) + a collision lint
  test guarding alias uniqueness across families.
### Changed
- "Workflows" is now displayed as "Business Processes" everywhere user-facing
  (nav, pages, guides, tutorials, PDF export, MCP descriptions). Internal
  routes, ids, and MCP tool names unchanged.

## [os-ui 0.6.3] — 2026-07-27

### Added
- MCP parity for the scheduled-sync engine: `set_dataset_sync` (configure
  "keep in sync" with the same per-source mode/cursor locking the panel
  enforces — Kajabi/Salesforce cursors auto-locked, cursorless resources
  honestly refuse incremental), `sync_dataset_now` (manual/reset trigger,
  verbatim run record, honest lease-skip), and `get_sync_status` (config,
  run history, watermark, quarantine, next scheduled run) — all through the
  same governed store gates as the HTTP routes. Data tab MCP context/guide
  now teach the keep-in-sync path.

## [os-ui 0.6.2] — 2026-07-26

### Fixed
- Metric Preview (#142 close-out): the live diagnosis proved the metric→Cube
  sidecar sync WORKS (~10s end-to-end); the real gap was the pre-save Preview
  querying Cube for a member that cannot exist yet. Unsaved drafts now preview
  via a governed Trino SQL query under the viewer's own identity (honestly
  labelled "live (sql)"); the Cube-served value takes over after Publish.
  Rolling-window shapes state honestly that they have no pre-save preview.
- Metric build `reload()` no longer pings /meta and calls it done — it awaits
  actual schema delivery (bounded ~12s) so builds report delivered vs syncing
  truthfully.
- Cube schema refresh (`schemaVersion`) no longer silently disappears when the
  SQL API is disabled; the model-sync sidecar now prunes models for deleted
  datasets (after successful fetches only) and logs a heartbeat.
- Views for measure-less datasets expose the promised `count` fallback.

## [os-ui 0.6.1] — 2026-07-26

Deferred-hardening release: everything the 0.6.0 audit consciously postponed,
plus same-day fixes for user-reported issues.

### Security
- query-tool and data-runner accept an optional shared service-bearer token
  (chart-generated Secret, constant-time check, opt-in `serviceBearer.enabled`,
  health endpoints open) — network reach alone no longer equals identity.
- User-app pod manifests now assert `runAsNonRoot`; scaffolds emit numeric
  image UIDs (kubelet can't verify names); the live app was rebuilt through
  the governed pipeline and the apps namespace targets Pod Security
  `restricted`.
### Changed
- ~276 API route handlers migrated onto one `withRoute()` wrapper (auth →
  parse → error envelope; per-route status defaults preserved byte-identically;
  ~2,900 lines of hand-rolled boilerplate removed). The security tripwire now
  sweeps the whole route tree: every route must be guarded or on an explicit
  unauthenticated-by-design list. Streaming/OAuth/auth-boundary/protocol routes
  deliberately stay hand-rolled.
- `globals.css` (6,629 lines) split into `app/styles/*` with byte-identical
  emitted CSS (proven by build-output diff).
- Science tab now honors the domain's Science layer (hidden when explicitly
  off; fail-open on unknown); "ML layer" renamed to "Science layer" in the UI
  (internal keys unchanged).
### Fixed
- LLM Gateway "Budget (weekly)" no longer shows a fake $0: it reports real
  7-day EUR spend from the same traces and prices as Monitoring, with honest
  states for unpriced models, unreachable telemetry, and unset budgets.
- Embedded tools: consoles whose SPAs load root-absolute assets (Langfuse and
  Dagster are Next.js apps whose `/_next/*` chunks collided with os-ui's own
  `/_next` behind the `/tools/<key>` prefix and 404'd → blank iframe under the
  overlay header) no longer render an empty frame. The tool registry now carries
  per-tool `ownTab` metadata; such tools (Langfuse, Superset, Dagster,
  Featureform, and WebSocket-bound JupyterHub — previously raw 501 JSON) show
  the Tier-2 "opens in its own tab" card with the tool's own console link.
  Verified-working embeds (MLflow, Cube — relative asset URLs — plus Forgejo and
  LiteLLM) are untouched. New `GET /api/tools/[tool]` reports the embed mode,
  guarded identically to the proxy route (session + per-tool role gate).

## [os-ui 0.6.0] — 2026-07-26

Whole-codebase audit + refactor release (six parallel audits: architecture, security,
dependencies, dead code, docs, tests). No feature changes; structure, security and honesty.

### Security
- Connector egress is deny-by-default for in-cluster targets (bare hostnames, `*.svc`,
  `*.cluster.local`, `localhost`, `::1`, `fe80::/10`) — closes a server-side request
  forgery path from user-supplied connector endpoints; internal hosts now require an
  explicit allowlist entry.
- User-deployed app pods hardened (caps-drop, no privilege escalation, seccomp) and the
  apps namespace gets Pod Security `baseline` + default-deny NetworkPolicies; app scaffolds
  now build non-root images (`nginx-unprivileged`, `USER node`).
- query-tool and data-runner accept ingress only from os-ui; query-tool `/query` enforces
  read-only single statements.
- Client-supplied `viewerRegion` is honored only for admin view-as; live RLS context
  otherwise derives from the session.
- Removed a stale tracked script copy that carried a hardcoded exercise credential
  (credential rotated).
### Changed
- Shared auth boundary (`requirePrincipal`/`errorResponse`), `edit-scope`, and `cron-util`
  lifted to `lib/core` (re-export shims keep all imports working); dataset-schema consumed
  via the `lib/data` index; the two 2k-line MCP tool files split into 19 per-domain modules;
  `app/` pages organized into route groups mirroring the sidebar (URLs unchanged);
  scope/tier/folder helpers consolidated into `lib/core`.
- ARCHITECTURE.md rewritten to the four-ring model (core · infra · tabs · shared services)
  with a verified module and API-directory map.
### Removed
- ~3,700 lines of dead code: 30 unreferenced files (old monitoring drawer, pre-redesign
  panels, retired workbench/tool-embed surfaces), 26 dead exports, the orphaned
  workbench-session route and its config keys, unreferenced brand bitmaps, dead Helm values
  keys, unused pip/npm dependencies.
### Fixed
- dbt-ingestion S3 endpoint pointed at removed SeaweedFS; now MinIO.
- `ML_TRAINER_IMAGE` is actually wired from Helm values into the os-ui deployment.
- The `/agents` route no longer eagerly ships a 298 KB font payload (lazy-loaded on PDF export).
### CI / tests
- GitHub CI now runs the full TypeScript suite, all Python image test suites and the
  license gate (previously build-only). +43 targeted tests: session-crypto verification,
  governance approvals route, role floors, sync tenant scoping, connector error paths
  (401/malformed/429 mid-pagination), web-fetch's first tests, data-runner failure modes.
- Broker images get committed lockfiles (`npm ci`); Docker build context slimmed ~50 MB.

## [os-ui 0.5.99] — 2026-07-26

### Added
- **Kajabi connector with scheduled sync** — a new `kajabi-api` connection template (Supported
  Connectors gallery, own vendor stack, install guide) over Kajabi's public API
  (`api.kajabi.com/v1`, OAuth client-credentials from **Settings → Public API**; the ONE vaulted
  credential is `client_id:client_secret`, never on the record). Mirrors the Salesforce shape:
  hand-built never-throw typed client (`os-ui/lib/connections/kajabi.ts`), real health probe
  (token grant + `GET /v1/sites`), resource discovery (curated documented-resource map — the API
  has no describe endpoint), and the **api-batch sync strategy**: JSON:API pages stream to the
  data-runner `/ingest-rows` with `_loaded_at`/`_batch_id` lineage; first load replaces (creates
  Bronze), incrementals delete-by-batch-id + append with deterministic retry windows. HONEST
  per-resource cursors (`os-ui/lib/connections/kajabi-resources.ts`, enforced in SyncPanel + the
  slice runner): only `purchases` has a true update cursor (`updated_at`);
  contacts/customers/orders/form_submissions are created-at-only (new records; edits need a full
  refresh); transactions/offers/products/courses/forms/tags are full-refresh only; deletes never
  detected; Kajabi publishes no rate-limit contract (429s surface honestly). `api.kajabi.com`
  added to the egress allowlists (lib, chart, connector overlay).

## [os-ui 0.5.98] — 2026-07-26

### Fixed
- **CI status now reads the real run outcome.** Software CI badges read the most-recent run result
  from the Forgejo Checks API; a re-run updates the badge without a pod restart.
- **Repo-secret self-heal.** If a required repo secret is missing it is written on the next build,
  removing a class of silent build failures that required manual operator intervention.

## [os-ui 0.5.97] — 2026-07-26

### Fixed
- **Software commits were silent no-ops.** The Forgejo contents-API `PUT` requires the blob's
  current sha for updates; previous writes omitted it, so every commit after the first returned
  422 and nothing was persisted. Writes are now sha-aware (fetch current sha, pass it on update);
  the pipeline surface is honest about the outcome; and a self-heal pass reconciles any apps left
  in a stale state.

## [os-ui 0.5.88–0.5.96] — 2026-07-25

Batch of features shipped across merge commits `fb9b8ae`, `baf0636`, `1a2e54c`, `83f97fb`, `56c4549`
(see individual commit messages for detail).

### Added
- **Native ECharts dashboards (Tier-1).** Replaces the Superset iframe embed with server-rendered
  ECharts panels queried directly from Cube via the governed SQL API (per-user RLS, no `<iframe>`).
  Tier-2 keeps Power BI / Tableau / Superset as external "open in own tab" links. Dashboard build is
  a 5-stage flow (Define · Design · Build · View · Govern) with a per-stage AI assistant.
- **Monitoring truth.** Agent-run token/cost accounting is now hydrated from the live Langfuse trace
  on read (not a cached estimate); detail expands in the main window with rich agent diagnosis;
  per-model EUR/1M pricing is admin-editable in Models & Providers; real STACKIT pricing wired for
  cost display.
- **FiveTran-style scheduled incremental sync (Wave 1 + Wave 2).** Connectors support full-refresh,
  append (`_loaded_at`/`_batch_id` lineage), and cursor-based incremental modes. A durable sync-runs
  store tracks cursor watermarks and quarantines after 10 consecutive failures. Per-dataset CronJob
  provisioning; sync history and stale-downstream hints in the UI; data-runner append mode. Wave 2
  adds query-tool concurrency guards (schema-gated INSERT-SELECT / MERGE / DELETE-by-batch-id /
  expire_snapshots / optimize).
- **Sovereign app template** — the default scaffold for new Software apps: `AppShell` +
  OS-delegated identity + multi-domain scoping + admin/user-directory + MCP link +
  `build-contract` README. Four template options in the Define picker: Application / Website /
  APIs only / Empty.
- **Software Build-stage epic/story tree.** Epics panel left, build chat right, a General
  super-epic; Design · Build · Test · Review actions per story; honest preview shapes
  (no fake "deployed" state); deployed-rollout fix.

## [os-ui 0.5.46] — 2026-07-19

### Added
- **Analytics backfill** (`POST /api/admin/analytics/backfill`, admin-gated) — writes every live
  governed-dataset Cube model + dbt model into the `analytics` git repo and returns exactly what
  landed. This is the prerequisite that makes the #146 "Cube-serves-from-git" cutover safe: git can
  now be verified to hold *all* live cube models (including runtime ones) before the source is flipped.
- **Metrics alert CronJob** (chart, gated `metrics.alerts.cron.enabled`, default off) — schedules the
  builder+ alert-evaluator via a governed service-principal login (no auth bypass), so metric alerts
  actually fire on a cadence.

### Fixed
- **Analytics repo seed reliability** — the seed hook was `post-install` only, so `--set`-only helm
  upgrades never re-fired it, and its `put_file` calls swallowed non-2xx responses (`curl -o /dev/null`
  without `-f`) — the repo silently stayed empty. Now `post-install,post-upgrade`, fail-loud on any
  non-2xx, and idempotent (201/409-tolerant) repo-create.

## [os-ui 0.5.45] — 2026-07-19

### Changed
- **Refactor (#171, behavior-preserving):** the five per-stage tab assistant routes now share a
  `lib/assistant/stage-route.ts` helper (the cost-capped `assistantComplete` wrapper + honest
  503/402 + defensive JSON parse), removing ~90 lines of duplication while keeping each tab's stage
  set and prompts local. Response shapes, status codes, and errors are unchanged. Also swept two
  grep-proven-dead components superseded by the staged-UX rebuild.

## [os-ui 0.5.44] — 2026-07-19

### Changed
- **Every build tab now shares the staged UX** (the Agent-tab 5-stage pattern, via the
  `lib/core/stages` + `StageShell` core primitive) — a consistent numbered-stage flow with
  per-stage guidance, gated navigation, ✓ on genuine completion, and a **per-stage Sovereign-OS
  AI assistant** focused on that stage:
  - **Data** — Define · Ingest · Refine · Publish · Use (the 1114-line single scroll is gone;
    4 dead files retired).
  - **Metrics** — Define · Refine · Preview · Publish · Monitor (NL-first define, promote folded in).
  - **Dashboards** — Define · Design · Build · View · Govern (shipped in 0.5.43).
  - **Science** — Define · Train · Deploy · Predict · Monitor (gated on real `buildState`;
    trainable-task guard; honest drift placeholder).
  - **Software** — Describe · Build · Preview · Publish · Operate (delivery-team chat + build chat +
    editor unified into Build; real scan/review at Publish; live tool surface at Operate).
  Each tab's create→manage screens are now one continuous flow that opens at the stage matching an
  artifact's real state. Existing behavior and the audited P0 fixes are preserved; this is a
  consistent re-skin over correct engines, not a rewrite.

## [os-ui 0.5.43] — 2026-07-19

### Added
- **Staged-builder core primitive.** The Agent tab's 5-stage pattern is now a reusable OS primitive
  (`lib/core/stages.ts` + `components/core/StageShell.tsx`): numbered stepper, entry-gated navigation,
  ✓ on genuine completion (never faked, clears if invalidated), and a per-stage AI-assist slot. The
  Agent tab consumes it with byte-identical behavior; every other tab adopts it next.
- **Dashboards staged UX** — Define · Design · Build · View · Govern, with a per-stage assistant
  (NL→view/charts, embed-failure explainer). Create→view is now one continuous flow.
- **GCP Admin SDK (Workspace directory) connector** — read-only users/groups/org-units/roles/domains
  via domain-wide delegation (companion to the GCP identity connector).

### Fixed (audit-driven P0 wave — verified against the code, not assumed)
- **Software (security):** the deploy security scan now scans the **live repo tree** — editor commits
  and direct git pushes were previously invisible to it, so a pasted secret could ship behind a clean
  "scan passed" card. Also: app tool calls proxy the live app (or are honestly labeled demo data), the
  promised per-app build chat is now mounted, and review cards survive a pod restart (one builder gate).
- **Data:** phantom Bronze (dot lit with no physical table) now lands through the real verify pipeline;
  warehouse import creates a real dataset (its CTAS never actually worked live before); MCP
  `list_datasets` name collision fixed; transform liveness no longer mislabels a Cube outage.
- **Metrics:** alerts are a real monitor (durable rules + live-value resolution + evaluator) instead of
  a hand-typed demo; explore slices derive from the real dataset; honest sync copy + auto-poll; MCP
  gains `preview_metric` + `promote_metric` and `define_metric` surfaces the sync-pending state.
- **Dashboards:** Cube SQL host/port threaded into the bundle (was hardcoded → empty charts); embed
  guest token now refreshes (embeds no longer blank after 5 min); build report is visible; delete
  cleans up the Superset side.

## [os-ui 0.5.42] — 2026-07-18

### Added
- **#146 analytics-as-code, Phases 3–6 (all flagged, defaults = today's behavior).**
  - *Phase 3:* the Cube model-sync sidecar can read models **from the `analytics` git repo**
    (`cube.modelSync.source: git`; default `os-ui`). Fail-soft: Forgejo unreachable → keeps
    last-written models.
  - *Phase 4:* the dbt build Job (and, documented, the Dagster user-code deployment) can
    **clone the repo** instead of using the baked project (`dbt.projectSource: git`; default
    `image`, byte-for-byte fallback on clone failure).
  - *Phase 5:* the seeded CI workflow now **publishes dbt artifacts** (`manifest.json` +
    `catalog.json`) to S3 on push-to-main — exactly where the OpenMetadata dbt ingestion
    expects them (its flip stays off until artifacts flow).
  - *Phase 6:* a promoted dataset **also becomes a git-backed dbt model** — `.sql` (the
    governed CTAS SELECT) + `schema.yml` (column docs) — behind an additive `gitBacked`
    marker (byte-stable for existing datasets; fire-and-forget; the runtime CTAS remains
    the materialization path).
- **#176 connector egress go-live (config).** The cluster egress allowlist
  (`egressProxy.allowlist`) now mirrors the app-side authoritative list — 29 hosts covering
  every built connector (GitHub, Supabase, Atlassian, Slack, Google, Microsoft Graph/Purview/
  AI-Foundry, SageMaker, GCP identity, Snowflake) — mirrored into `values.stackit-managed.yaml`
  plus a self-contained apply overlay (`deploy/egress-connectors-overlay.yaml`). FQDN
  enforcement is tinyproxy-allowlist-based on this cluster, so one values change covers the chain.

### Fixed
- Removed a stray untracked copy of the deleted `admin-console` template that broke
  `helm template` on fresh checkouts.

## [os-ui 0.5.41] — 2026-07-18

### Added
- **Two read-only cloud key-service connectors (#174 Wave 2).**
  - **GCP identity/IAM governance** — lists projects, IAM policy, and service accounts (the Google peer
    of the Microsoft Entra connector). Auth is a GCP service-account JSON key signed into an RS256 JWT
    (dependency-free, Node `crypto`) and exchanged for a short-lived read-only OAuth2 bearer.
  - **Snowflake governance** — reads `SNOWFLAKE.ACCOUNT_USAGE` (users, roles, grants, login/access
    history) via a key-pair JWT to the SQL REST API; distinct from the existing Snowflake *data*
    connector. Honest caveats surfaced: ACCOUNT_USAGE views lag up to ~2h and queries consume warehouse
    credits.
  - Both keep secrets fully server-side (the private key only ever signs — never on the wire), wire into
    the shared `CONNECTION_HEALTH` registry + executors, and ship install guides. **Going live needs the
    cluster egress allowlist mirrored** (`cloudresourcemanager`/`iam`/`admin.googleapis.com`,
    `<account>.snowflakecomputing.com`) — an operator step; connectors fail-closed until then.

## [os-ui 0.5.40] — 2026-07-18

### Changed
- **Strategic Pillars now use the OS's core promotion/demotion mechanic.** Pillars are **created in My**
  by default and promote **My → Domain → Company** via the same shared `PromoteButton` used by Metrics,
  Dashboards, and Science — with **unshare/demote** back down. This engrains demotion as a **core
  mechanic**: a new shared `components/lifecycle/DemoteButton` + `demoteVerb()` in `lib/core/scopes.ts`
  (Strategy is the first adopter; other tabs can converge on it). Server-side `demotePillar` mirrors the
  core artifact ladder (fail-closed; can't demote below My; Company→Domain is admin-only). MCP gains a
  `demote_pillar` tool and defaults `create_pillar` to My. Big Bets are unchanged — a bet inherits its
  parent pillar's tier by containment, so promoting/demoting the pillar moves its bets.

## [os-ui 0.5.39] — 2026-07-18

### Added
- **OpenMetadata ingestion is live.** The native `metadata ingest` CronJob now crawls the bundled
  Trino/Iceberg lakehouse hourly and populates the Catalog (verified: 14 tables + 2 schemas ingested,
  zero auth errors). Fixed the job's securityContext (the `openmetadata/ingestion` image runs as the
  non-numeric `airflow` user, so a numeric `runAsUser: 50000` is required or the pod fails
  `CreateContainerConfigError`). The buggy query-lineage sub-pass is disabled by default (OM 1.13.0
  `DatabaseServiceQueryLineagePipeline` is missing `includeTags`/`overrideMetadata`).
- **Science tab — source dataset is now a file explorer.** Picking the source data product for a model
  is a `FolderTree` browser over all DLS-scoped datasets (reuses the shared primitive), with a manual
  FQN override kept as a fallback — instead of typing the FQN by hand.
- **#146 analytics-as-code monorepo (Phase 1+2, default-off).** Chart seeds an `analytics` Forgejo repo
  (dbt + Cube + Dagster + validate-only CI), and os-ui dual-writes generated Cube/exposure YAML to it
  fire-and-forget (byte-identical to what the Cube sidecar consumes; nothing reads the repo yet — zero
  behavior change).

### Changed
- **#174 connector hardening.** `testConnection` refactored into a `CONNECTION_HEALTH` registry (mirrors
  the executor registry — new connectors append one line instead of editing a 200-line if-chain), plus a
  per-call egress re-check in `runAllow`. Notion gained a real health probe, in-module secret handling,
  bounded cursor pagination, and 429 backoff. A shared `retry.ts` (capped exponential backoff + jitter,
  honoring `Retry-After`) + bounded cursor-follow pagination applied across Supabase, Atlassian, Gmail,
  Google Calendar, Outlook, and Teams.

## [os-ui 0.5.38] — 2026-07-18

### Added
- **Domain-namespaced Cube identity (back-compatible, zero migration).** Two domains can now each
  name a dataset "Sales" without their Cube models, views, or access policies colliding. A new
  opt-in per-dataset marker (`cubeNamespaced`) selects the identity scheme: **new** datasets get a
  domain-prefixed identity (`<domain>__<slug>` cube name, `<domain>__<View>` view, matching model
  file), while **existing** datasets (no marker) keep their legacy bare-slug identity **byte-for-byte**.
  All identity flows through one central place (`lib/data/metrics.ts`), the access-policy compiler key
  is derived the same way (so a cube never ships without its policy), and legacy resolvers keep any
  stored/hand-written reference working. Cross-domain same-name is now allowed; within-domain
  same-name is still rejected. Verified live against the deployed Cube — the existing Northpeak model
  is untouched.

### Removed
- **Dead component pruned: `admin-console`.** It was chart-only, default-off, already absent from the
  Components registry (superseded by the native Components tab that reads the live Kubernetes API), and
  nothing depended on it. Its Helm template and `values` blocks are gone. A normal apply prunes nothing
  new (it never rendered). Audited alongside it and **kept** (all verified live/used): the STACKIT
  external-secret, Argo CD (software deploy stage), Harbor (image pipeline), and Haystack (RAG
  retrieval) — the registry is now fully honest.

## [os-ui 0.5.37] — 2026-07-17

### Fixed
- **Embedded dashboard charts now render real data.** A chart's dataset was built against Trino's
  iceberg catalog with a `cube` schema, but the Cube semantic views live behind the **Cube SQL API**
  and require a **domain-scoped `bi_<domain>` principal**. Dashboard imports now point the Superset
  dataset at the Cube SQL API as that principal (same one Power BI uses), so an embedded chart
  returns real rows — verified end-to-end against live Cube/Trino. Per-viewer RLS in the guest token
  still applies on top. (Requires the `CUBE_SQL_PASSWORD` env, now wired from the existing
  `cube-sql-secrets` Secret.)
- **OpenMetadata native ingestion is now available (off by default).** A CronJob runs OpenMetadata's
  own `metadata ingest` over the Trino `iceberg` catalog (schemas/tables/columns) plus optional dbt
  models + lineage, so the catalog stops being hollow. Enable via `openmetadata.ingestion.enabled`
  after minting a fresh ingestion-bot token (see `docs/components/openmetadata.md`).

## [os-ui 0.5.36] — 2026-07-17

### Fixed
- **Software apps now have a visible Archive button.** The archive/restore/delete control was
  rendered with `surface="tile"` (which shows nothing) on the cards and was otherwise buried inside
  the detail "Manage" accordion — so there was no discoverable archive button. Archive (or Restore +
  Delete when archived) now sits in the app detail **header**, matching the other tabs; owner or
  domain-admin+ (server-enforced).

## [os-ui 0.5.35] — 2026-07-17

### Fixed
- **Creating a dashboard no longer fails with "only the owner … can edit this dashboard."** New
  dashboards took their id from the name slug, so two dashboards sharing a name (across users)
  collided on one id — "creating" the second was treated as editing the first's (often another
  owner's) record, tripping the fail-closed edit-scope check even for an admin. Each new dashboard
  now gets a unique id.

## [os-ui 0.5.34] — 2026-07-17

### Changed
- **MCP surface + in-product guides brought fully up to date.** The MCP server instructions, tool
  descriptions, and every in-product guide now reflect the current model: **"My" artifacts are yours
  — full rights, no approval** (for builders and their agents); Domain needs domain-admin approval,
  Company needs tenant-admin; the agent write-gate is scope-aware; agents inherit the full Define
  grant set by default; dashboards embed live; `create_software` takes a `surface` (ui/api/both);
  Console + Admin are builder-visible. Corrected the `create_dashboard` schema and role/approver
  wording throughout.
- **Official end-user guide refreshed + PDF regenerated** to match — governance model, agents
  capability model, live dashboards, Console/Admin, software surface + archive.

## [os-ui 0.5.33] — 2026-07-17

### Added
- **Software apps get a "Show archived" toggle** and full archive → restore/delete lifecycle on the
  list, matching every other tab (the backend was already there; the list affordance was missing).
- **Apps can declare their surface.** An app can set `surface: ui | api | both` in `app.yaml` (or via
  `create_software`), and that declaration wins over auto-detection.

### Changed
- **A UI app is no longer mislabelled "API."** Surface auto-detection now recognizes many more UI
  shapes — Streamlit/Gradio/Dash/Flask+templates/FastAPI static mounts, `templates/`/`static/` dirs,
  a top-level `index.html`, and Dockerfiles that expose a web port and run a serve command.
- **Lower LLM cost on the "Talk to…" copilots.** They now run on the standard model first and only
  escalate to the reasoning model when an answer looks weak — cutting the reasoning tier's share of
  token spend substantially while keeping answer quality. Admin-configurable (`TALK_COPILOT_TIER`,
  `TALK_ESCALATE_TO_REASONING`, `TALK_KNOWLEDGE_TOPK`).

## [os-ui 0.5.32] — 2026-07-17

### Fixed
- **Agents (and builders) have full rights over their own "My" artifacts — no admin approval.** The
  agent write-gate held EVERY write for review at the common `read-propose` preset, ignoring scope,
  so an agent creating a personal dataset/file/knowledge/metric/connection was wrongly queued. The
  hold is now scope-aware: **My → direct** (run as the builder, whose rights + ownership are the
  authority), **Domain → domain-admin approval**, **Company → tenant-admin approval**. Human create
  paths across all nine types were verified already ungated for builders.
- **Software apps no longer get stuck on "Awaiting review" after approval.** Apps approved before the
  0.5.30 write-back were orphaned (approval decided, app never transitioned). They now self-heal on
  load — an app in review whose approval is already decided flips to live (or preview if rejected),
  durably — which also prevents any future orphan.

### Deploy
- Live Superset now runs with `ENABLE_PROXY_FIX` so embedded dashboards render inside the OS
  same-origin proxy instead of a blank frame (applied to the running cluster).

## [os-ui 0.5.31] — 2026-07-17

### Added
- **A consistent "needs approval" experience across the whole OS.** Whenever an action files an
  approval request (promote/certify Files, Data, Knowledge, Metrics, Dashboards, Science; software
  deploy), you get one calm confirmation — "Request filed — awaiting approval to Domain/Company" —
  with a **Go to Policies & Approvals →** button that deep-links to and highlights the exact request.
  If you're an admin who can approve it, an **Approve now** button approves it inline (fail-closed:
  non-approvers never see it; the server re-checks).

### Changed
- **The Agent-tab PDF reports are now on-brand.** The Run "Results Report" and Evaluate "Evaluation
  Report" are fully redesigned to the datamasterclass style — embedded Marcellus/Rubik/Oswald/Fraunces
  fonts, a gold-lotus cover, gold section rules, styled tables, and a running footer. Same content,
  far better looking.

## [os-ui 0.5.30] — 2026-07-17

### Fixed
- **Agents added from a template now inherit datasets granted afterwards.** Root cause of "granted
  in Define but the agent still gets denied `query_data`/`get_dataset`": adding a template agent
  froze its tool set to a snapshot of the grants at that moment, so any dataset granted *later* in
  Define never reached it. Template agents now inherit the growing grant pool like blank agents do —
  every agent defaults to the full set of the system's Define grants, with per-agent narrowing still
  available. (The data-authorization layer itself was verified healthy end-to-end.)
- **Approving a software release in Policies & Approvals now clears "awaiting review."** The
  governance effect had no handler for software deploys, so an approval updated the queue but never
  the release. Approve now takes the release live; reject returns it to preview — durably, from
  either entry point.

### Changed
- **The Software builder uses the shared progress stepper** (same as Agents Build/Run): the real
  pipeline stages — Scaffold → Build image → Publish → Deploy → Live — light up in turn.

## [os-ui 0.5.29] — 2026-07-17

### Fixed
- **Dashboards now embed live instead of falling back to the offline mock.** Creating/opening a
  dashboard imported it into Superset via a bundle whose `extra` and chart `params` were emitted as
  JSON strings; the deployed Superset version needs those as objects, so every import 500'd and the
  dashboard was never created ("… not found in Superset"). Both are now emitted as YAML mappings —
  verified end-to-end against live Superset (import → embedded UUID → guest token). Existing
  dashboards self-heal on next open (the build-on-open now succeeds). Also made the offline-mock
  hint honest (it no longer always claims Superset is unreachable).

## [os-ui 0.5.28] — 2026-07-16

### Fixed
- **Write access granted in Define now actually reaches the agents (and Files can be granted write).**
  Previously, setting a capability to read+write in Define — even system-wide — still left every
  agent read-only in Design, so writes like uploading a file or creating a dataset were denied at
  run time. Now each agent **inherits exactly the rights the team was granted** (read+write as
  granted) by default, and a per-agent capability carries its write tools; narrowing per agent is
  still possible. **Files** also gained the Read / Read+propose / Read+write selector in Define, so
  file-writing agents (e.g. `upload_file`) work. A hard invariant guarantees an agent can never
  exceed the team's grants.

## [os-ui 0.5.27] — 2026-07-16

### Added
- **A shared, elegant progress indicator across the OS.** The polished progress stepper from the
  Agents Build phase (a determinate bar with each step lighting up — gold while active, teal when
  done, red on failure, with live commentary) is now a reusable primitive, and the **Run** phase
  uses it: a team run shows each agent progressing in turn instead of a bare spinner. This is the
  new house style for long-running operations; other slow surfaces will adopt it next.

## [os-ui 0.5.26] — 2026-07-16

### Changed
- **Simplified the Agents Design stage:** removed the separate "Short name (optional)" field per
  agent. An agent's **Name / Role** is now its label everywhere — the Run and Evaluate node cards,
  the multi-agent graph, and both PDF reports. One name, no duplication.

## [os-ui 0.5.25] — 2026-07-16

### Changed
- **Console is now available to builders** — they get the governed Query surface (Lakehouse SQL
  runs through Trino with the caller's OPA row/document-level security). The raw Shell and the
  unscoped Cube query mode remain admin-only, in both the UI and the API.
- **The Admin tab is now visible to builders, filtered to what they can actually use.** Every
  tenant-admin tile (Users, Security, Models, Backups, Cost, tenant Settings, …) stays admin-only
  and hidden; a builder sees a single tidy "My Settings" self-service tile. Deeper Admin sub-pages
  redirect non-admins back to the overview. Tile visibility is fail-closed (default-deny).

### Security
- **The raw terminal shell is admin-only by default** (`terminal.allowedRoles: ["admin"]`, env
  `TERMINAL_ALLOWED_ROLES`). Previously the token endpoint accepted builders; now that Console is
  builder-visible, the operator shell is locked to admins by default and remains admin-configurable.

## [os-ui 0.5.24] — 2026-07-16

### Added
- **Optional short name per agent.** In Design you can give any agent a friendly short name; it
  carries through the Run and Evaluate node cards, the multi-agent graph, and both PDF reports.
  The agent's identity/id is untouched and `system.yaml` stays byte-for-byte identical when no
  short name is set.
- **Build-phase progress indicator.** Building a team now shows a determinate progress bar that
  walks the real provisioning phases (scaffold → tools & grants → wire graph → traces → commit)
  with live commentary, then settles on the actual outcome — every stage ticked on success, or the
  failing step marked, straight from the build report.
- **Run — "Download PDF Results Report":** exactly what's on the Run screen (summary, final output
  with real tables, per-agent results), nothing else.
- **Evaluate — "Download PDF Evaluation Report":** opens with the multi-agent graph, then the
  on-screen evaluation content, then Appendix 1 Results, Appendix 2 Define-stage settings, and
  Appendix 3 each agent's description. Both reports reuse the Workflow-export PDF engine.

## [os-ui 0.5.23] — 2026-07-16

### Fixed
- **A Define grant is now automatically a usable capability, for every type.** Granting a resource in
  "What your team can use" surfaces its capability chip on the agent card by default and provisions
  the matching tools — this fixes Files and goals (which never surfaced), and a latent Connections
  case (the chip vanished when external connectors were off). Runtime authorization, folder/plan
  grant resolution, and access-level caps were already correct.
- **Files search reliability:** the file embeddings now enforce the index's vector dimension (a
  mis-pointed embeddings model could otherwise make files silently unsearchable) — matching the
  knowledge pipeline. Added end-to-end retrieval + grant-scoping tests for Knowledge and Files, and
  a test that Data surfaces the real table name to agents (no guessed FQNs).

## [os-ui 0.5.22] — 2026-07-16

### Added
- **Every action now visibly confirms itself.** A new OS-wide feedback pattern (a tasteful toast +
  a busy/disabled button state) makes button presses *feel* like they did something: async buttons
  show a spinner and disable while working (no double-submit), then a clear success — or error —
  confirmation. The agent-builder **"Add to my team"** (which stored silently) now confirms and
  takes you to Design; and promote/certify, create-system, approve/reject, save-metric, and
  compile-guardrails all confirm on press.

## [os-ui 0.5.21] — 2026-07-16

### Fixed (governance)
- **A builder can propose promoting an artifact to Domain, and it's reviewed by a domain admin** —
  not by another builder. The Files and Data promote requests were routing approval to the wrong
  role (defaulting to builder), and a personal Knowledge entry could be self-promoted by a builder;
  all now correctly require **domain admin+** approval. The Files action reads "Propose to Domain →"
  with a clear "awaiting a domain admin's approval" pending state. (Owner still proposes their own
  artifact regardless of role; only the approver gate changed.)

## [os-ui 0.5.20] — 2026-07-16

### Changed
- **Tenant admin can manage all Domain and Company artifacts, across every domain** — view, edit,
  archive, restore, delete — via one scope-aware permission rule applied to every tab.

### Fixed (governance / privacy)
- **Personal ("My") artifacts are strictly owner-only.** A platform admin or domain admin can no
  longer view or manage another user's personal datasets, files, dashboards, connections, agent
  systems, knowledge, workflows, science models, pillars, or **personal folders**. (Previously an
  admin could reach some of these.)
- **Creating a Domain folder now requires domain admin (or platform admin).** A builder/creator can
  no longer create domain-scoped folders (server-enforced 403), and the "New folder" affordance for
  the Domain root is hidden from them in Files/Data/Metrics. Personal folders are unchanged.
- Promotion/approval paths are unaffected (a builder still proposes; domain admin+ approves).

## [os-ui 0.5.19] — 2026-07-16

### Changed
- **MCP surface synced to the current product.** Tool descriptions, prompts, instructions, and the
  per-tab briefs now consistently use My/Domain/Company (promote→Domain, certify→Company), name the
  **Operating Model** (7 sections), and teach the agent **grant schema** (`commit_agent_files`:
  Context vs Plan items, per-item access levels, folder grants). Connector templates and
  `create_big_bet`'s required pillar were already correct. No tool identifiers changed.
- **Agent grant-picker Plan Items** now read "Operating Model" (matching the tab rename).

## [os-ui 0.5.18] — 2026-07-16

### Changed
- **Official guide refreshed** (`docs/Sovereign-Agentic-OS-Guide.md` + PDF) to the current product:
  My/Domain/Company vocabulary, the Operating Model, the shared folder UX, the full connector
  catalogue, the interactive agent-grants surface, per-agent Evaluate context, and Big-Bets-under-a-pillar.

### Internal
- **Refactor (#171 phases C–D, behavior-preserving):** cross-tab imports routed through public tab
  barrels; two barrels widened for genuinely-public server-side symbols. No behavior change; client
  bundles kept free of server-only modules (verified by the production build). tsc + tests + build green.

## [os-ui 0.5.17] — 2026-07-16

### Added
- **Strategy pillars and Big Bets can now be granted to an agent team** as read-only context,
  completing the Plan Items group in "What your team can use" (alongside Workflows and the
  Operating Model). Granting a pillar or bet provisions its governed read tools
  (`get_pillar`/`get_big_bet`), DLS-scoped to what the caller may view — the same governance the
  Strategy and Big Bets tabs use.

## [os-ui 0.5.16] — 2026-07-16

An interactive agent-grants surface, four cloud governance/ML connectors, and an honest
Components registry.

### Added
- **"What your team can use" is now interactive.** Per item, choose **read-only ·
  read + propose · read + write** (a clear labelled selector — no more ambiguous toggle),
  capped by the agent system's overall access setting (locked at read-only or full-in-scope;
  otherwise downgrade-only, explained inline). Grants are grouped into **Plan Items** (Strategy ·
  Big Bets · Operating Model · Workflows) and **Context** (Knowledge · Files · Data · Connections ·
  Metrics), with prominent category headings. **Workflows and the Operating Model are now genuinely
  grantable** to a team (Strategy and Big Bets remain labelled for a later pass).
- **Cloud governance / ML connectors — Microsoft Entra · Purview · Azure AI Foundry · AWS
  SageMaker.** Read-only, governed (identity, catalog/lineage, model deployments, ML endpoints/jobs).
  SageMaker uses a dependency-free, test-verified AWS SigV4 signer; secrets are write-only. Setup
  (Azure app registration / read-only AWS IAM keys) is documented as the operator's step.

### Fixed
- **Files folders now appear in the agent grant picker** (the Files feed returns its scoped folders).
- **Components tab tells the truth.** Trino (not DuckDB) as the query engine, the real runtimes
  (agent-runtime, data-runner) added from what the chart actually deploys, mock-model marked
  local-dev-only, and versions corrected.

## [os-ui 0.5.15] — 2026-07-16

Consistent folder UX across every context tab, deep links that open the actual item, five
messaging/calendar connectors, and Big Bets that always sit under a pillar.

### Added
- **Messaging & calendar connectors — Slack · Gmail · Google Calendar · Outlook · Teams.** Real,
  governed, hand-built (reads auto; sending a message/email is approval-gated and never automatic;
  deletes blocked; secrets write-only). Each ships an install guide; creating the Slack app /
  Google OAuth client / Azure app registration is the operator's step, and OAuth token-refresh is
  a documented follow-up.
- **Evaluate deep links open the real item.** The per-agent "context used" links now open the
  actual dataset / doc / file / metric / connection (via `?focus`), switching scope so it's visible.

### Changed
- **One folder UX on every context tab.** Data, Metrics and Knowledge now use the same shared
  layout as Files (a factored `FolderLayout`): a scope segment + one active-scope folder rail +
  the grid. Knowledge's redundant three-lane view is gone — the scope tabs alone drive it.

### Fixed
- **Folder rail no longer overlaps the tiles** on Data and Metrics (a min-width overflow in the
  grid layout).
- **A Big Bet must sit under a Strategic Pillar.** Creation now requires a pillar from both entry
  points (the Big Bets "New" panel and "New bet under this pillar" from Strategy) and via MCP;
  existing unlinked bets are grandfathered.

## [os-ui 0.5.14] — 2026-07-16

One consistent scope vocabulary, a clearer Operating Model, sharper folder handling, and a
per-agent view of the context each agent actually used.

### Added
- **One scope vocabulary across the whole OS: My · Domain · Company.** "Shared" → **Domain**,
  "Marketplace" → **Company**, everywhere, driven from one place in core (`lib/core/scopes.ts`).
  Promote reads "Promote to Domain"; certify "…to Company". Display + verbs only — no stored
  value, policy key, or route changed. (The Marketplace *storefront* keeps its name.)
- **Operating Manual → Operating Model.** The tab and its three scopes are now "My / Domain /
  Company Operating Model", and each holds a fixed set of sections: **General · Strategy ·
  Business · Organization · Architecture · Data · Glossary** (existing content migrated into the
  closest new section; nothing lost).
- **Evaluate shows what each agent actually used, per agent.** The "context used" panel now
  attributes artifacts per agent, each a clickable deep link, and shows how it was used
  (tool + read/retrieved/written + a short args hint). Errored/inferred items stay honestly marked.
- **Folder Rename.** A "Rename…" action on the folder ••• menu (in-place leaf rename), across
  Files · Data · Knowledge · Metrics.

### Fixed
- **Folders show only the root that matches the active scope.** No more empty "Shared folders"
  section under My (or vice-versa) — the rail and pickers render just the active-scope root, the
  same way on every tab.
- **Archive is available on every folder you see** — implicit folders (made only by moving items
  in) now materialise a registry row on demand so Archive/Rename/Move always appear.
- **Big Bets: Archive is easy to find** — moved from the bottom of the detail page into the detail
  header, next to Edit (Restore/Delete when archived; owner/admin only).
- **Data explore: the Bronze/Silver/Gold picker is colour-coded per tier** with a clear selected
  state; the highest available layer stays selected by default.

## [os-ui 0.5.13] — 2026-07-16

Folders + lifecycle become one shared core primitive across the context tabs; four real
service connectors; and a batch of Agents-builder and Big Bets fixes.

### Added
- **One shared folder + archive/restore/delete primitive across Files · Data · Knowledge ·
  Metrics.** A core `ArtifactAdapter` registry + a single folder-lifecycle orchestrator (mirrors
  the warehouse-provider registry): folder logic and the archive→delete/restore lifecycle are
  written once in core and each tab registers a thin adapter — no per-tab divergence. Metrics gain
  folders too. Moving a folder now carries its contents; archiving a folder cascades to the items
  inside (with a clear warning; move items out first to keep them active); physical delete is
  archived-only, per-item permission-checked.
- **Four real, governed service connectors — GitHub · Supabase · Notion · Atlassian.** Hand-built
  typed API clients on the Airflow reference pattern (reads auto; writes approval-gated;
  destructive ops blocked; secrets write-only). Notion's tool execution is now real (was a mock).
  `runAllow` moves from an Airflow-only branch to an executor registry.

### Fixed
- **Moving a file now lands it in the destination folder.** The folder rail + move picker are tied
  to the active My/Domain scope, so a move can only target a valid (tier-bound) root — the moved
  file no longer vanishes. The folder "Move" action is a tree picker, not a text field.
- **Big Bets: "Show archived" toggle** — archived bets were unreachable; they now appear (dimmed)
  with Restore + Delete via the shared lifecycle controls.
- **Agents Simple builder:** always opens on Define with no pre-set phase checkmarks; "What your
  team can use" lists each item once (no My/Shared duplication); an agent's editable role is its
  name and templates prefill it; Simple mode auto-connects agents linearly (Developer rewiring
  still wins); rebuilt capability picker — recommended capabilities prefilled, a described
  per-domain picker, selected chips shown in a box (click to explain, ✕ to remove).

## [os-ui 0.5.12] — 2026-07-16

Connector wave (batch 1): operational databases, a grouped/searchable Connections tab, and a
proper folder picker.

### Added
- **Operational-database connectors via Trino — PostgreSQL · MySQL · SQL Server · MongoDB.**
  Real, governed, federated (reuse the warehouse framework). Deep-researched per engine (Trino
  476 catalog config, identifier rules, discovery, type mapping, pushdown notes); credentials
  vaulted via `${ENV:}` (Mongo's whole connection URL is the secret — nothing inlined); one
  Installation Guide each. Meets the CONNECTOR-STANDARD Definition of Done.
- **Connections tab: grouped by type + search.** Supported Connectors now group into 11
  categories (Messaging · Calendar · Code & DevOps · Docs & Knowledge · Operational databases ·
  Data warehouses · Data ingest · Enterprise apps · Orchestration · Catalog · LLM providers)
  with a live search bar; the 4-section IA intact.

### Fixed
- **"Move to folder…" is now a folder-tree picker, not a text field** (Data · Knowledge ·
  Files) — browse and click the destination folder, with inline New-folder, like a file explorer.

## [os-ui 0.5.11] — 2026-07-16

Folders, end to end — the agent-builder folder-grant browse-tree (completes #175).

### Added
- **Agent builder: grant folders or items via a browse-tree.** In "What your team can use",
  Data · Knowledge · Files now render a `FolderTree` with tri-state checkboxes — tick a
  **folder** to grant everything in it (and future contents), or tick individual **items**.
  A folder grant (`ArtifactGrant.folder`) resolves to the folder's contents at run time
  (late-binding — add an item later and the team gets it next run), capped by a budget, and
  **every resolved item is still per-item DLS/OPA-checked** — so a folder grant is provably a
  *subset* of what the owner could grant, never a widening. `system.yaml` stays byte-stable
  when no folder grant is present.

This closes the full folder feature: create folders on Data/Knowledge/Files → file items into
them → grant folders or items to agents by checkbox.

## [os-ui 0.5.10] — 2026-07-16

Folder management for Data/Knowledge/Files + "context actually used" in Evaluate.

### Added
- **Folders on Data · Knowledge · Files.** Create folders, move items into them (single +
  multi-select), and navigate a folder tree per tab. Governed (`canManageArtifact`), folders
  persist even when empty, and Files' old implicit rail is reconciled to explicit folders with
  zero migration. Built on a shared primitive (`lib/core/folders.ts` pure algebra +
  `lib/folders/` governed store + `components/core/FolderTree.tsx`). *(The agent-builder
  folder-grant browse-tree — checkbox folders or items — is the next wave.)*
- **Evaluate: "Context actually used" per run.** Each agent's Evaluate/Run view now shows the
  real artifacts it consumed — data · files · knowledge · metrics · connections — with
  read/retrieved/written, per-agent and a run-level roll-up, each chip deep-linked to its tab.
  Plus a **granted-vs-used** strip flagging "dead grants" (granted but never used). Derived
  from the already-persisted tool-call trace; honest about inferred (`query_data`) vs captured.

## [os-ui 0.5.9] — 2026-07-16

Internal refactor — **no user-facing change** (behavior-preserving; 2417 tests green).

### Changed (structure/docs/heal)
- **Documented** 13 previously-undocumented `lib/` modules (READMEs) + refreshed
  `ARCHITECTURE.md` to the actual state.
- **Contract barrels** — added `index.ts`/`schema.ts` to the 13 tab modules that lacked
  them (off the `connections` reference template), so every module exposes a clean public
  API (additive; no importers changed yet).
- **Layering fix** — moved the Forgejo client type to `lib/infra`, removing the one
  `core → tab` upward-import violation.
- Removed the orphaned `ContextPanel.tsx` (dead after the workflow Context sub-tab removal).

_(The deeper structural moves — routing cross-tab imports onto the barrels, extracting
shared code to core, relocating external clients into `lib/infra`, and the components
folder reorg — continue incrementally under #171, gated by the test suite + `next build`.)_

## [os-ui 0.5.8] — 2026-07-16

Big Bet solution wizard, self-service model providers, simpler agent tooling, and a real
Superset embed fix.

### Added
- **Big Bet solution wizard (Phase 3).** A 3-step wizard (Anchor workflow · Components ·
  Context) with attach-existing / create-new deep-links, plus **connect-mode** on the
  interplay canvas (click source → target → relation). New governed write API + MCP tools
  (`set_bet_workflow`, `attach_bet_component`, `wire/unwire_bet_components`,
  `get_bet_solution`). (software/connection are attachable by id today; the browsable
  picker for those two is a follow-up.)
- **Models & Providers — self-service (MVP).** Durable model persistence
  (`store_model_in_db`), a provider-grouped catalog, and an "Add provider" wizard
  (OpenAI-compatible + STACKIT live; Azure/Bedrock scaffolded). Credentials are write-only
  secrets. Model list pruned to the STACKIT set.
- **Connector Design Standard** — `docs/CONNECTOR-STANDARD.md`, the high quality-bar every
  new connector must meet (governance, write-only secrets, federate-first-party-MCP rule,
  lifecycle, tests, DoD checklist).

### Changed
- **Agent builder: per-agent tooling simplified.** Each agent defaults to **Auto** (the OS
  picks tools from its job + the team's resources); optional plain **capability chips**
  (Read data · Search knowledge · Use a connection · …) that only appear for what the team
  was granted; Developer view keeps the raw tool list.

### Fixed
- **Superset dashboards now embed same-origin.** They failed because Superset sends
  `X-Frame-Options: SAMEORIGIN` (cross-origin iframe blocked) and the dashboard was looked
  up by title. The embed now routes through the OS's same-origin `/tools/superset` proxy
  (no CSP/CORS/cookie issues), matches the exact title only (no wrong-dashboard fallback),
  and enables Superset ProxyFix so prefixed URLs resolve. (Needs a published dashboard in
  Superset + a browser check to confirm the render.)

## [os-ui 0.5.7] — 2026-07-16

Big Bet solution canvas, a real "members-only" fix, and Governance consolidation.

### Added
- **Big Bet solution-design canvas (Phase 2).** The bet detail now opens on a **Design**
  view: a banded **interplay canvas** (Anchor workflow ▸ Components ▸ Context) with typed,
  labeled edges (dashed for `triggers`/`monitors`), click-through to each artifact's tab,
  and a read-only anchor-workflow swimlane. Value tracking moves under a **Value** tab,
  untouched. (Wizard + write path come in Phase 3.)

### Fixed
- **Big Bet components no longer show "🔒 members only" for everyone.** They were resolved
  through an in-memory registry that resets on every pod restart; after any redeploy all
  components (even for an admin) fell back to "members only". They now resolve from the
  **durable per-tab stores** with the real viewer gate — real titles across restarts, admin
  sees all, genuine cross-domain restrictions preserved — plus an honest **"unavailable"**
  state for a truly-missing artifact.

### Changed (Governance → Policies & Approvals consolidation)
- Deleted the orphaned duplicate **Users** panel (Admin owns user administration).
- **Audit** now writes through to the persistent `os-audit` store (one durable trail that
  survives restart), keeping the hash-chain integrity check.
- **Egress** allowlist consolidated onto Admin → Security's real store.
- **Cost caps now actually enforce** — checked at the assistant-completion chokepoint
  (over-cap → 402, model never runs); honest caveat that self-hosted spend reconciles via
  live LiteLLM accounting.

## [os-ui 0.5.6] — 2026-07-16

MCP surface brought up to date with this session's capabilities; workflow-detail tidy.

### Added
- **MCP: Operating Manual tools** — read/update/list-versions/restore the My · Domain ·
  Company operating manual, governed per scope.
- **MCP: pillar `personal` (My) scope + full pillar lifecycle** — `create_pillar` accepts
  the personal scope (creator-floored; per-scope create rights enforced in-lib); new
  `archive_pillar`/`unarchive_pillar`/`delete_pillar`/`promote_pillar`/`restore_pillar_version`.
- **MCP: Big Bet lifecycle** — `archive_big_bet`/`unarchive_big_bet`/`delete_big_bet`/
  `restore_big_bet_version`, plus `create_big_bet` now requires a real, viewable `pillarId`
  (containment; dropped the stub pillar/metric defaults).
- Refreshed the MCP orientation NAV line + strategy/knowledge guides to the current nav
  (Console, Govern, Policies & Approvals, Operating Manual tab, Workflows as its own tab).

### Changed
- **Workflow detail: removed the "Context" sub-tab** (the pinned/retrieved context layer) —
  trimming the detail toward the planned two-view layout.

## [os-ui 0.5.5] — 2026-07-15

Navigation restructure + Big Bet solution-blueprint foundation.

### Changed
- **Navigation is now five tabs per section.** **Console** (Terminal + Query merged into
  one admin page with a Shell | Query switch) joins **Build**; the **Admin group is
  dissolved** — the Admin tab moves into **Govern** (renamed from Monitor), and About /
  Licenses moves into **Entry** (readable by everyone, for transparency). The
  **Governance** tab is renamed **Policies & Approvals** (route unchanged; page content
  unchanged — the consolidation is separate). `/terminal` and `/admin-query` redirect to
  `/console`.
- The Operating Manual's personal scope now reads **"My Operating Manual."**

### Added (foundation, not yet surfaced)
- **Big Bet solution-blueprint model + store** (Phase 1) — typed interplay edges
  (`consumes/produces/triggers/feeds/monitors`, kept separate from build-order
  `dependsOn`), an anchor-workflow role, and governed store setters
  (`setBetWorkflow`/`wireComponents`/`getSolution`/…), versioned through the existing
  mirror. Stored on `blueprint` (the existing free-text `solution` field is untouched).
  The wizard + interplay canvas that use it come in later phases.

## [os-ui 0.5.4] — 2026-07-15

Operating Manual gets its own tab; Strategy/Big-Bet foundations; admin tidy-up.

### Added
- **Operating Manual is its own top-level tab** (Plan group, after Big Bets) with a
  **My · Domain · Company** switcher, governed per scope: My = owner-only; Domain =
  domain-admin+ edit / domain read; Company = admin-only edit / everyone read. Reuses
  the domain-knowledge card + version history for all three. Removed from the Workflows
  tab (Workflows is workflows-only again); Knowledge stays reference-only.
- **My/Domain/Company tiering for Strategic Pillars + Big Bets.** Pillars gain a personal
  **My** tier on top of Domain/Company (`personal|domain|tenant`); bets inherit their
  pillar's tier by containment. Both tabs get a My·Domain·Company segment. Governance:
  My=owner, Domain=Builder+/domain-admin, Company=Admin; promote My→Domain→Company.
- **Full lifecycle for pillars + bets** — archive → restore / physical-delete (confirm
  popups) + version history, via the shared lifecycle components. Deleting a pillar with
  linked bets is blocked (unlink first); bets are never cascaded.

### Fixed / Changed
- Removed the duplicate **Components** quick-link from the Admin overview (it has its own tab).

## [os-ui 0.5.3] — 2026-07-15

Workflows + builder polish (follow-up to 0.5.2).

### Changed
- **Domain Operating Manual moved to the Workflows tab.** The domain operating-manual
  card (overview/glossary/goals/context) now renders at the top of the Workflows tab,
  where it belongs — above the workflow list. The **Knowledge tab is now reference-only**:
  personal/certified markdown entries + Talk-to, for adding additional knowledge as needed.
  Pure relocation — same `/api/knowledge/domain` wiring, schema, and edit gate. (#164 Phase 2, Domain scope.)
- **Agent builder: "What your team can use" moved to the bottom of the Define phase**
  (from the top of Design). Define now reads goal → deliverable → resources, so the team's
  allowed context is the closing step of scoping the job, before you design the team.

## [os-ui 0.5.2] — 2026-07-15

Workflows: richer actors, a standalone tab, PDF export, and an MCP how-to guide.

### Added
- **Actors registry in workflows.** Five actor categories — Human · Software · Agent ·
  **Customer** · **Partner** — each a first-class described entity (name · category ·
  description) defined once in a new **Actors** tab and chosen per step from a dropdown
  (with an inline "＋ New actor"). Customer and Partner are *external* actors, rendered
  as dashed, muted swimlane lanes. Back-compat: existing workflows derive a registry
  from their steps. The `author_knowledge` MCP tool gained the 5 categories + a
  workflow-level `actors[]`.
- **Standalone Workflows tab.** Workflows moved out from under Knowledge into their own
  top-level tab (Plan group, right after Big Bets). Knowledge is now knowledge-only
  (domain manual + personal entries).
- **Workflow PDF export.** An "Export PDF" button (top-right of the workflow detail)
  produces a PDF that leads with the swimlane visual flow on page 1, then the full
  workflow — actors with descriptions, ordered steps (actor, inputs/outputs, rules,
  know-how), and handover/gaps. Reuses the OS's existing jsPDF pipeline.
- **"How to use this MCP" guidance.** `get_guide()` with no argument now returns a
  role-aware orientation (governance model, the three first moves, the pathway list,
  the role summary), also exposed as `sovereign-os://guide/how-to-use`.

## [os-ui 0.5.1] — 2026-07-15

Metrics-tab polish — two surgical fixes, no backend/chart change.

### Fixed
- **Newly-defined metric no longer shows "Cube failed".** During the ~5s window
  after Define, the model-sync sidecar hasn't yet pushed the measure to Cube, so a
  resolve returns "not found for path" — which `buildMetric` already fail-softs to
  `pending: true`. But `BuildRowsView` ignored that flag and rendered a hard
  `✗ Build failed` beneath the "saved, syncing" banner. It now shows `⟳ Build
  syncing` and per-row `⟳ … syncing — resolves shortly` while pending, never a hard
  ✗. The sync path itself was verified healthy end-to-end (sidecar → `.cube.yml` →
  Cube `/meta` → governed `/load` 200); this was purely a mislabel.
- **Metric tile domain chip no longer wraps across several lines.** The source-domain
  chip had no `nowrap`, so a long domain name broke mid-word and cramped the tile.
  It now stays on one line and ellipsizes (full name in the hover title), and tiles
  are slightly wider. CSS-only, so every tab's domain chip benefits.

## [os-ui 0.5.0] — 2026-07-15

Connectors deepened into real per-engine services, a real Science training runtime, and
OpenMetadata write-back. `tsc` clean; **2336 tests pass**. Pieces needing a live source /
cloud creds are labeled honestly, not faked.

### Feature — real per-engine warehouse connectors (not a generic template)
- Each warehouse provider is now genuinely engine-specific: **identifier casing/quoting** (Snowflake upper-folds + quotes; BigQuery/Databricks/Fabric preserve; Glue lower), **native discovery forms** (Snowflake `SHOW TERSE SCHEMAS IN DATABASE`, Fabric honestly *none* → operator-configured OneLake locations), **engine-aware import type-casts** (VARIANT/STRUCT/ARRAY/MAP/GEOGRAPHY → sane Iceberg types via `buildTypedImportCtas`, with lossy-cast warnings), and real **guardrail notes** (BigQuery bytes-scanned billing; Databricks Unity-is-Starburst-only → prefer Thrift/Glue; Glue IRSA/partition-projection; Fabric experimental).
- **Connections UI**: the single "External data warehouse" card is now **five real cards** — Snowflake · BigQuery · Databricks/Delta · AWS Glue/Athena · Microsoft Fabric/OneLake (experimental) — each Connect pre-set to its platform. **Every** connector (warehouses + Drive/OneDrive/Notion/Airflow/OpenMetadata) now has an **Installation Guide** button (prerequisites · steps · what the OS does).

### Feature — Airflow deepened (operate · observe · retrieve)
- From 3 tools to **12**: `list_dag_runs`, `get_task_instances`, `get_task_logs`, `get_xcom`, `list_datasets`/`get_dataset_events` (Read); `pause_dag`/`unpause_dag`/`clear_task` (Write-approval, honoring the DAG allowlist); plus the existing list/trigger/get-run. v2-first with v1 fallback. (Airflow's REST API operates *existing* DAGs — it cannot author DAGs; large outputs land in a warehouse the OS reads via its connectors, not XCom.)

### Feature — Science training runtime (Phase 2/3)
- A real, governed **on-platform training Job** (`images/ml-trainer` + a `batch/v1` Job builder + submit/poll state machine): ＋New model → Define → **▶Train** trains sklearn from a governed **Gold** product (read as a least-privilege Trino principal), MLflow-tracks, uploads a KServe-servable artifact, and a per-model InferenceService serves it. The os-ui RBAC now permits `batch/jobs` (gated on `ml.enabled`). Live train E2E needs a real Gold product + the deployed job (a cluster step); the code + chart are complete and unit-tested.

### Feature — OpenMetadata Phase-2: integrity-safe write-back (flag-gated off)
- Scoped **additive** write of OS-produced assets into a customer's existing OM, with all seven integrity guards enforced in code: namespace isolation (`sovereign_os` service + OS domain), **additive JSON-Patch only** (no `remove` is even representable in the type), `managedBy` markers, idempotency, optimistic-concurrency **yield** on a human edit, **preview-diff before write**, and an OM-side least-privilege writer bot. `preview_om_sync` (read) + `apply_om_sync` (**held for approval**, executed via the governance effect). Live verification needs a real OM instance.

### Fixes
- **Dataset Restore** now works from the detail view (the GET route wasn't returning the record-level `archived` flag, so it offered Archive instead of Restore/Delete).
- **Knowledge delete** genuinely fixed — the real cause was `deleteWorkflow` hard-blocking *any* published (`live`/Shared) workflow ("unpublish first", but there's no unpublish), so shared workflows could be archived but never deleted; now archive-first then delete regardless of tier, purging all three stores + the search index.

## [os-ui 0.4.0] — 2026-07-15

Integration + honesty release. `tsc` clean; **2262 tests pass**. Several features ship as
explicitly-labeled Phase-1 slices (their next phases need new infra or the customer's cloud
credentials — called out honestly, never faked).

### Feature — Science tab, reworked into an integrated lifecycle (Phase 1)
- The Science tab is no longer a launcher of four raw consoles. It's now an **integrated model-as-a-service tab** matching every other tab: All/My/Shared/Marketplace list + **＋New model**, detail-on-click with **Predict** ("Try it" against the live KServe model), tier ladder (promote), version history, and lifecycle — wrapping the live churn/KServe slice as the first model. The raw MLflow/Featureform/JupyterHub/KServe consoles move to a **Developer → Open console** escape hatch. `app/science/page.tsx` shrank from ~1000 lines to a thin shell. Honestly Phase-2+: guided train + a real on-platform **training runtime** (new infra) and inline eval/monitor charts render as labeled "coming" states.

### Feature — OpenMetadata as a Connection, read/discover (Phase 1, flag-gated off)
- A customer's existing OpenMetadata can be connected as a first-class **`om-catalog` Connection** (base URL + vaulted bot JWT) with **read-only** tools (`list_domains`/`list_data_products`/`list_tables`/`search_catalog`/`get_om_lineage`), a per-connection OM client with version detection, and a DLS-scoped fold of their catalog into OS discovery — **zero writes to OM** by construction. Behind `OPENMETADATA_CONNECT_ENABLED` (default off). Phase 2 (scoped additive JSON-Patch write into an OS-owned OM namespace, with a preview diff + approval) and Phase 3 (lineage/DQ + domain binding) are designed and scoped, not built.

### Feature — Connections page restructured (the approved 4-section IA)
- The Connections tab is now: **header** (All/My/Shared/Marketplace · Show archived · **＋New connector** wizard) → **Connections list** (App-MCP connections folded in by scope, badged "App", linking to their app) → **Supported Connectors** (a dynamic gallery that auto-lists every connector type — warehouses, Drive, OneDrive, Notion, Airflow, OpenMetadata — each **Connect** opening a guided wizard) → **Outbound access** → **Talk to Connectors**. A shared stepper (`ConnectorWizard`) drives both the supported-type and custom flows. *Honest carry-over:* a fully-arbitrary custom API/MCP endpoint still hits the backend's known-template gate (it errors honestly, doesn't fake success) — the generic custom-connector backend is a fast-follow.

### Feature — Apache Airflow as a Supported Connector
- Governed outbound connection to a member's Airflow REST API: `list_dags`/`get_dag_run` (Read) + `trigger_dag` (**Write-approval** — a DAG trigger is held for governance approval, honoring an optional DAG allowlist). Client tries Airflow **v2 then v1**, Basic or Bearer auth (vaulted). So a member who runs Airflow can drive + monitor their DAGs from the OS (and agents can). Live verification needs their real Airflow + token.

### Fix — deleting an ARCHIVED knowledge artifact now works
- Same UI-surface bug as archived datasets: archived knowledge tiles rendered `LifecycleActions surface="tile"` (which returns `null`), so the Restore/Delete controls were absent, and the "Show archived" toggle didn't reach the General/"My knowledge" view. Fixed both areas (Workflows + Personal); the delete route + physical OpenSearch purge were already correct.

### Polish — Agents tab
- Bigger **Judge this run** + **Download PDF report** buttons; the PDF report now contains **Run results** (final output + per-agent outputs) alongside the **Assessment** (diagnostics), so it's one complete shareable report.

## [os-ui 0.3.5] — 2026-07-15

### Feature — external-warehouse connectors usable end-to-end (no YAML / no helm)
- **One-click Register**: a warehouse connection now registers its Trino catalog **live** from the UI — merges the generated `<catalog>.properties` into the read-only `trino-catalog` ConfigMap, materializes the vaulted secret(s) + wires the Trino env (keyless IRSA/Workload-Identity for Glue/BigQuery; `${ENV}` secret-ref for Snowflake/Databricks/Fabric), and rolls Trino — governed (Builder+/edit-rights), audit-logged, credential never returned. The os-ui RBAC role gains `configmaps`+`secrets` (gated on the flag).
- **Discover + Import**: `discover_warehouse_tables` (governed `SHOW SCHEMAS`/`SHOW TABLES`) + a Data-tab "Import from warehouse" flow that CTAS-imports a federated table as a normal governed dataset (`iceberg.<domain>.<name>`). The connection UX is **Create → Register → Test → Browse → Import** — no catalog properties or YAML ever shown. (Fabric/OneLake honestly degrades to a manual table-path input — no metastore probe.)

### Feature — Power BI consumption via Cube's SQL API (per-domain principal)
- Cube's Postgres-wire **SQL API** (`cube.sqlApi.enabled`, port 15432) exposes the governed semantic layer to Power BI. Each domain gets a read-only **`bi_<domain>`** principal — Cube's `checkSqlAuth` parses the domain from the username and resolves that domain's `securityContext` → OPA/RLS, so a Power BI connection sees only its domain's governed metrics. A `/api/powerbi/connection-info` route advertises host/port/database/user (password stays in the `cube-sql-secrets` vault, never in the response) + `docs/powerbi-consumption.md`. Honest limit: **domain-level** scope (all viewers of a domain share it) — per-viewer RLS is a later phase. External Power BI needs the operator to publish a **TCP** LoadBalancer to `cube-sql:15432` (Postgres wire, not HTTP).

### Fix — "Show archived" toggle always solid
- Dropped the `opacity: 0.7` dimming on the "Show archived" toggle across all 7 tabs (Data, Connections, Metrics, Agents, Dashboards, Files, Artifacts) — it read as disabled even though it worked. Now always solid.

## [os-ui 0.3.4] — 2026-07-14

Live-QA fixes found by exercising the deployed OS tab-by-tab. `tsc` clean; 2195 tests pass.

### Fix — deleting an ARCHIVED dataset now works (was the blocker)
- Root cause was a UI gate divergence, not the route/purge (those were correct). The Data tab used a hand-rolled permission check that **omitted `domain_admin`** and wrongly required a platform admin to be a member of the dataset's domain; and archived tiles rendered `LifecycleActions surface="tile"` which returns `null`, so the **Restore/Delete buttons the copy promised were literally absent**. Now `components/data/DatasetTiles.tsx` uses the shared `canManageArtifact` (identical to the DELETE route + every other tab) and renders the real Restore/Delete cluster on archived tiles → archive→delete works for the owner/admin, 403 for a non-owner non-admin.

### Fix — Superset embed auto-heal (dashboards created before the embed fix)
- `mintEmbed` now takes the dashboard spec and, when the dashboard isn't yet in Superset, **builds it on the fly** then embeds — so a dashboard created before the build-on-create fix (e.g. "Contribution") self-repairs on first view instead of staying OFFLINE-MOCK. Idempotent for already-built dashboards.

### Fix — Science tab: Jupyter/KServe links (were `localhost`/404)
- The chart never emitted the Science **console URLs**, so they fell back to `localhost`. Now `os-ui.yaml` emits `JUPYTERHUB/MLFLOW/FEATUREFORM/KSERVE_CONSOLE_URL` via the `soa.consoleUrl` helper; a new `proxy-public` ingress (`jupyter.<domain>`, WebSocket-annotated) gives JupyterHub (which was already deployed + serving, just had no front door) a real browser entrance; KServe — which has no human UI — now shows an honest "No console" state instead of a dead localhost link. MLflow/Featureform keep opening via the in-cluster tool-proxy (why they already worked).

### Fix — Featureform comes up green (opt-in Layer 4)
- The all-in-one image assumes an embedded Postgres and never creates its metadata schema against our external PG (so its coordinator errored `ff_task_metadata does not exist`); and its :80 dashboard (the endpoint the OS probes) couldn't start because the hardened container dropped `CAP_CHOWN` that nginx needs. Added an `ff-migrate` init container that runs the image's own `goose` migrations against the external `featureform` DB, and restored just `CAP_CHOWN` on the main container. (Also: a `post-upgrade` reconcile hook now creates the `featureform` role+db that was missing on the long-lived volume.)

### Fix — Google Drive / OneDrive: `testConnection` is real, not a stub
- The OAuth authorization-code flow (authorize + callback routes, admin OAuth-app registry, token-in-Secrets-Manager, silent refresh, honest "not configured" UI) already existed; the one remaining "pretends to connect" gap was `testConnection` doing a generic HEAD poke that **always returned ok**. It now makes a real Drive `about.get` / Graph `/me/drive` call with the stored token — honest healthy / needs-reconnect / not-connected. (To actually connect, an admin must register a Google/Microsoft OAuth app under Platform → OAuth apps; the UI says so honestly until then.)

### Feature — external-warehouse connectors are now surfaceable
- `EXTERNAL_CONNECTORS_ENABLED` is wired into the chart (`osUI.externalConnectorsEnabled`), so the warehouse create-flow + MCP tools appear when an operator turns it on. Deployed **on** for this tenant.

## [os-ui 0.3.3] — 2026-07-14

### Fix — OS-built apps now serve a real UI (closes the Software image-build gap, #132)
- **Proven end-to-end:** a created app's CI now genuinely `docker build`s and pushes an image to the Forgejo registry, the node pulls it, and the runner deploys it (verified live — the first OS-built app image ever produced; the prior app-path CI was a no-op `echo` stub that reported success while pushing nothing).
- **Scaffold produces a runnable app:** the `nextjs-supabase` template now seeds a minimal Next.js **App Router** app (`app/page.tsx` + `app/layout.tsx`, no runtime Supabase calls so it boots without secrets) and a correct Dockerfile — `npm install` (no lockfile is seeded; the old `npm ci || true` silently produced no `node_modules` → `next: not found`), a real `next build`, and `PORT=8080`/`HOSTNAME=0.0.0.0`/`EXPOSE 8080` to match the runner's readiness probe. TS devDependencies are seeded so `next build` type-checks in the network-less DinD runner.

### Feature (flag-gated, default OFF) — external-warehouse connectors, integration layer
- Building on the provider registry (Glue/Athena · Snowflake · BigQuery · Databricks-Delta · Fabric/OneLake — all real `catalogProps` generators, secrets referenced via `${ENV:…}`/mounted files, never inlined), this wires the connectors end-to-end behind `EXTERNAL_CONNECTORS_ENABLED`: a generic Connections create-flow that renders each provider's `credentialFields` (secrets vaulted to Secrets Manager, never on the record); **live Trino catalog registration** via a new `values.trino.externalCatalogs` list rendered into the read-only `trino-catalog` ConfigMap with per-catalog secret-env / IRSA injection; a governed **import-to-Iceberg** CTAS (`import_warehouse_table`, reusing the materialize path); MCP `create_connection`/`test_connection` (honoring each provider's `testProbe`) + `warehouse_registration`/`import_warehouse_table`; and an OpenMetadata connector-hint stub. Default render is unchanged (empty catalog list); nothing activates until an operator sets the flag + adds a catalog. Live "returns rows" verification against a real AWS/Azure/Snowflake/GCP/Databricks account remains the operator's step.

## [os-ui 0.3.2] — 2026-07-14

Four-tab operability pass (Dashboards, Monitoring, Science, Software) plus a
medallion-layer choice on agent data grants. All code `tsc`-clean; 2120 tests pass.

### Fix — Dashboards embed actually mounts (was permanently OFFLINE-MOCK)
- **Guest-token mint no longer 403s.** The Superset service handshake now sends `X-Forwarded-Roles` on both the CSRF GET (the first request, which triggers `_sso_login`) and every service call, and the chart injects `SUPERSET_SERVICE_USER`/`SUPERSET_SERVICE_ROLES` — so the embed service user is `Admin`, not a role-less `Gamma` that the mint endpoint rejected.
- **Dashboards now import into Superset on create.** MCP `create_dashboard` calls `buildDashboard(...)` after save (delegated domain token), so a created dashboard exists in Superset to embed instead of only in the OS store.
- **The embed is mounted, not summarised.** `EmbedPanel` now mounts the real `@superset-ui/embedded-sdk` `embedDashboard(...)` against the embedded UUID with the OS-minted guest token, with clean unmount. `mintEmbed` now surfaces a `reason` when it can't embed (honest failure instead of silent mock).

### Fix — Monitoring shows real numbers, not placeholders
- **Cost lens reconciles live LiteLLM spend.** `collectCost` always reads LiteLLM `/spend/tags` (parsing the real `individual_request_tag`/`total_spend` shape, dropping `User-Agent:` transport noise), and `governance/cost.ts` seeds its cap ledger from that live read so cap-breach alerts fire on real usage. (On STACKIT the self-hosted models are free per-token, so spend is honestly `$0` — grouped, not mocked.)
- **Native trace drawer fills Context pack + Logs.** `fetchTrace` derives `contextPack` from the generation observation's `input.messages` (falling back to the governed trace input) and emits structured `logs` lines per observation — so the drawer shows the real packed context + `principal=… decision=allow`, not empty arrays.

### Fix — Science infra: predictor + feature store come up (Science tab was red)
- **Featureform's Postgres backend is provisioned on existing volumes.** A new `post-upgrade` reconcile Job idempotently creates the `featureform` role+db in the plain-engine Postgres (the init script only ran on first boot of an empty volume, so a database added later never existed — Featureform looped forever authenticating). 
- **KServe sample model is seeded.** A new `post-upgrade` Job trains + uploads the `churn_model` artifact to the path the InferenceService expects, so the predictor's storage-initializer stops crash-looping and the service goes Ready. Both hooks are chart-native and idempotent.

### Fix — Software: OS-built apps actually build + can deploy (#132)
- **The scaffolded CI is a real build, on both paths.** The legacy `POST /api/software` scaffolder emitted an `echo` stub with an external `actions/checkout` the sovereign runner can't run; it now emits the same real `runs-on: docker` in-pod `docker build && push` workflow the app path uses, and seeds a `REGISTRY_PASS` secret so `docker login` works.
- **Workflow is committed last.** `scaffoldRepo` now commits all source before `.forgejo/workflows/*`, so the CI-triggering push lands against a complete build context (matching the proven demo-app seed order).

### Feature — medallion-layer choice on agent DATA grants
- A data grant can now target **Bronze / Silver / Gold**. The Simple-builder selector shows **only the layers actually built** for that dataset and defaults to the **highest available** (Gold if built, else Silver, else Bronze); it hides entirely when a dataset has a single layer. The choice is enforced server-side for `get_dataset`/`profile_dataset` (the granted layer's physical FQN is injected, viewer-aware, with graceful fallback to the furthest built layer), and steers ad-hoc `query_data` via discovery. Backward-compatible: no layer = Gold; existing `system.yaml` stays byte-stable. Metrics/Dashboards remain Gold-locked.

## [os-ui 0.3.1] — 2026-07-14

### Hardening — Northpeak durability guards (belt-and-suspenders on the 0.1.99 fix)
- **CTAS won't zero-out populated data.** `assertNoZeroRowReplace` (in `lib/data/build/live-clients.ts`) runs before any `CREATE OR REPLACE TABLE <fqn> AS <select>` in the Silver/Gold build + promote-publish paths: if the target already has rows and the incoming SELECT would produce 0, it aborts instead of replacing. Fresh targets / >0-row results / transient probe errors proceed normally.
- **Post-upgrade OPA hook re-asserts domain self-principals.** A new `post-install,post-upgrade` Job re-`PUT`s each governed domain's self-principal into live OPA (the row-filter membership the governed query tool depends on), idempotent + non-blocking — so a stray UI policy push can never leave a domain's tables invisible across an upgrade.

### Repo hygiene
- Removed two stray tracked duplicate files (`* 2.*`); added a `.gitleaks.toml` allowlist for the obviously-fake unit-test password fixtures.

## [os-ui 0.3.0] — 2026-07-13

### Feature (Phase 1, behind a flag) — external-warehouse connector foundation
- First slice of "connect any lakehouse, govern it in one plane": a design (`docs/external-warehouse-connectors.md`) and the pure, unit-tested core under `lib/connections/warehouse/` — a typed `WarehouseSource` model, a `trinoCatalogProps()` generator (**AWS Glue** fully implemented, IRSA-only, provably no static keys; Snowflake/BigQuery/Databricks/Fabric are typed stubs), external-table FQN mapping, and a `FederatedDataset` shape + mapper. All gated behind `EXTERNAL_CONNECTORS_ENABLED` (**default off**), so nothing changes at runtime yet. Live catalog registration, OpenMetadata ingestion, cloud auth, and import-as-product are Phase 1b/2 (they need a real source to validate). Architecture: external sources federate through **central Trino** (one governed path + OPA); a *data product* = imported into the sovereign Iceberg lakehouse; OpenMetadata mirrors the estate for discovery.

## [os-ui 0.2.1] — 2026-07-13

### Fix — embedded Superset dashboards: "guest token mint failed" (4 stacked defects)
- **Embedding was never enabled.** Superset gates its guest-token API behind `FEATURE_FLAGS.EMBEDDED_SUPERSET`, which was off → 403 for everyone. Now set in `superset.configOverrides` (with `GUEST_ROLE_NAME = "Gamma"`, a 300s token TTL, and a **stable** `GUEST_TOKEN_JWT_SECRET` from `extraSecretEnv` — was the insecure 27-char default).
- **The mint call was unauthenticated.** `realEmbed().mint()` POSTed the guest-token endpoint with no CSRF/cookie/service-user headers (the source of the 400/403). It now runs the same authenticated handshake as every other Superset call — shared `lib/superset/auth.ts` (`csrf`/`serviceUser`/`serviceHeaders`).
- **Dashboards weren't registered as embeddable.** Guest tokens require a dashboard's *embedded UUID*, not the OS id. New `ensureEmbedded()` auto-registers a dashboard for embedding on first view and mints against that UUID; the embed API now returns `embeddedId` for the SDK.

## [os-ui 0.2.0] — 2026-07-13

### Feature — Simple agent-builder bundle: usable grants + clearer phases

The "What your team can use" section is now truthful and the 5-phase builder is clearer:

- **Grants that actually work.** The section grows from Data+Knowledge to **Data · Knowledge · Files · Connections**, each with a **Read / Can-write** toggle that **auto-provisions the matching governed tools** into the team (via `capability-tools`), so granting a resource makes it *usable* — not just listed. Writes run directly or need approval per the team-wide safety setting (one honest knob, noted inline).
- **Trigger moved to Define.** "How is this team triggered?" (Manual · On schedule · Called by another system) + the Outlook-style recurrence editor now live in **Define** (team setup, next to the safety preset). **Run** is execution-only.
- **Run leaner, Evaluate richer.** The per-agent status + output breakdown moved from Run into **Evaluate** (understanding the run = evaluating it); Run shows progress + the final result.
- **Runtime badge.** The builder header shows whether a team is **Graph (LangGraph)** or **Autonomous (Hermes)**.
- **Sharper AI judge.** Define's description is now persisted and feeds the Evaluate judge (which also auto-gathers granted-workflow tacit criteria, 0.1.100) — so it grades the real task, not a generic one.

## [os-ui 0.1.103] — 2026-07-13

### Change (UX consistency) — Metrics & Dashboards are single-view now, with the standard Promote button
- **Metrics detail** drops its Explore/Govern/Alert subtabs for one scrolling view: Explore → **Alerts inline** → a Lifecycle row (Promote + Archive/Delete/Version) at the bottom.
- **Dashboards detail** drops its subtabs the same way: View (Superset embed) → **Reports inline** → Lifecycle row.
- New shared `components/lifecycle/PromoteButton.tsx` gives every tab the **same Promote experience**: a non-approver owner's press *files a request* ("⏳ Requested — awaiting a domain admin's approval", persisted across reload) and an approver promotes directly; Certify runs behind a confirm. Backed by new `dashboards`/`metrics` `[id]/promote` routes (with GET status) on the 0.1.102 `promoteOrRequest` contract.

## [os-ui 0.1.102] — 2026-07-13

### Change (governance) — Promote = propose everywhere (no more "requires a Domain admin" dead-end)
- Pressing **Promote to Shared** on an artifact you OWN but can't yet approve (creator/builder) now **files a promotion request** that a domain-admin approves in Governance — consistent with the Data/Files/Knowledge tabs — instead of a hard 403. Approvers still promote directly. New shared `promoteOrRequest` ladder helper; the **Apps, Connections, Agent-systems and generic Artifacts** promote routes now route through it, each with a GET status endpoint so the UI can show "awaiting approval". Separation-of-duties is unchanged (only the owner may propose; a non-owner still can't publish someone's draft; certification stays admin-only).
- An OS-wide audit confirmed **Builders can already create/build in every tab** — the 0.1.95 edit-scope tightening only affected editing others' shared work, not creating your own. (The one exception, metric-define, was fixed in 0.1.101.)

### Polish — Users & Access
- The **Reset password** button (admin → edit user → set a new temporary password) is now a full-size, prominent button with a 🔑 label (was a tiny link).

## [os-ui 0.1.101] — 2026-07-13

### Fix (cohort blockers) — metric creation for Builders + the Cube "did not resolve" collision
- **Builders can define metrics again.** The 0.1.95 edit-scope tightening accidentally gated metric definition behind *structural dataset edit* (owner/domain_admin/admin), so a Builder defining a metric on a shared-in-domain gold mart got "Not permitted to edit this dataset". Defining a metric is additive semantic work (the Metrics tab is built for it), not a structural edit — `defineMeasure`/`removeMeasure` now use a dedicated scope: the dataset **owner** (any rank) or a **Builder+** who can use the data. Structural edits (silver/gold rebuild, docs, promote, delete) stay owner/admin.
- **"metric did not resolve" root cause fixed.** Two datasets with the SAME name map to the same Cube model file (`metrics/<slug>.cube.yml`) and the same domain gold table, so the model-sync sidecar overwrote one with the other every poll — a newly-defined measure silently vanished from live Cube. Now `createDataset` rejects a duplicate name within a domain (409, clear message), and `buildCubeModels` collapses any pre-existing duplicate to one entry per file (keeping the richest) so the delivered payload can never thrash.

## [os-ui 0.1.100] — 2026-07-13

### Builder — Build & Evaluate phases now show completion (first slice of the 0.2.0 bundle)
- The **Build** phase gets a green ✓ in the stepper once the team is built, the button reads **Rebuild** afterward, and a "Last built …" note shows when — no more guessing whether a build finished.
- The **Evaluate** phase gets a green ✓ once a run's deterministic checks all pass.
- **Sharper AI judge:** the Evaluate judge now scores against the REAL task — it uses a persisted team description when set and **auto-gathers the success criteria (tacit notes) from the granted knowledge workflows**, instead of a generic fallback. Groundwork also landed for capability→tool auto-provisioning (`lib/agents/capability-tools.ts`) surfaced in the next bundle slice.

## [os-ui 0.1.99] — 2026-07-13

### Fix (data governance) — a UI policy push could blank every domain-scoped table
- Root cause of "Northpeak Campaign Performance suddenly empty": the governed query tool runs **as the domain name** (`user.domains[0]`), so OPA must carry a **domain self-principal** (`agentic-leader-q3-2026 → domains:[agentic-leader-q3-2026]`) or the Trino row filter resolves the domain's membership to `[]` and injects `WHERE false` → **0 rows** (the data is untouched, just hidden on read). Two durable guards so a publish/promote can never blank a table again:
  - `lib/data/policy/compiler.ts` now **emits a domain self-principal for every governing/shared domain** on every compile — independent of whether the user directory lists it.
  - `lib/data/build/live-clients.ts` now pushes governance as an **upsert-per-key merge** (`PUT …/principals/<id>`) instead of a whole-object replace, so a push can never delete the statically-seeded self-principals it didn't recompute.
- Live remediation applied: re-pushed the `agentic-leader-q3-2026` / `sales` / `test` self-principals; the 14 Northpeak rows are visible again for the domain session user.

## [os-ui 0.1.98] — 2026-07-13

### Fix (blocker) — bounded / full-in-scope agent teams could not write or create artifacts
- An agent system's **safety preset** (Read-only · Read+propose · Read+bounded · Full-in-scope) was ignored by the run-time tool executor: **every** write tool (`upload_file`, `create_dataset`, `author_knowledge`, …) was unconditionally held for Governance approval, so even a team explicitly set to **Read+bounded** or **Full in-scope** could never create a new file/dataset — it reported "requires approval — enqueued to Governance" and stalled. The executor (`lib/agents/build/os-tools.ts`) now honours the preset, matching `governance.ts` `resolveAutonomous`: `read-only`/`read-propose` still HOLD writes for a human; `read-bounded`/`full-in-scope` run the write **directly as the acting user**. This is safe — the write still passes gate 2 (the runner's own OPA/DLS/role, exactly what they could do by hand in the UI), and promotion (Personal→Shared) keeps its own separate approval gate. Creating a Personal-lane artifact never needs approval, so a team acting as its runner no longer waits on one.

## [os-ui 0.1.97] — 2026-07-13

### Feature — business-friendly recurring schedule + run/build/deploy prominence
- The agent-system "On schedule" trigger now uses an **Outlook-style recurrence editor** (Daily · Weekly · Monthly + time + weekday picker, plain-language summary like "Every Monday at 09:00"), generating the cron under the hood; a raw-cron "Advanced" option remains for power users. The trigger TYPE is shown read-only in the header; changing it happens in the editor. Build / ▶ Run / Deploy are now consistently prominent primary buttons.

### Fix — a completed run no longer shows as still "running"
- The run route set the persistent running flag on COMPLETION (backwards), so a finished manual run lingered as "running" with a live Stop button. It now clears the flag when the run finishes.

### Change — DuckDB → Trino labels
- The query engine was Trino stack-wide since 2026-06-29, but the Components tab, the data-parity proof, a tutorial label, and the license list still said "DuckDB". Relabeled to Trino.

## [os-ui 0.1.96] — 2026-07-13

### Feature — the agent-system builder is now a clear 5-phase flow
- **Simple mode is reorganized into Define · Design · Build · Run · Evaluate.** Define (name, description, safety/rights preset up front); Design (the team, with a **template picker** on "+ Add agent": curated roles — blank/analyst/recommender/reviewer/researcher — plus marketplace-shared agents); **Build** (renamed from "Build & run", compile+verify only); **Run** (a separate step with three clear trigger modes — Manual · On schedule · Called from system — the schedule editor moved here, and a one-click **▶ Run** of the defined task replacing the confusing "What should the team do?" prompt, with an optional per-run input; results shown here); **Evaluate** (diagnostics + Langfuse + PDF report relocated here, plus deterministic **checks** — non-empty · no error/denial · within budget — and a one-click **LLM-judge** scoring Clarity/Grounding/Actionability). All phases still write the same `system.yaml` through the same commit path and reuse the existing run engine; Developer mode is unchanged.

### Fix — creating a metric no longer errors while Cube catches up
- **Defining a metric no longer shows a scary `Cube 400 … not found for path`.** Runtime-defined metrics reach Cube via a model-sync sidecar within a few seconds; the app used to query the new measure immediately and hard-fail. Now the define + live-preview paths **fail-soft**: the metric is always saved and the UI shows "✓ saved — its live value appears within a few seconds as Cube syncs" instead of an error. The sidecar poll interval was shortened (30s → 5s) for snappier convergence, and a hint nudges you to promote the dataset to Shared + build Gold if its metrics aren't reaching the query engine. (Corrected a stale code comment that wrongly claimed Cube schema was git-deployed.)

### Change — consistent artifact-tab headers
- **The All/My/Shared/Marketplace scope pills and the Show-archived / + New buttons now render at a consistent size and alignment across every tab**, and **Connections** gained the standard Show-archived + "+ New connection" header controls it was missing.

## [os-ui 0.1.95] — 2026-07-13

### Governance — shared artifacts are owner/admin-managed; sharing is admin-approved
- **A shared (domain/marketplace) artifact can now only be edited, archived, deleted, or un-shared by its OWNER (even if just a Builder), a domain admin of the owning domain, or a platform admin.** A non-owner Builder may view and use shared artifacts but can no longer modify or archive someone else's. Enforced fail-closed server-side via one `canManageArtifact` helper across every artifact type (data, files, knowledge, personal knowledge, connections, agents, software, dashboards, big bets, science models) — including the demote/revoke-sharing path — with the edit/archive/delete UI controls hidden from non-owners as defense in depth. (This also fixed a latent gap where domain admins could not manage in-domain artifacts, and where dashboards were owner-only.)
- **Approving a Personal→Shared promotion now requires a domain admin or platform admin** (a Builder can still press Promote to FILE the request; it just no longer self-approves). Shared→Certified/Marketplace stays platform-admin-only. MCP approval tools (`approve_promotion`, `publish_knowledge`, `promote_connection`) raised to domain-admin.

### Fix — creating a metric no longer 400s on an id column
- **Slicing a metric by a dataset's primary key (e.g. `campaign_id`) no longer throws a Cube 400.** The dimension picker offered the key column, but the Cube view intentionally excludes the key — so the query targeted a non-member. The picker and the query builder now reconcile requested dimensions against the view's real members (mirroring the region-RLS fix), dropping non-members fail-soft instead of erroring.

### Fix — Knowledge workflow step titles are fully readable
- **Workflow step boxes now wrap the full title onto multiple lines** instead of truncating past ~3 words; the box grows to fit so nothing is clipped.

## [os-ui 0.1.94] — 2026-07-13

### Fix — Ask the OS input pinned to the bottom
- **The Ask-the-OS message log now fills the drawer and the input box stays at the bottom.** The log inherited a 460px max-height cap, so in the tall assistant drawer the input floated mid-panel and long answers were awkward to read. The log now grows + scrolls, with the input + Send button anchored at the end so the whole conversation is readable.

## [os-ui 0.1.93] — 2026-07-13

### Fix — Simple builder: tools land on the right agent
- **Adding a tool to an agent in the Simple builder now shows on THAT agent**, not on a different (the first) one. Tools are managed per-agent: an agent that had no explicit tool list used to inherit the whole system pool, so a tool added to one agent appeared on every inheriting agent instead of the one you clicked. Add/remove now affect only the target agent (siblings are frozen to their current set), preserving the invariant that an agent's tools are a subset of the system grant pool.

### Fix — Simple builder: any agent is deletable
- **You can now delete any agent card, including the START agent.** Deleting the entrypoint hands START to the next remaining agent automatically (or clears it when the team becomes empty), so you're never stuck with an agent you can't remove.

### Feature — restore an older version of an agent system
- **Agent systems now show Version history with per-version Restore** in the system detail (it was hidden). Every save already commits `system.yaml` + the agent files to a git repo, so the full history was there — restoring re-commits a prior version onto HEAD (auditable).

### Change — navigation
- **Marketplace moved under Plan** (below Big Bets), and **Tutorials + MCP moved up to the top entry area** (under Cockpit), so the sidebar groups read more naturally.

## [os-ui 0.1.92] — 2026-07-13

### Change — multi-agent teams run cheap-first (big token + latency saving)
- **A team run's fast/gatherer nodes now run on the STANDARD model (gpt-oss-20b), not the 235B reasoning model.** The graph's exec ("tools") tier previously followed the reasoning model, so *every* node — even read-only data-gatherers — ran on Qwen3‑235B, the main token/latency sink of a run. Now the Auto per-node router genuinely saves: read-only gatherers → the cheap standard tier, and only write/decide/synthesis nodes escalate to reasoning. gpt-oss-20b's "harmony" tool-call framing is stripped defensively, so it degrades gracefully. Fully reversible: set `LITELLM_TOOLS_MODEL` (or the `tools` model role) back to the reasoning model, or pin any single agent to **Reasoning**. The between-node context budget already sizes to the smaller model window, so this is safe with the 128k standard model.

### Feature — Science tab gains the OS-wide lifecycle
- **A model-as-a-service can now be Archived → Restored / Deleted**, the same consistent lifecycle every other artifact tab has (it was the only tab missing it). The controls sit in the model's tier-ladder detail card; archive is reversible, delete is reachable only once archived and is edit-scoped (owner or domain Admin, agents rejected). Adds a `model` lifecycle kind, an `archived` flag that drops archived models out of the tab list, and the `/api/science/model/[model]` archive/unarchive/delete route.

## [os-ui 0.1.91] — 2026-07-13

### Fix — multi-agent run no longer 400s on ContextWindowExceededError
- **The last agent in a longer team (e.g. the campaign "recommender") could crash** with `LiteLLM 400 ContextWindowExceededError` (~192k input + 8k output = the whole 200k window, zero slack). Two root causes fixed: (1) the input budget was `contextWindow − reservedOutput`, but the request *also* sends `reservedOutput` as `max_tokens` — double-spending the reserve; `inputBudget` now subtracts an additional **safety headroom** (~4% of the window) so `input + max_tokens` stays strictly under the window. (2) the token estimator ignored `tool_calls` argument JSON (a big `query_data` call carries none in `content`) + the message envelope; it now counts both, so the budget reflects the real request. A new invariant test guards `inputBudget + reservedOutput < contextWindow`.

### Fix — PDF run report renders real tables
- **The downloadable run report showed markdown tables as raw `| a | b |` text.** The PDF now parses GFM tables in each agent's output and the final output and renders them as **real tables** (jspdf-autotable), with headings/bullets formatted instead of dumped as markdown source.

### Change — Connections lifecycle is discoverable
- **Archive / Restore / Delete for a connection moved out of the buried "Capabilities" expand** into the card's action row, next to Promote / Unshare — the same clear, consistent lifecycle placement every other artifact tab uses (live → Archive; archived → Restore + Delete, reachable via the "Show archived" toggle).

### Change — system.yaml is a read-only source view (Developer mode)
- **The raw `system.yaml` is now read-only by default with an explicit "✎ Edit YAML" button**, and moved to the **last** Developer tab (the tabs open on Build & run). It stays the single source of truth behind the canvas, grants, and per-agent fields — but raw hand-editing is now a deliberate opt-in rather than the first thing you see.

## [os-ui 0.1.90] — 2026-07-13

### Feature — Simple builder can grant Data & Knowledge
- **The Simple (guided) agent-system builder now has a "What your team can use" section** — plain add/remove chips for **Data** and **Knowledge**, sourced from the same role-scoped `grants/available` catalog the Developer grants table uses and written to the same `grants.data` / `grants.knowledge` (at **Read**). Previously grants lived only in the Developer-only "Grants & routing" tab, so a non-coder building in Simple mode could not attach the dataset or workflow knowledge their team needed. Write access and Metrics/Connections stay in Developer mode to keep Simple uncluttered.

### Change — Simple is the default builder mode for everyone
- **The agent builder now opens in Simple mode for all roles** (admins included), with **Developer** one click away and the choice remembered per user. The raw `system.yaml` editor, canvas, and full grants table remain exactly as they were — in Developer mode — for people who want them. `system.yaml` is still the single source of truth behind every surface; only the default landing changed.

### Change — Knowledge sub-tabs reordered
- **Knowledge opens on Workflows first, then General.** The two sub-tabs were swapped and the tab now lands on Workflows by default (the day-to-day surface), with General (the domain operating manual) second.

## [os-ui 0.1.89] — 2026-07-13

### Feature — revoke sharing (demote down the ladder)
- **You can now pull an artifact back down the sharing ladder.** Previously things only promoted up (Personal → Shared → Certified/Marketplace) with no way back. A governed **demote / "Revoke sharing"** now lowers visibility one rung (Marketplace → Shared, Shared → Personal) for datasets, files, knowledge, agents, apps, connections, and marketplace artifacts — via a central `demoteThroughSeam` mirroring promotion, with the same **role gates** (revoking from Marketplace needs Admin; Shared → Personal needs the owner or an in-domain Builder) and **lineage guards** (blocked if another artifact still depends on it — never orphan a live consumer). Every demote is audited. A "Revoke sharing" control with a confirm sits in each artifact's detail.

### Feature — run diagnostics + downloadable PDF report
- **A simple diagnostics table at the bottom of a completed agent run** — one row per agent (model · tier · governed calls · decision), with tokens / latency / cost columns when the Langfuse trace is reachable (honest "metrics unavailable" note otherwise; the table always renders from the run's own data).
- **A "Download PDF report" button** on a completed run — exports the task, per-agent status + output, the diagnostics table, and the final output as a shareable PDF, so students can send their results to instructors.

### Fix
- **Agent tool-grants show knowledge by NAME, not a raw id.** The grantable-knowledge list only included workflows (`wf_…`) and missed personal knowledge entries (`pk_…`, e.g. "Purchasing Details"), so a granted personal-knowledge item rendered as its machine id. Both are now listed with their titles; a genuinely orphaned grant reads `(removed) …` instead of a bare id.
- **Workflow diagram no longer clips step text, and boxes are clearly editable.** Step boxes are wider with a full-title hover tooltip (no more cut-off), a pointer cursor + hover lift + ✎ badge signal that a box is editable (click → step editor), and the derived Mermaid view is labelled "(read-only)".

## [os-ui 0.1.88] — 2026-07-13

### Feature — Admin → Users & Access is now the one full user-admin console
- **An admin can set (and reset) a user's password in the console.** The live Users & Access surface (`/platform/access`) previously delegated to an identity provider that didn't deliver a credential on this deployment, so invited users couldn't sign in. It now has a **Password** field (Show/Hide, Copy, Generate-strong, live strength meter) validated on client **and** server; the password is hashed (scrypt) and the created user **can log in with it** (proven by test). Existing users get a **Reset password** action. (The earlier 0.1.86 password field had landed on a deprecated component that isn't live — this puts it on the real surface.)
- **Domain picker is a dropdown with checkboxes** (was pill toggles), in both invite and edit.
- **Deactivate asks for confirmation.** **Offboard** now appears only for **deactivated** users (who sort to the bottom), and opens a strong-danger dialog warning the account + its personal "My artifacts" are permanently deleted — with an option to **reassign "My artifacts" to another user** (data · files · knowledge · agents · software; dashboards/bigbets/science reported as deferred) before deletion. Guards: can't deactivate/offboard yourself or the last active admin.

### Fix — Cube RLS no longer 400s on a missing dimension
- **A metric on a domain-scoped cube no longer fails with `'region' not found`.** The per-viewer `securityContext` spread low-cardinality attributes (e.g. `region`) that Cube turned into RLS filters — 400ing on cubes without that dimension. `cubeLoad()` now scrubs the security context against the queried cubes' **actual** dimensions: structural keys (identity/domain/scope) are always kept (RLS stays sound), attributes no queried cube has are dropped. General guard for every cube.

### Cleanup — model settings show only the sovereign set
- The model picker/catalog now presents exactly **`sovereign-default` (gpt-oss-20b) · `sovereign-reasoning` (Qwen3-VL-235B) · `sovereign-embed` (Qwen3-VL-Embedding-8B)** plus **`sovereign-mock`** (offline/testing, the default for every role when no live gateway model is wired). Stale duplicate aliases (`sovereign-vision`/`sovereign-premium`/`sovereign-reasoning-fast`) removed. Still admin/env-configurable.

## [os-ui 0.1.87] — 2026-07-13

### Feature — free-form agent-team scaffolder + `retire_knowledge` MCP
- **"Describe what your team should do" now builds a real multi-agent team from free text.** A plain-language description is turned by the reasoning model into a validated linear team (agents + per-agent instructions + handoff edges), applied through the same `system.yaml` commit path as everything else; the LLM only proposes *structure* — tools are derived deterministically by the suggester within the caller's role floor, models stay Auto. The deterministic structured fast-path (`add a <role> sub-agent…`) still applies; a malformed plan is rejected, never written.
- **`retire_knowledge` MCP tool** — archive (reversible) or delete (physical) a knowledge workflow via MCP, closing the gap where the MCP surface could author/publish/index knowledge but never retire it. Lineage-aware (blocked if any app/agent still consumes it) and role-gated exactly like the UI delete.

## [os-ui 0.1.86] — 2026-07-13

### Fix — an admin can set a user's password in the UI (create + reset)
- **The New-user form now has a Password field**, so an admin can set a user's initial password directly instead of it silently posting an empty one (which produced an un-loginnable account). Includes a **Generate strong password** button, show/hide + copy, and a live strength meter; the password is validated for strength on the client **and** server (empty/weak → 400, no account created). The server always hashes it (`lib/core/password`) — plaintext is never stored or logged.
- **Reset password** for an existing user: a platform-admin action in the user edit panel (same field + generate/strength), gated to admins (domain_admins are denied). A newly created/reset user is asked to change the password at next login.

## [os-ui 0.1.85] — 2026-07-12

### Fix — an app's declared knowledge is now authoritative (stale dependency edges are pruned)
- **Removing a knowledge reference from an app now drops its `consumes`/lineage edge.** Committing an app's `app.yaml` only ever *added* knowledge consumes edges (a union), never removed them — so an undeclared workflow stayed a live dependency and blocked deleting it (delete is lineage-aware). `commitToApp` now **reconciles** the knowledge consumes edges to exactly match `declares.knowledge` (adds new, drops undeclared, keeps labels), on every governed commit including via MCP. Non-knowledge edges (data/connections) are untouched.
- **Also fixed a latent parse bug:** `findFile` matched a suffix before the exact root path, so `app.yaml` could resolve to `manifests/app.yaml` (the k8s Deployment, which has no `declares`) and silently parse empty declares — which would have undermined the reconcile on real templates. It now prefers an exact root match.

## [os-ui 0.1.84] — 2026-07-11

### Feature — a simpler agent-system builder (without taking anything from developers)
- **Simple ⇄ Developer view toggle on the Agents builder.** Simple mode is a guided, plain-fields flow for non-coders; Developer mode is today's full surface (React-Flow graph, Monaco YAML, raw `AGENT.md`/`MEMORY.md`, explicit tool grants) — unchanged. Both edit the **same `system.yaml` / `AGENT.md`** through the same commit path, so a developer sees exactly what Simple mode produced (a test asserts the two produce byte-identical YAML). Default: Simple for builders/creators, Developer for admins; the choice is remembered.
- **The four simplifications in Simple mode:** (1) a prominent **"Describe what your team should do"** box that scaffolds the system; (2) a **guided linear flow** (Describe & name → Your team → Build & run) instead of a canvas; (3) **plain per-agent cards** — Role + an Instructions textarea (losslessly mapped to `AGENT.md`) with the model shown as **Auto** (0.1.82) and its resolved tier; (4) **auto-suggested tools** as accept/remove chips derived from each agent's role, intersected with the caller's role-scoped catalog (never offered a tool above their floor). *(The describe-to-scaffold currently recognizes the structured "add a <role> sub-agent…" class; a richer free-form scaffolder is a follow-up.)*

## [os-ui 0.1.83] — 2026-07-11

### Fix — the general domain-knowledge card is now versioned too
- **Everything in the Knowledge tab now has version history.** Workflows and personal "My knowledge" already snapshotted on every edit with a reversible restore; the general **domain-knowledge card** (the pinned, domain-wide operating manual) was the only knowledge artifact without it. It now uses the identical mechanism — a snapshot on every content change (no churn on no-op saves), a newest-first view-scoped history, and an edit-scoped, itself-reversible restore (the current card is snapshotted before a restore) — surfaced via the same shared **Version history** panel and a new `/api/knowledge/domain/[domain]/versions` route.

## [os-ui 0.1.82] — 2026-07-11

### Feature — Auto model selection per agent (faster multi-agent runs)
- **The OS now picks the right model for each agent automatically.** A node's model defaults to **Auto**, which classifies the agent from its **granted tools** (read-only gatherers — `query_data`, `search_knowledge`, `list_*`… → the **fast** model; agents that write/decide, or have no tools, i.e. pure judgment → the **reasoning** model), with a role/keyword tiebreak. The chosen tier + the reason ("read-only gatherer: …") show in the agent editor and the run drill-down. It's **deterministic** (no LLM call — decided from tools), and an explicit **Reasoning/Standard pin always overrides**. This lets a team put its analysts on the fast model and reserve the big reasoning model for the evaluator/recommender — cutting run time. (An LLM tie-breaker for genuinely ambiguous agents is a defined seam for later.)

### Fix — Software: a visible Promote button
- **Apps can now be promoted from the header, like every other artifact.** The Promote action existed but was tucked inside the collapsed "Manage" panel, so it looked missing. There's now a prominent, role-gated **Promote to Shared / Promote to Marketplace** button next to the app's visibility badge (Personal→Shared for Builder+, Shared→Marketplace for Admin); the full "cascades to the app's data/files/MCP" context still lives in the Manage panel.

## [os-ui 0.1.81] — 2026-07-11

### Feature — live progress: "Running the team…" now shows what's happening *now*
- **A team run streams its progress.** Instead of a static banner, the Run panel now shows the current step live — e.g. `performance_analyst · query_data — running · step 5` — and lights up each agent in the path as it starts (▹) and completes (✓). Implemented over Server-Sent Events (reusing the same streaming grammar as the interactive software-team builder), with the exact same final result on completion and a clean fallback to the non-streaming path if the stream isn't available — never a stuck spinner.

### Security — close two unauthenticated routes (GATE-5 sign-off)
- **`POST /api/classify`** now requires a session. It proxies to the LLM gateway with the server-side master key; leaving it open allowed anonymous, unmetered use of the paid model. Fixed with `requireUser()` (401 for anon).
- **`POST /api/software`** now requires a session. It creates a real Forgejo git repository and writes files as the platform service account; the GET was already gated but the POST was not. Fixed with `requireUser()`.
- (Found by a full cohort security audit; every other area — fail-closed governance, role/DLS isolation, MCP front door, destructive-action gates, secret handling, participant lockdown — passed.)

## [os-ui 0.1.80] — 2026-07-11

### Feature — the Context Librarian (need-aware context curation)
- **A governed, embedding-driven curator that gives each agent the context it actually needs — in full — instead of a naively head-truncated dump.** New `lib/infra/context/librarian.ts` (`curateContext` + `curateThenAssemble`) runs in front of the budget packer: when the candidate pool exceeds the model window it embeds the agent's *need* (role + task) and each competing chunk with the `sovereign-embed` model, keeps pinned + the clearly-relevant material **whole**, compacts the mid-relevance, and drops the low — so a recommender reliably receives its predecessor's **complete scorecard** by relevance rather than the first N rows. It only curates when crowded (no embedding cost in the common case), only ever selects among **already-entitled** items (DLS/OPA preserved — a curator, never a bypass), and **falls back gracefully** to the existing packer if embeddings are unavailable. Wired into the multi-agent handoff and the Talk-to copilots; a Phase-2 LLM-curator escalation seam is in place for later.

### Fix — multi-agent runs are now reliable *and* readable
- **The trailing-semicolon SQL loop is gone.** An agent whose generated SQL ended in `;` hit Trino `SYNTAX_ERROR` and retried dozens of times. The governed `query_data` path (and Talk-to's NL→SQL) now strip a trailing `;` via a shared guard; a genuine multi-statement query gets a clear *"Only one SQL statement is allowed — remove extra semicolons"* instead of a raw stack trace.
- **A node that keeps erroring now stops.** The loop-breaker also trips after several *consecutive tool errors from the same tool* (not only identical calls), so a run can't burn its budget thrashing on slightly-varied bad SQL — it breaks to a graceful final answer and hands off.
- **"DENIED" now means denied.** A bad-SQL/execution failure was mislabeled as a policy denial. Node/step status now distinguishes **`error`** (execution — e.g. a Trino syntax error) from **`denied`** (a real OPA/grant denial), so the run view stops implying a permissions problem when there isn't one.
- **Run asks what you want done.** The Run panel now has a *"What should the team do?"* prompt; an empty box uses a real, purpose-derived task instead of the old literal `"Test invocation"` default that made the recommender no-op.
- **The "team, step by step" is legible.** Consecutive repeated tool rows collapse (34 error rows → one `query_data ×34` line), each agent shows a calm correct status, the **Final Output** is a clearly-separated markdown panel, and a one-line summary up top says whether the run *"Completed through … → END"*, stopped at the step cap, or failed — so you can tell at a glance if it worked.

## [os-ui 0.1.79] — 2026-07-11

### Fix — agent loop-breaker (the platform now stops degenerate re-query loops)
- **An agent that re-fires the identical tool call no longer loops forever.** A node could get stuck ("I have the data, now I'll compute it manually…") re-running the *same* `query_data` every turn, re-appending the full result each time — ballooning context to ~60k tokens and consuming its whole step budget without ever handing off. The ACT loop now **deduplicates identical tool calls**: the first runs normally (OPA-gated as always), and each exact repeat is **not re-executed** — the agent gets a short "you already have this result above; compute and continue" note (progressively firmer), which keeps context bounded. After a small repeated-call budget the node **breaks to a graceful final answer and hands off** instead of thrashing. General harness hardening — it protects every agent a builder creates, not just the seeded example. Also nudges team agents to aggregate in a single SQL query rather than fetch raw rows to "compute manually."

## [os-ui 0.1.78] — 2026-07-11

### Fix — multi-agent handoff carries the full teammate result; more step headroom
- **A teammate's result is no longer truncated in the handoff.** The inter-node handoff compacted a prior node's row-set to its first 5 rows, so a recommender receiving an evaluator's multi-campaign scorecard saw only the head and re-queried the rest — exhausting its step budget. The handoff now keeps up to **60 rows** whole (still bounded by the overall handoff budget), so a downstream node reasons over the complete scorecard instead of re-deriving it. (A proper embedding-driven context curator — the "Context Librarian" — will supersede this heuristic.)
- **More step headroom.** Single-agent runs `assistantMaxSteps` 20 → **30**; team-run per-node `agentTeamNodeMaxSteps` 40 → **60** (both still env-overridable; the runaway cap remains finite).

## [os-ui 0.1.77] — 2026-07-11

### Agents — Build & Run polish (observability + reliability)
- **Per-agent run drill-down.** Each agent node in a run is now expandable — click it to see its **input** (the handoff context / role prompt it received), its **output**, its **status** (ok/failed/denied), and each tool call's **args → result**. The per-node cards now also **persist across a tab-switch** (previously a reseed fell back to a flat call table).
- **Team runs get a higher step cap.** A single analytical node (an evaluator scoring N campaigns, a recommender reasoning over a full scorecard) legitimately needs more than the single-agent one-shot cap of 20. Team runs now use `agentTeamNodeMaxSteps` (env `AGENT_TEAM_NODE_MAX_STEPS`, default **40**). And when a node does hit the cap it now makes one final synthesis pass and returns its **best answer** with a soft cap note, instead of a bare "reached the step limit" stub.
- **Build: Langfuse check is "needs a run first," not a failure.** Before an agent's first run there is no trace to verify, so the observability row used to show ✗. It now shows a neutral **"needs a run first"** state that does not count against the build; it verifies ✓ once a run has produced a trace.

## [os-ui 0.1.76] — 2026-07-11

### Fix — multi-agent "Build & Run" is now observable and correct
- **Inter-node handoff no longer drops structured output (the real bug).** In a team graph (e.g. `performance_analyst → margin_analyst → evaluator → recommender`), each node's handoff was built from its *narration* (`finalText`) only — every node's **tool outputs** (`query_metric`/`query_data` rows, the evaluator's scorecard) were discarded, and the narration could be further truncated by the handoff budget. So the recommender asked the user for a scorecard it should have received. Now each node's handoff carries its narration **plus a compact rendering of its material tool results**, the most-recent node's block is **pinned against truncation** (packed newest→oldest), and a directive tells downstream nodes to **use prior data and never ask the user** for what a prior agent already produced.
- **Per-node observability.** The run response now returns, per node, a `status` (`ok`/`failed`/`denied`), its `finalText`, and each tool call with a one-line result summary — and the Run panel renders a node-by-node card list (status badge · output · tool calls) with a clearly delimited **Final output** section, so you can see what each agent did and what the result is.
- **Visible progress + no silent failure.** Pressing Run now immediately shows an animated "Running the team… `a → b → c → END`" banner. A node that throws is recorded as `failed` with its reason and returns the **partial** results up to that point, instead of aborting the whole run with an opaque 500.

## [os-ui 0.1.75] — 2026-07-11

### Fix — assistant answers now render as formatted markdown
- **Ask the OS and every "Talk to X" copilot rendered the model's markdown as RAW TEXT** (literal `**bold**`, `| tables |`, `### headings`) — there was no markdown renderer in the app at all. Added `react-markdown` + `remark-gfm` and a shared, safe `<Markdown>` component (raw-HTML off, links forced to `target=_blank rel=noopener`, wide tables scroll, house typography) used for assistant/copilot answers (user input stays plain).

### Fix — Talk to Data now returns real rows (and never lies about it)
- **Talk-to-Data answered about columns but never returned actual data.** Root cause: on any NL→SQL failure, the data grounding **silently swallowed the reason** and attached no evidence, so the copilot only saw the schema overview and reported "the context does not include actual data rows" — it couldn't even say a query was attempted. (The marts, the gold FQN `iceberg.<snake_domain>.gold_<slug>`, and the read principal were all verified correct.) Now: a successful query returns the real rows (presented as a compact markdown table); a failed query surfaces its honest `kind: message` so the copilot explains what happened and asks you to clarify — instead of denying the data exists.

## [os-ui 0.1.74] — 2026-07-10

### Feature — "Talk to…" Context Copilots (all 5 Context tabs)
- **A governed, read-only copilot on every Context tab** (Data · Knowledge · Files · Metrics · Connections). Each `Talk to X` panel assembles a DLS-scoped, metadata-driven overview of what *you* can see on that tab, runs the tab's existing governed retrieval **as the caller** (Data → NL→SQL over the lakehouse, Knowledge → knn retrieval, Files → file search; Metrics/Connections grounded on their catalog), packs it within the reasoning model's window via the **Context Assembler** (hard ceiling — no more 200K blow-ups), and answers with the reasoning model. New tab-module `lib/talk/` (contract-compliant) + `POST /api/talk/[tab]` (session-gated). Degrades honestly on retrieval/model failure — never fabricates.
- **Reasoning shown *separately* from the answer.** A dedicated reasoner keeps `reasoning_content` intact; the UI puts it behind a muted, collapsible "Show thinking" panel above the prominent answer, with real citation chips (only entitled ids, real deep links) and a collapsible "what ran" (SQL/retrieval) disclosure below.

### Fix
- **Pillar↔bet link is now two-way.** Linking a Big Bet to a Strategy pillar stamped only one side (`pillar.betIds`) and left `bet.pillarId` unset (and unlink didn't clear it); both directions now stay consistent.

### Infra
- **OpenSearch snapshot register Job is now a proper Helm hook** (`post-install,post-upgrade` + `before-hook-creation`), so it recreates cleanly on every `helm upgrade` instead of failing on the immutable-Job re-apply.
- **OpenSearch snapshot Jobs now actually run.** Both the register Job and the daily CronJob used `curlimages/curl` (named user `curl_user`) under `runAsNonRoot`, which the kubelet can't verify without a numeric uid → `CreateContainerConfigError` (the manual `#112` snapshot test passed, but the *automated* Jobs never started). Pinned `runAsUser/runAsGroup/fsGroup: 100` so the container starts and can write the snapshot-repo PVC.

## [os-ui 0.1.73] — 2026-07-10

### Infra
- **OpenSearch Backup & Restore now works.** The cluster had no snapshot repository (and couldn't register one — no `repository-s3` plugin, no `path.repo`). Added `path.repo` + a dedicated 20Gi snapshot PVC, an idempotent `register-opensearch-snapshot-repo` Job (fs repo `sovereign-fs`), and a daily 03:00 snapshot CronJob (gated on `opensearchSnapshots.enabled`, on for STACKIT). *(Deploying it rolls the OpenSearch StatefulSet once so the snapshot volume + `path.repo` take effect.)*
- **App image pull from the in-cluster Forgejo registry fixed** (node-level): a small additive DaemonSet configures each node's containerd to resolve `forgejo-http` + use plain HTTP for that one registry — so OS-built apps (e.g. the Campaign Manager) actually deploy instead of `ImagePullBackOff`.

### Refactor (Phase 2)
- **Tab-loose files consolidated into their modules** (per `ARCHITECTURE.md`): `apps.ts`→software · `governance.ts`/`approvals.ts`→governance · `platform*.ts`/`users.ts`/`recovery.ts`/`terminal-session.ts`→platform-admin · `gateway-usage.ts`→monitoring · `agent-*.ts`→agents · `data-handoff.ts`→data · `planning.ts`→strategy. 15 history-preserving `git mv`s; behavior identical (1857 tests). The `lib/` root is now essentially free of tab-loose files (only the two client hooks remain for Phase 3).

## [os-ui 0.1.72] — 2026-07-10

### Governance / OPA (the definitive flip-flop fix)
- **Fix (the recurring `query_data`/`retrieve` OPA-deny "flip-flop") — root-caused and made durable.** The chart seeds `data.grants` with **bare** principal keys, but os-ui's policy-compiler publishes at runtime via `PUT /v1/data/grants` with **`domain:`/`user:`-prefixed** keys — and a PUT is a *full-document replace*, so publishing **wiped the chart's bare seed**, after which `authz.rego`'s bare lookup missed → deny (until the next OPA restart re-read the seed → allow: the nondeterministic flip-flop). Now the chart seed lives at a **disjoint `seed_grants` path** (the runtime PUT to `data.grants` can never clobber it) and **`authz.rego` unions both documents**, resolving each principal under bare + `domain:` + `user:` forms. Fail-closed preserved. Verified with the real `opa` CLI (9/9 authz + 29/29 full policy suite). *(Also on the chart: OPA `--watch` + a complete `checksum/policy` annotation so a grant change reloads deterministically.)*

### Refactor (Phase 1b)
- **`lib/core` + `lib/infra` carved out** of the loose `lib/*.ts` files, per `ARCHITECTURE.md`: 48 files moved (history-preserving `git mv`) into `lib/core/` (config · session · auth · scopes · lifecycle · versioning · artifact-model · tabs · …) and `lib/infra/` (governed spine + clients: governed · agent-governed · os-mirror · secrets · k8s · …), 414 importers rewritten. Pure structural change — behavior identical (1857 tests unchanged). Establishes the one-way `tab → infra → core` dependency layering.

## [os-ui 0.1.71] — 2026-07-10

### Agents / context (the 200K fix)
- **Context Assembler** — a first-class, budget-aware context builder (`lib/infra/context/`) with a model-context registry (per-model window + reserved output, admin/env-overridable), tool-result **compaction** (row-sets → header + sample + "…N more", long text → head/tail), and a greedy pinned-first pack that **guarantees the prompt never exceeds the model window**. Wired into the single-agent harness, the multi-node graph handoff (assembled summary, not the full transcript), **and Ask the OS**. Fixes the `ContextWindowExceededError` (200K) agent-run failures. Ships with an embedding-relevance seam for Phase 2.
- **Agent data discovery** — an agent granted `query_data` now auto-gets `list_datasets`/`get_dataset`/`profile_dataset` (and knowledge/files equivalents), plus a "discover-before-you-act, never guess identifiers" directive, so agents resolve real FQNs instead of hallucinating table names.
- **Stale-FQN defense** — the ACT prompt now treats any table name in an agent's stored instructions as possibly stale and re-resolves to the current domain-gold FQN (a promoted dataset lives at `iceberg.<domain>.gold_<slug>`, never the owner's `personal_<uid>` lane).
- **Workspace default routing** now offers only **Standard / Reasoning** (the live admin role models), not the raw LiteLLM catalog.
- **Build/Run persistence** — a persisted activity marker + last-run report, so returning to the Agents tab shows "building/running…" or the last outcome instead of a blank slate.

### Knowledge
- **Tacit knowledge over MCP** — `author_knowledge` now takes per-step **and** workflow-level (`TACIT.md`) `tacit`; the knowledge guide (which described a non-existent `type`/`body`/`actors` API) is rewritten to the real tool.
- **Markdown-only knowledge is retrievable** — the chunker now chunks the workflow's prose body into citable units (previously prose-only workflows indexed 0 units).
- Knowledge tab sub-area **"Knowledge" → "General"** (siblings: General + Workflows).

### Data / Nav
- **Data tab: "Talk to Data"** replaces the raw Query-the-Lakehouse SQL editor (raw SQL lives in the Admin **Query** console); NL question → governed `/api/data/ask` → answer + results + the SQL it ran.
- **Users & Access** now lives only under **Admin** (removed the duplicate from Governance).

### Refactor (Phase 1a)
- **Connections** consolidated into `lib/connections/` as the reference **tab-module** (index/schema/store/README) per the new `ARCHITECTURE.md` contract.

## [os-ui 0.1.70] — 2026-07-09

Agent data-plane hardening — from a live end-to-end test of an agent reading/writing data, files, and knowledge through Trino/dbt/OPA.

### Governance / OPA (the recurring `query_data` deny — root-caused + fixed)
- **OPA no longer serves stale grants.** OPA loaded `/policies/data.json` once at boot with no reload and the Deployment's checksum annotation omitted `requiresApproval` — so a grant change (e.g. the cohort's `query`/`retrieve`) could silently never take effect, denying `query_data`/`search_knowledge` until a manual restart (the "flip-flop"). Now: the checksum annotation covers all policy/data fields **and** OPA runs with `--watch` (hot-reload). *(Live-confirmed: after reload, `query_data` returns rows and the cohort grant is present.)*
- **Fix (knowledge retrieval always denied):** `search_knowledge`/`retrieve` authorized on the **user id** instead of the **domain** (grants are domain-keyed), so it fell to an empty offline mock for everyone. Now gates on the domain principal, exactly like `query_data`.

### Agents
- **Reliable tool-calling on gpt-oss.** The worker model (`gpt-oss-20b`, OpenAI "harmony" format) leaked channel control tokens into tool names (`query_data<|channel|>commentary`) → intermittent tool errors that exhausted the agent's step budget. The tool-call parser now **strips harmony tokens** and **recovers commentary-channel tool calls**, and agent tool-calling routes to a new **admin-configurable `tools` model role** (defaults to the Qwen tier for native tool-calls; `LITELLM_TOOLS_MODEL` / Admin settings override).

### Data / Metrics (Cube)
- **Promotion is fail-closed.** Publishing a dataset to a domain asset now **independently verifies the physical gold materialized in the domain schema** before flipping the tier (502, tier untouched, if absent) — no more "promoted" assets whose gold only exists in the owner's personal lane. Added a governed **re-materialize/repair** path for an already-promoted-but-missing asset.
- **Cube fixes:** defining a metric requires a **promoted (domain-schema) gold** with a clear "promote to Shared first" message (a cube can only read the domain schema its `cube-sales` principal is entitled to); cube dimensions/`drill_members` are **reconciled to real mart columns** (can't reference a missing column like `region`); and the **Metrics tab is fail-soft** — one broken model renders an inline "unavailable" tile instead of 500-ing the whole tab.

### Infra
- **ClickHouse (Langfuse) is PVC-backed** with a `wait-for-clickhouse` init-container gating langfuse-web, so trace-schema migrations always run against a ready CH across redeploys. *(Deployed in 0.1.69; PVC live.)*

## [os-ui 0.1.69] — 2026-07-09

### Navigation / access
- **Menu now hides what a role can't use.** `LLM Gateway`, `Monitoring`, and the `MCP` setup tab are **builder+/admin only** (hidden from creators/students). Creators still connect over MCP — the `/api/mcp` endpoint + their per-user token are unaffected; only the configuration tab is hidden. (Governance was already builder+, and Admin/Components/Terminal/Query/About already admin-only.)
- **New Admin "Query" console** (Admin → Terminal → **Query** → About) — dual-mode **Lakehouse SQL + Cube** console for admins, over the governed read path (admin-scoped, 403 for non-admins).
- **Rename:** the visibility label **"Shared" → "Shared in Domain"** across every tab (scope switcher, badges, tiles) — internal keys/enums unchanged.

### Data (detail rework)
- **Removed the confusing "Advanced Build Rail."** Everything is now inline on one screen with section-level **Edit** (Documentation, Data quality, Metrics, Bring-in-data/Bronze, Configuration/dbt SQL). The three primary actions — **Turn into Silver · Turn into Gold · Archive** — moved to a single **action row at the bottom**.

### Strategy
- **Strategic-pillar headline target.** Each pillar now shows a **big target number** tied to a value-metric type — **EBIT · Revenue · Time Back Hours · # Risks Mitigated · Custom** (user-named, with an optional unit + monetary flag) — and a smaller **"so far: …"** achieved-to-date figure below it, with a subtle on-track/behind cue. Targets carry a **horizon** (year-end · 6 · 12 · 24 · 36-month) that computes a clear **end date** (default: year-end of the current calendar year). Only Builder/Admin set targets; creators view. New MCP tool `set_pillar_target` keeps agents in lockstep.
- **Currency is a tenant Admin setting** (EUR/CHF/USD + other ISO currencies), applied to monetary metrics only (Hours → `h`, Risks → integer count) — the Strategy tab never picks currency locally.

### Governance / Admin
- **Fix (User & Access edit):** the Platform Admin users surface had **no edit form** — only deactivate/reactivate/tenant-admin. Added an edit panel + `edit` op so an admin can change a user's **name/email/role/domains** and have it persist to the `os-users` mirror (admin-gated).

### Versioning
- **Software** version history is now **git-backed** — the app's Forgejo commit log is the version list, and *restore* re-commits a prior commit's files onto HEAD as a new auditable commit (non-destructive, governed). Version panel now shown on Software detail.
- **Data** datasets (no per-dataset repo) get an **append-only snapshot history** — each edit snapshots the prior `dataset.yaml`; restore is reversible. Version panel now shown on Dataset detail.
- **Knowledge:** a creator on a live + Shared **workflow** can now file **Request certification** (Marketplace rung) — admin-gated, no self-publish. (Personal-knowledge promote ladder already existed.)

### LLM Gateway
- **Fix (usage showed 0 requests / 0 tokens):** the usage panel called LiteLLM `/global/activity` **without a date range** (a bare call 400s) and read a `sum_*` shape this LiteLLM version doesn't return. Now passes a rolling 30-day window and sums the `daily_data[]` rollup (keeps `sum_*` back-compat) — real tenant totals show again.
- **Fix (Model Hub blank `[]`):** replaced the iframe to LiteLLM's empty `/public/model_hub` with an **OS-native model list** rendered from `/v1/models` (server-side, key-free) — the brokered models always show.

### Durability (infra)
- **Langfuse ClickHouse hardening.** ClickHouse was `emptyDir` (a pod/node roll wiped all trace tables); it is now **PVC-backed** (10Gi) on STACKIT. Added a `wait-for-clickhouse` **initContainer** on langfuse-web that polls CH `/ping` before the web container starts, so the schema migration always runs against a ready ClickHouse on every redeploy — no manual web-pod bounce. *(Enabling the PVC on an existing cluster needs a one-time `kubectl delete deployment clickhouse`.)*

## [os-ui 0.1.68] — 2026-07-09

### Agents / Governance (durability fix)
- **Fix (agent `query_data` flip-flop):** an agent-run's tool grants (`os-<systemId>` principal) lived only in an **in-memory registry** set at build time, so every os-ui pod restart (any redeploy) wiped them and the agent lost `query_data`/`query` until it was rebuilt — the recurring "works today, denied tomorrow" OPA-deny. The governed-tool endpoint (`/api/agents/tool`) now **lazily rehydrates a principal's grants from the persisted agent record** (the durable `os-agent-systems` mirror) on the first cold-start request, reproducing the exact Build grant vocabulary. **Fail-closed:** a missing/corrupt record grants nothing and falls through to OPA-deny; rehydration never broadens a grant. (App-MCP `app-<slug>` principals already self-healed via `rehydrateConnection`.) *(6 new fail-closed tests.)*

### Connections
- **Consolidated the three Connections sub-tabs into one screen** (matching Data/Metrics): existing connections grouped **All · My · Shared · Marketplace** at the top (with counts + source-domain tags), the **new-connection** flow below, then App-MCP connections, the connector catalog, and outbound access. Tile Open-only lifecycle preserved.

### LLM Gateway (STACKIT)
- **Fix (`sovereign-default` 404):** STACKIT's model id keeps its org prefix (`openai/gpt-oss-20b`); LiteLLM strips the first path segment as the provider, so it was sending bare `gpt-oss-20b` upstream → STACKIT 404 ("no fallback model group"). Model refs now doubled to `openai/openai/gpt-oss-20b`. *(Live-verified: `sovereign-default` + `sovereign-reasoning` return 200 through the gateway.)*

## [os-ui 0.1.67] — 2026-07-09

### Metrics / Cube
- **Fix (Cube 500):** generated Cube **view names contained spaces** (invalid Cube identifier) → the whole schema failed to compile and the Metrics tab 500'd. `cubeViewName` now emits a valid identifier; the gold→Cube scaffold also **skips a dimension whose name collides with a measure** ("defined more than once"). *(Live-verified: cube `/meta` returns 200.)*
- Removed a leftover demo **"Query" panel hardcoded to `daily_revenue`** (the phantom metric users never defined); the governed metric registry is the metric surface. `daily_revenue` stays in Cube (Superset + sales-agent depend on it).

### Nav
- **Marketplace** moved to the top entry row (after Cockpit), out of the Context section.

## [os-ui 0.1.63–0.1.66 · query-tool 0.4.1] — 2026-07-09

### Data
- Radically simplified **Bronze→Silver→Gold** refinement: two guided CTAs ("Turn into clean Silver Dataset" / "Turn into a harmonized Gold dataset"), key **auto-match + adapt** (text-normalize / cast reconcile), a **visual join graph**, and Bronze can no longer be promoted to Shared. Dataset preview auto-loads on detail open. **DuckDB removed** from the stack (Trino-only; docs + PDF updated).
- **Fix (query_data):** the `query_data` handler ran Trino as the caller's *first domain*, so a user was denied on their own `personal_<uid>` schema — now uses the uid for the owner's personal lane (cross-user isolation intact). *(os-ui 0.1.66; live-verified: owner reads own rows, others denied.)*
- **Fix (promotion):** the query-tool write guard compared the underscore schema to the dash domain → 403 on hyphenated-domain mart writes — now `sanitize_ident`s the domain. *(query-tool 0.4.1.)*

### Metrics
- Guided **Cube.js metric editor** (count/count-distinct[-approx]/sum/avg/min/max, ratio/derived, filtered measures, rolling/running windows, format, drill members, time granularity) with **live preview**.

### Nav / UX
- **5-section sidebar** (Plan · Context · Build · Monitor · Admin; Governance→Admin, Admin-first); standalone Settings tab removed. Shared-count badge counts promoted items.
- **Fix:** knowledge workflow detail crashed (`useConfirm` outside `ConfirmProvider`) — `WorkflowView` now self-wraps. *(os-ui 0.1.66.)*

### Admin / platform
- Domains **rename** control; dead **Spark toggle removed** (ML kept). Components status fixes; Sample-RAG entry + Seed-demo-queue button removed.
- Software: app creation now seeds a **real build→push CI workflow** + `REGISTRY_PASS` (fixes the app-image / UI-button pipeline for new apps).
- **Langfuse** ClickHouse schema migrated — traces persist. LiteLLM restored to the STACKIT 3-tier runtime (`sovereign-default` → gpt-oss-20b).

### MCP + Ask-the-OS
- MCP `build_gold_join` key-adapt + `define_metric` rich measures; guides/prompts + Ask-the-OS context brought to UI parity.

## [os-ui 0.1.62] — 2026-07-08

The deployed **os-ui image** carries its own version line (`osUI.image.tag` in
`values.stackit-selfhosted.yaml`). 0.1.62 is the STACKIT three-tier models +
embeddings migration + OS-wide lifecycle UX + Data/Metrics consolidation release,
live on the STACKIT tenant.

### Models & inference

- **STACKIT three-tier model set, admin-configurable.** All in-cluster Mistral
  model workloads (**Ministral** and **Magistral**) and the **model-server**
  component are **deleted** — all inference is STACKIT-managed, so no local model
  weights sit on the node disk.
  - **Standard / worker** — `openai/gpt-oss-20b` (`sovereign-default`)
  - **Reasoning** — `Qwen/Qwen3-VL-235B-A22B-Instruct-FP8` (`sovereign-reasoning`)
  - **Embeddings** — `Qwen/Qwen3-VL-Embedding-8B` (`sovereign-embed`), **4096-dim**
- **Models & Providers admin page** unified to a single live-sourced store. Each
  role (standard / reasoning / embeddings) is independently configurable by an
  Administrator; the catalog is sourced live from the LiteLLM gateway (generic /
  open-source — operators register their own models; the three above are helm
  defaults). Replaces the former split "Models" + "Providers" pages.
- **Agent builder** now offers only **Auto / Standard / Reasoning** — the
  embeddings tier is infrastructure-only, not a user-facing model choice.

### Embeddings migration

- **4096-dim embeddings** replace the prior 384-dim mock. OpenSearch knowledge
  and files indices recreated; `KNOWLEDGE_EMBED_DIM` and `FILES_EMBED_DIM` are
  wired from `retrieval.knnDimension` in the chart.

### OS-wide lifecycle UX

- **Artifact tiles show only "Open".** Archive / Restore and Version history live
  inside the opened detail view. **Delete** is surfaced only on already-archived
  items. Applied consistently across every tab.
- **Show-archived** reveals archived items in each tab's detail lists so Delete
  remains reachable without cluttering the working view.

### Data + Metrics tabs

- **Collapsed to a single screen** — subtabs removed; the query sandbox sits below
  the dataset / metric tiles on one page.
- **Dataset detail** gained a governed **"Preview first 50 rows"** section
  (DLS-filtered; never fabricated).

### Knowledge tab

- Prominent **"New knowledge"** action and My-knowledge focal view.
- **Full Personal → Domain → Marketplace promotion** via the governance ladder.
- **Git-backed versioning** for personal knowledge items.

### Provenance tags

- **Source-domain tags** appear on every artifact shown in Shared or Marketplace
  scope (all tabs), making same-named artifacts from different domains unambiguous.

### Sidebar restructured

- **5 named sections:** Plan / Context / Build / Monitor / Admin (was a flat
  business-tabs list + a Platform group).

### Components tab & Governance

- **Postgres** now detected via StatefulSet fallback (fixes false-negative status).
- **dbt** status shows `"on-demand"` (was incorrectly red).
- **Sample RAG agent** removed from the component registry.
- **"Seed demo queue"** button removed from the Governance page.

### Software delivery pipeline

- **`appImageRef`** now serves the real CI-published image (was the whoami
  placeholder).
- **`ci-runner` pod** gains `fsGroup: 1000` so it can register its runner,
  fixing the `CrashLoopBackOff` that blocked pipeline runs.

### User & Access

- Edit path regression-tested — **6 new route tests** covering the User & Access
  edit flow.

## [os-ui 0.1.32] — 2026-07-05

The deployed **os-ui image** carries its own version line (`osUI.image.tag` in
`values.stackit-selfhosted.yaml`), independent of the chart/app semver. 0.1.32
is the durability + 4-role release, live on the STACKIT tenant.

### Added

- **DURABILITY: one shared OpenSearch mirror behind every user-facing store**
  (`os-ui/lib/os-mirror.ts`). Approvals, audit, artifacts, apps, agent systems
  (incl. `AGENT.md`/`MEMORY.md`), datasets, knowledge, files, dashboards, big
  bets, users, domains, marketplace, pillars, prefs and role-config all
  write-through to OpenSearch and hydrate on boot — **artifacts survive
  redeploys and node-rolls**. Root cause fixed once, centrally: the old
  per-store probe treated a missing index (404 on a fresh cluster) as "mirror
  down forever", so the index was never created and every pod roll wiped state;
  the shared core creates the index on 404, never throws into a request, and
  lazily re-probes/self-heals. Requires the OpenSearch PVC
  (`deploy/opensearch-pvc-migration.sh` migrates a live cluster). See
  `docs/decisions/0003-durability-os-mirror.md`.
- **Data M1 — the Data golden path is physical end to end**: upload → a real
  Bronze Iceberg table in a per-user schema (`iceberg.personal_<uid>`) →
  Explore → Silver → Gold join → **publish-on-approval** (the Builder's
  approval runs the physical publish; the tier flips only on ✓) → Cube →
  **Talk to your data v2** (governed NL→SQL: canView-scoped schema context, one
  validated read-only SELECT, executed through governed Trino under the
  caller's row filters/masks, grounded answers). Live Iceberg writes verified
  on **Polaris 1.1.0-incubating**.
- **MCP Waves A + B**: the physical pipeline tools (`ingest_dataset`,
  `transform_silver`, `build_gold_join`, `profile_dataset`), the sharing-ladder
  split (`request_promotion` owner-filed / `approve_promotion` Builder-applied),
  `query_metric`, `run_agent_system`, Science reads (`list_models`/`get_model`),
  Big Bet updates, Connections tools, and read-back parity (`list_*`/`get_*`
  for every buildable artifact) — ~55 governed tools total. Internal Agent-tab
  systems dispatch through the **same governed toolset** under their owner's
  identity (`lib/agents/build/os-tools.ts`) — front door, no back door
  (`docs/decisions/0005-mcp-front-door-invariant.md`).
- **Backups Tier 0–2** documented and wired: nightly `pg-dump` CronJob, nightly
  Velero off-cluster volume backups, and the standing pre-upgrade backup gate
  (`deploy/pre-upgrade-backup.sh`); honest gap list in `docs/backups.md`,
  drills in `docs/runbooks/restore-drill.md`
  (`docs/decisions/0004-backups-tiers.md`).
- **SECURITY / role model: 4 ranks** — `creator (0) < builder (1) < domain_admin (2) < admin (3)`.
  The new **`domain_admin`** role carries every Builder capability PLUS (a) user
  administration scoped to their OWN domain(s) only — invite, edit, deactivate/
  reactivate, and role assignment **up to builder** (never `domain_admin` or
  `admin`; only the platform Admin appoints domain admins) — and (b) all
  domain-scoped governance approvals (incl. within-domain cost caps). Enforced
  server-side per call in `/api/governance/users` via new pure predicates in
  `lib/governance/roles.ts` (`canAdministerUsers` floor, `userAdminInScope`
  domains-subset rule, `canTouchUser` no-lateral/no-upward), every mutation
  audited with the actor. Builders are approvers, NOT people-admins (user admin
  moved from builder → domain_admin). Tenant powers (strategy pillars,
  cross-domain bets, marketplace certification, the whole Platform group, cost
  caps, role matrix, models, domains) stay platform-admin-only; the Platform
  Users tab keeps its 0.1.31 admin-only gating. Legacy/unknown stored roles
  still normalise to `creator`; nobody is auto-promoted. Builder-floor gates
  across the OS now compare by rank (`roleAtLeast`), so `domain_admin` inherits
  every Builder surface, incl. the 6 builder-floor MCP tools; `whoami`,
  `list_capabilities`, the MCP orientation and prompt role-banners describe all
  4 roles. The `/platform/roles` matrix gains a Domain admin column
  (`manage @ governance` = memberships + domain user-admin); the admin
  never-locked-out invariant is unchanged. See
  `docs/decisions/0001-four-rank-roles.md` and
  `docs/decisions/0002-sharing-ladder.md`.

### Changed

- **Nav consolidation**: Tutorials moved into the main tab group; **Governance**
  tops the Platform group at **builder+** (Domain admins included by rank); the
  remaining Platform entries (Admin, Components, Terminal, About/Licenses) are
  admin-only; the **Workbench tab is retired** from the sidebar (the workload
  stays chart-optional; old routes redirect).
- **Console UX**: the Terminal auto-connects on open and re-attaches to a live
  session across navigation; Dagster's public ingress now requires operator
  basic-auth (`ingress.dagsterBasicAuthSecret`) since Dagster OSS ships no
  login of its own.

### Documentation

- OS guide refreshed to the current architecture (sharing ladder, physical Data
  path, MCP surface, durability, tab map) + regenerated PDF; new ADRs in
  `docs/decisions/`; new runbooks `docs/runbooks/helm-upgrade.md` (pre-upgrade
  backup rule + the ClickHouse SSA `--force-conflicts` recovery) and
  `docs/runbooks/deploy-os-ui.md` (the image-only update path).

## [0.2.0-alpha.11] — 2026-06-30

Headline: **documented STACKIT sizing & capacity recommendations** learned from
the live deploy — the node disk holds container images + local model weights and
is fixed; real data scales independently on object storage / PVCs.

### Changed

- **Node disk default 200 GB.** `node_volume_size_gb` (Terraform) now defaults to
  200 (was 50), with a comment explaining the disk holds container IMAGES + local
  MODEL weights (all Layer 1–4 images ~40–60 GB + the in-box model), NOT user
  data. 80 GB filled during deploy → disk-pressure → node cordoned → pods
  unschedulable; 200 GB is the verified floor. Mirrored in
  `terraform.tfvars.example`.

### Documentation

- **Sizing & capacity guidance.** New "Sizing & capacity" subsection in the OS
  guide (+ regenerated PDF) and a deploy README note: a small RAM / node-disk /
  data-storage table clarifying what each is for and how it scales. Key facts:
  STACKIT `m3i.16` = 16 vCPU / 128 GB RAM (ran ~2–4%); the node disk is FIXED and
  does NOT grow with the dataset; real DATA lives on independently-scalable
  storage (Iceberg lakehouse on object storage — in-cluster MinIO for the demo →
  STACKIT Object Storage / S3 for TB-scale — plus PVCs for OpenSearch, Postgres,
  ClickHouse, MLflow). Don't confuse node RAM (128 GB) with node disk.

## [0.2.0-alpha.10] — 2026-06-30

Headline: **the live platform** — every tab reworked to Apple-grade simplicity,
real Microsoft Graph + SMTP mailer, the full Layer 1–4 stack deployed and
green on STACKIT, a reworked Apple-grade user guide + PDF, and the Northpeak
e-commerce seed running live across all tabs.

### Added

- **Home / Cockpit split.** Home is now a welcoming entry point; Cockpit is the
  at-a-glance operational overview. Navigation restructured to match.
- **Microsoft Graph + SMTP pluggable mailer.** Microsoft Graph is the preferred
  delivery path (OAuth 2.0 client-credentials); SMTP is the automatic fallback.
  Auth onboarding works without email (SMTP optional, verification skipped when
  unconfigured).
- **Full Layer 1–4 self-hosted overlay for STACKIT.** Everything-on deploy
  brings up Trino, Cube, Dagster (dbt-trino adapter), Workbench, Terminal,
  Forgejo, MLflow, KServe, ml-agent, and JupyterHub in one overlay.
  Five re-upgrade issues resolved; Layer 4 gated on `ml.enabled`.
- **Northpeak e-commerce seed (aligned).** Fictional Northpeak case-study seed
  updated to match the reworked Big Bets and Strategy APIs; runs live across
  all 16 tabs for the capstone teaching demo.
- **Reworked Apple-grade user guide + PDF.** Full guide rewritten with Apple
  design philosophy — complexity hidden behind elegant surfaces, every section
  covers a real tab end-to-end.

### Changed

- **Strategy tab → 3 sections.** Pillars as centerpiece; full-screen bet detail
  replaces the old drawer pattern. Big Bets reworked: create / portfolio /
  detail flow.
- **Agents tab → one page.** Collapsed to a single operational view; Mine
  relabelled **Personal**, My Domain relabelled dynamically to the tenant name.
- **Software tab → chat-centric one-pager.** Four-step flow: one page → create
  → build → monitor, with Forgejo and Claude-chat wired in.
- **Platform-section scoping.** Platform internals (governance, infra config,
  admin) moved to the Platform tab; user-facing tabs stay focused on work.
- **Knowledge tab → vertical workflow flow.** Ingest → enrich → retrieve →
  publish flow replaces the flat layout; nav reorder puts Knowledge in context.
- **Data and Personal labels.** "Data" label clarifies data-plane tabs; personal
  workspace relabelled for consistency across the UI.
- **Graceful degradation.** `FORGEJO_PASSWORD` is now optional; os-ui boots
  cleanly when Forgejo is disabled or unconfigured.
- **Sales Assistant removed.** ACME worked-example removed; `listModels()` is
  now RLS-scoped.
- **ml-agent startupProbe + Harbor image fix.** Blocking warmup no longer kills
  liveness; Harbor image reference corrected to a pullable tag.

## [0.2.0-alpha.9] — 2026-06-30

Headline: **the full platform** — every workspace tab is now integrated and real
authentication replaces the mock/fake-user auth. On top of the alpha.8 Agents
tab + governed Trino + live agent-runtime + local reasoning tier, this release
brings up all sixteen tabs as one consolidated, OPA-governed surface, secured by
real scrypt-hashed credentials and a secure first-run bootstrap. **636 tests.**

### Added

- **All 16 tabs integrated.** The OS UI is now the full platform — **Data,
  Files, Knowledge, Connections, Software, Metrics, Dashboards, Science,
  Marketplace, Monitoring, Governance, Strategy, Big Bets, Home, Tutorials,**
  and **Platform Admin** — consolidated onto `main` on top of the alpha.8
  **Agents** tab, governed **Trino** query engine, **live agent-runtime**, and
  **local reasoning** tier. Cross-tab seams are **OPA-governed**: every
  cross-surface read/write is routed through policy, so a capability granted in
  one tab does not silently leak into another.
- **Real authentication.** The mock/fake-user auth is **replaced** with real
  credentials: **scrypt-hashed** passwords, a **secure first-run admin
  bootstrap** (one-time bootstrap token → **forced email + password** on first
  sign-in → the bootstrap credential **auto-deletes**), **master-key recovery**
  for locked-out admins, and an **onboarding wizard** for first-run setup. No
  fake user, no default password.

### Changed

- **Mock auth → real auth across the OS UI.** Sign-in, session, and the
  auth/me/login/logout routes now authenticate against real, hashed credentials
  with the secure bootstrap/recovery flow above, replacing the alpha.1
  teaching-mode mock user.

## [0.2.0-alpha.8] — 2026-06-29

Headline: the **consolidation release** — agents now **execute for real**. This
folds together the central governed query engine, a **live agent-runtime** that
replaces the alpha.6 in-process mocks, a **local reasoning tier**, and a
**two-local-Mistral** model default — all on the alpha.7 governance fixes.

### Added

- **Central governed Trino + a DuckDB personal/sandbox lane.** A central,
  policy-governed **Trino** query engine is the shared analytics plane (every
  query routed through the governed spine), with **DuckDB** providing the
  fast, embedded **personal / sandbox** lane for individual exploration that
  never touches the shared engine.
- **Live agent-runtime + 5 live BuildAdapters.** The Agents tab no longer runs
  against in-process mocks (alpha.6): a **live agent-runtime** with **five live
  BuildAdapters** means agents **execute for real**, fully governed —
  model/connection/tool calls routed **LiteLLM → OPA → Langfuse**, **Cilium
  default-deny egress** on agent workloads, and **CronJob**-backed schedules for
  scheduled systems.
- **Local Magistral 24B reasoning tier.** A self-hosted **Magistral 24B**
  reasoning model served on **llama.cpp** (capped at **6 cores**) adds an in-box
  reasoning tier — no provider key, fully offline.

### Changed

- **Default model routing → two local Mistral models.** The default is now
  **two-local-Mistral**: the **reasoning** tier resolves to the local
  **Magistral 24B** and the **fallback/light** tier to the **in-box Ministral**,
  with **STACKIT off by default**. The stack's default reasoning + chat path is
  now fully self-hosted and permissive out of the box.

### Fixed

- Consolidated the **alpha.7 governance/authorization fixes** (the six Agents-tab
  view-vs-edit / read-only-authorizes-write / disabled-agents-still-run /
  phantom-handoff / Marketplace double-list findings) into this release.

## [0.2.0-alpha.7] — 2026-06-29

### Fixed

- **Agents tab — fixed 6 governance/authorization findings from code review**
  (view-vs-edit auth on Run/Probe, read-only-authorizes-write,
  disabled-agents-still-run, phantom-handoff, Marketplace double-list).

## [0.2.0-alpha.6] — 2026-06-29

Headline: the new **Agents tab** — a three-level agent IDE for building, governing,
and running multi-agent systems entirely inside the OS UI.

### Added

- **Agents tab — three-level agent IDE.** Navigate **Systems → canvas → agent
  editor**: a list of agent systems, a per-system visual canvas (supervisor +
  members with derived routes), and a focused editor for each individual agent.
- **Dual-mode editing, one source of truth.** A drag/connect **SVG canvas**, a
  self-hosted **Monaco** text editor, and an **agent-system helper** (chat) all
  edit the *same* `system.yaml`, which is versioned in Forgejo. Edits made in any
  mode round-trip losslessly through the shared schema/compiler.
- **Build = execute + verify, with the governed-gateway invariant.** "Build" does
  not just generate config — it executes the compiled system and verifies it,
  with **every** model/connection/tool call routed through the governed gateway
  (no agent reaches a capability it was not granted).
- **Per-agent model picker** over the LiteLLM model list (light/reasoning/vision
  tiers), **grants & capability governance** (granted connections work;
  non-granted are blocked; writes are held for approval), **routing** rules,
  **run / schedule / toggle** at the system level, **fork-to-own**, and a
  **validation gate** that must pass before a system can build/run.

> **Note (honest scope):** in this release **Build executes against in-process
> mocks** (five mock Build adapters + a mock Forgejo-backed store). The
> live-service adapter implementations (real Forgejo, real model/connection
> backends) are a deliberate follow-up before real deployment.

## [0.2.0-alpha.5] — 2026-06-29

Headline: the **default light model is now Ministral 3 (3B, Apache-2.0)** — the
**only in-box self-hosted default**. The self-hosted default tier is now
**Apache-clean** and the model server is **right-sized** for the smaller weights.

### Changed

- **Default self-hosted model → Ministral 3 3B (Apache-2.0).** `modelServer.model`
  is now `ministral-3:3b-instruct-2512-q4_K_M` (~2.95 GB, verified against the
  Ollama library), serving the **light tier** (chat, coding, tool-selection).
  LiteLLM `sovereign-default` / `sovereign-mock` routes and
  `values.private.example.yaml` updated to match. Escalation/fallback tiers
  (optional bigger self-host, STACKIT premium/vision) are unchanged.
- **Model server right-sized.** `modelServer.resources` dropped from 5Gi/8Gi back
  to **3Gi req / 4Gi limit** to fit the ~3 GB Ministral 3 3B working set.

### Removed

- **No non-permissive model option ships in-box.** The previous non-permissive
  opt-in default alternative — and its license records — are removed. The
  self-hosted tier is now **Apache-2.0 only** (Ministral 3).

## [0.2.0-alpha.4] — 2026-06-29

Headline: the OS gains an **in-browser code editor** for Layer 3 apps, a
**self-hosted model-serving + routing** stack (self-hosted default + LiteLLM
fallback/cost-caps/rate-limits to STACKIT), and **experimental** in-UI
**terminal** and **domain-builder workbench** tabs (off by default).

### Added

- **In-browser code editor for Layer 3 apps (Monaco).** The Software golden path
  gains a **Code** panel beside the build assistant: a file tree of the app's
  Forgejo repo with a **Monaco** editor; Save commits back to Forgejo on `main`
  (CI → Harbor → Argo CD pick it up). Repo access is **Builder/Admin-gated**
  through a server route — no Forgejo URL/credential reaches the browser.
  - **Sovereignty / air-gap:** Monaco's `vs/` assets are **self-hosted from the
    app** (`public/monaco/vs`, generated at build time from the pinned
    `monaco-editor` dependency by `scripts/copy-monaco.mjs`) and the loader is
    pinned to the **same-origin** path `/monaco/vs`. **No CDN fetch** — the
    editor works fully offline.
- **Self-hosted model serving + routing.** New `model-server` component: a CPU
  OpenAI-compatible LLM runtime (**Ollama**, MIT) serving **Ministral 3 3B
  (`ministral-3:3b-instruct-2512-q4_K_M`, Apache-2.0)** as the **default chat
  backend**, replacing the mock LLM — fully offline, no provider key, **N
  replicas** behind LiteLLM load-balancing (`modelServer.replicas`). The mock
  model is retained for offline embeddings.
  - **License:** Ministral 3 ships under **Apache-2.0** (OSI-permissive). We ship
    only the Ollama engine; the weights are **pulled at runtime, not
    redistributed** (recorded `bundled=no` in `licenses/components.tsv`;
    documented in `NOTICE` + `THIRD-PARTY-LICENSES.md`). The self-hosted default
    is **Apache-clean**.
  - **LiteLLM router:** fallback chain (self-hosted Ministral 3 → optional bigger
    self-host → STACKIT last-resort), with retries, timeouts, circuit-breaking
    (`allowed_fails`/`cooldown_time`), and load-balancing. **STACKIT AI Model
    Serving** (`Qwen/Qwen3-VL-235B-A22B-Instruct-FP8`) is wired as the
    **vision** route + **last-resort** only — never the default; key via
    **External Secrets**, with a dedicated **per-model spend cap** and per-key
    **rate limits** on the agent virtual key.
  - **Config alternatives/toggles:** swap the default model
    (`modelServer.model`); optional GPU **vLLM** bigger model
    (`modelServer.big.enabled`, off by default).
  - **Private overlay:** `values.private.yaml` (gitignored) registers extra
    self-hosted endpoints + extends the fallback chain without touching public
    defaults — see `values.private.example.yaml`.
- **Experimental — in-UI Terminal (off by default).** A sandboxed web terminal
  tab (`terminal.enabled=false`): xterm.js front-end + a token-brokered
  WebSocket to a locked-down `sandbox-shell` pod. **Prototype**, pending the
  design decisions in `docs/terminal-tab-design.md`. Not wired into the default
  deploy.
- **Experimental — domain-builder Workbench (off by default).** A code-server
  workbench tab (`workbench.enabled=false`) for domain builders, brokered through
  a session API to a per-user `code-server-workbench` pod. **Prototype**, pending
  the user's 7 open design decisions in `docs/workbench-tab-design.md §6`. Not
  wired into the default deploy.

### Changed

- **UI labels:** the **Structured Data** tab/page is now **“Data”** and
  **Unstructured Data** is now **“Files”** (display labels only; routes
  `/data` and `/unstructured`, type keys and internal identifiers are unchanged).

### Governance

- **Open-source Git governance.** Added `GOVERNANCE.md` (roles, lazy-consensus
  decision-making, how to become a maintainer, SemVer release process),
  `SECURITY.md` (private vulnerability reporting via GitHub Security Advisories +
  `security@datamasterclass.com`, coordinated disclosure), `.github/CODEOWNERS`
  (the `@Data-Masterclass/maintainers` team owns the tree), a pull-request
  template, and YAML issue forms (`bug_report.yml`, `feature_request.yml`,
  `config.yml` — blank issues disabled, security routed to advisories).
- **CI workflow** (`.github/workflows/ci.yml`) running on pull requests to `main`
  with stable, required-check job names: `build` (os-ui), `helm-lint`, and
  `secret-scan` (gitleaks); actions pinned to commit SHAs.
- **Branch protection** on `main` (public repo): PR required with 1 approval +
  CODEOWNERS review + green CI, **signed commits required**, linear history, and
  admin self-merge bypass for the sole maintainer.

## [0.2.0-alpha.3] — 2026-06-29

Headline: a **clean deploy now brings the agents up green on its own** — the
LiteLLM schema is migrated and the scoped agent key registered without relying
on Helm/Argo hooks — plus the public console links, a stable ingress IP, and a
ClickHouse OOM fix from the live STACKIT shakedown.

### Fixed

- **Agent-Core clean-deploy fix — agents come up green without `--no-hooks`
  gaps.** A fresh install left the agents returning **401s**: the LiteLLM Prisma
  schema was never created and the scoped agent virtual key was never
  registered. Both steps were **hook-gated**, and the deploy is forced to run
  `helm ... --no-hooks` (the argo-cd `argocd-redis-secret-init` pre-upgrade hook
  fails on this cluster), so both were silently skipped.
  - **Schema migration** now runs as a `db-migrate` **initContainer** on the
    LiteLLM proxy pod (`prisma migrate deploy`), part of the Deployment so it
    runs on every pod start regardless of `--no-hooks` / hooks-disabled / ArgoCD
    sync. It gates the proxy (the proxy never serves before the schema exists)
    and is independent of `DISABLE_SCHEMA_UPDATE`. 2Gi limit (1Gi OOMKills on a
    cold DB). The subchart `migrationJob` stays enabled only for the
    `DISABLE_SCHEMA_UPDATE=true` it sets on the proxy.
  - **Agent key** (`litellm-agent-key-init`) is converted from a Helm
    post-install/post-upgrade **hook** to a **normal sync-wave resource** (apps
    tier) so a plain `helm install` (hooks on OR off) and ArgoCD sync always run
    it; an ArgoCD `Replace=true` sync-option lets the immutable Job recreate
    idempotently on later syncs.
  - Validated on local kind: schema migrates from an empty DB (0 → 66 tables);
    a clean apply brings LiteLLM + sample-agent + poet-agent up green with the
    agent key returning 200 (no 401) and no manual steps.
- **OS UI console links use the public ingress URLs when deployed**, not
  `localhost`: the Next.js console route is `force-dynamic` and derives each
  console URL from its `consoleEnv` / matching ingress host at request time.
- **Static reserved ingress public IP.** The ingress-nginx LoadBalancer is
  pinned to a reserved STACKIT public IP via the
  `lb.stackit.cloud/external-address` annotation, with the address tracked in
  Terraform — so the IP (and the DNS records pointing at it) survive LB
  re-creation.
- **ClickHouse memory limit 2Gi → 3Gi** to stop the `OOMKilled` crashloop
  (resident caches + Langfuse schema migrations exceeded 2Gi).

## [0.2.0-alpha.2] — 2026-06-29

Headline: **four golden paths** become demonstrable end-to-end, the in-cluster
database moves to a **plain Postgres** that survives STACKIT's SKE-in-an-SNA
internal-DNS wall, startup is **orchestrated** so the node no longer OOMs, and
the bare zone **apex** now serves the OS UI.

### Added

- **Four golden paths** (agent / science / software / connections).
  - **Agent** — a Sales Assistant vertical slice: `AGENT.md` + `MEMORY.md`
    shipped as a versioned ConfigMap, a supervisor running in the OS UI over the
    governed LiteLLM + OPA + Langfuse spine, with a scoped key and approval-gated
    high-stakes tools (CRM write, knowledge certify).
  - **Science** — churn model as a governed tool (`predict`), a Dagster
    retrain pipeline (off by default), MLflow-tracked re-train → re-certify loop.
  - **Software** — per-app builds in the Software tab (Forgejo Actions → registry
    → Argo CD → subdomain), with an optional Harbor registry (off by default).
  - **Connections** — manually-credentialed API/MCP/Database/SaaS connections
    whose capability profile compiles into per-connection OPA policy data; the
    credential lives only in Secrets Manager (External Secrets, opt-in). Worked
    examples: Notion MCP + Salesforce API, allowlisted on the egress proxy.
- **Apex route.** `ingress.hosts.osUIApex` adds a second os-ui Ingress on the
  bare zone apex (e.g. `agentic.datamasterclass.com`), with its own TLS, so the
  apex serves the OS UI instead of 404ing next to `os.<zone>`. Set in the
  self-hosted overlay.
- **PriorityClasses** (`sovereign-os-infra` / `sovereign-os-app`) protecting the
  data layer under memory pressure; gated so local-kind still admits every pod.

### Changed

- **Plain in-cluster Postgres is now the default** (`postgres.engine: plain`,
  `cnpg` opt-in). A self-contained StatefulSet on the official `postgres` image
  that never talks to the Kubernetes API — fixing the **STACKIT SKE-in-an-SNA
  internal-DNS wall** that hung CloudNativePG's API-dependent bootstrap. It
  reproduces the CNPG path exactly (same `pg-rw`/`pg-ro`/`pg-r` Services, app DB
  + per-`extraDatabases` role/db/grants) so every consumer connects unchanged.
- **Orchestrated startup — no OOM.** Argo CD **sync-waves** (infra 0 / middleware
  1 / apps 2) stage the rollout, **resource requests** add memory backpressure,
  and **PriorityClasses** evict app pods before the DB — replacing the ~30-pods-
  at-once boot that spiked > 32 GB and OOMKilled LiteLLM / errored OpenMetadata.
  Both database engines (plain StatefulSet **and** CNPG cluster) carry the wave-0
  annotation, infra priority, and bumped memory requests/limits.

### Fixed

- **NetworkPolicy DNS egress on `:8053` — the SKE-in-an-SNA root cause.**
  Gardener/SKE runs CoreDNS listening on **8053** (the `kube-dns` Service remaps
  `53 → 8053`), and Calico enforces egress **post-DNAT**, so a policy that only
  allowed port 53 silently dropped every pod's DNS. `allow-dns-egress` now
  permits UDP/TCP **8053** alongside 53, fixing the all-night cluster-internal
  resolution failures (`pg-rw` and internal-API i/o timeouts) on both the
  multi-node and single-node STACKIT SKE deploys. With this fix plus the default
  **plain in-cluster Postgres**, the stack was validated **GREEN on live
  STACKIT** — Postgres up, all 5 governed tools reachable, and the Components
  API healthy.
- **OS UI console links** no longer point at `localhost` when deployed: each
  console URL derives from the matching ingress host (`soa.consoleUrl`); tools
  with no public host hide their "Open" link.

## [0.2.0-alpha.1] — 2026-06-28

Headline: the OS UI becomes a **teaching-ready, multi-tenant workspace**, the
**Admin Console is merged natively into the OS UI** (one app, one image), and a
full **STACKIT (EU) deploy path** lands with both a self-hosted (Mode A) and a
managed-services (Mode B) topology.

### Added

- **Teaching-ready multi-tenant OS UI.**
  - Identity & sessions: sign-in page, cookie session, auth/me/login/logout API
    routes, and route-guarding middleware.
  - Tenancy: per-user **domains** as the tenant scope, plus **user management**
    (users page + users API).
  - **Artifact lifecycle** `Personal → Shared → Certified` with admin-gated
    promotion. Certified artifacts publish cross-domain into a **Marketplace**;
    other users "add" a Certified artifact, which drops a scoped
    `certified-copy` into their own workspace. The server-side scoping rules are
    the security boundary regardless of backing store.
  - **In-app authoring** surfaces for datasets, dbt transformations, Cube
    metrics, dashboards, agents, and knowledge docs — each created and versioned
    as a lifecycle artifact.
- **STACKIT deploy automation** (`deploy/`):
  - Terraform for an SKE cluster + DNS zone, and (Mode B) STACKIT managed
    Postgres Flex, OpenSearch, Object Storage, Secrets Manager, AI Model
    Serving, and Container Registry.
  - Argo CD **app-of-apps** GitOps bootstrap (ingress-nginx, cert-manager,
    external-secrets, CloudNativePG, Velero, KEDA) and the umbrella app.
  - `deploy/Makefile`, `render-values.sh`, `publish-images.sh`,
    `push-secrets.sh`, and example `terraform.tfvars.example` / `.env.stackit.example`
    (placeholders only; real state/creds are git-ignored).
  - A local **`deploy/stackit` control CLI** + launchd scheduler
    (`on`/`off`/`deploy`/`destroy`/`urls`/`open`/`schedule`) to drive cost
    windows from a workstation.
- **Mode A (self-hosted on SKE)** topology: `enable_managed_backends=false` runs
  every backend in-cluster from the self-contained chart and pauses fully with
  the node pool. New `values.stackit-selfhosted.yaml` overlay.
- **Single-node STACKIT install guide** (`docs/stackit-deployment-guide.md`) —
  the **recommended, end-to-end-verified** path: one `g2i.8` node (8 vCPU / 32 GB)
  in a single AZ, node pool pinned `min=1/max=1`, the full self-contained L1–L3
  stack (~14 GB) bundled in-cluster, scaled to 0 off-hours. Captures every issue
  hit on the first real deploy and the validated config that fixes each.
- **Chart Mode-B production templating**: a per-tool **Ingress** template
  (`ingress.yaml`, off unless `ingress.enabled=true`), external-backend wiring,
  `imagePullSecrets`, and an os-ui ServiceAccount/Role.
- **Licensing/governance**: Contributor License Agreement (`CLA.md`) + CLA CI
  workflow, `TRADEMARKS.md`, and brand trademark-lockup assets.

### Changed

- **Admin Console merged into the OS UI.** Its functionality now lives natively
  as the **Platform → Components** surface. The standalone `admin-console` image
  is **deprecated and off by default** (`adminConsole.enabled=false`); the OS UI
  image now builds from the repo root and bakes in the component docs.
- **Entity corrected to Borek Data Ventures UG (haftungsbeschränkt)** across SPDX
  headers, `LICENSE`/`NOTICE`, and scripts (previously "Data Masterclass GmbH").
- OS UI branding/title refresh; docs (the end-user Guide + PDF, getting-started,
  component docs) updated for OS UI v1.0 and the Components surface.
- `values.stackit-managed.yaml` expanded for the Mode-B managed topology.

### Fixed

- Mode A binds bundled stateful components against the **SKE default
  storageClass** (empty class) instead of a hard-coded class.
- Production chart-templating corrections for external backends, image pull
  secrets, and Ingress gating so the local/Mode-A path renders unchanged.
- **STACKIT Terraform hardened from the first real SKE deploy:**
  - Kubernetes default raised to **`1.34`** (the old `1.31` is no longer offered
    by SKE and is rejected at apply).
  - Default machine flavor **`g2i.8`** (8 vCPU / 32 GB; `c1.4` is deprecated).
  - SKE **cluster name truncated to ≤ 11 chars** (`substr(replace(name,"-",""),0,11)`)
    — SKE rejects longer names.
  - New **`network.tf`** creates a routed `/24` so the cluster can attach to the
    project's **STACKIT Network Area (SNA)** (`stackit_ske_cluster.network`).
  - **Kubeconfig `expiration = 2592000`** (30 days) — the ~1 h default expired
    mid-deploy and corrupted installs.
  - **Terraform defaults are now the verified single-node setup** — a plain
    `tofu apply` yields one **`g2i.8`** node in a **single AZ (`eu01-1`)**, node
    pool pinned **`min=1/max=1`**, Kubernetes **`1.34`**. Multi-node and Mode-B
    stay available via explicit tfvars overrides but are now **known-blocked**
    (see Known limitations). (Multi-AZ requires `max ≥ #AZs`.)
- **OS UI console links no longer hard-code `localhost` on a real deploy.** The
  os-ui chart template now **derives every browser-reachable console URL from the
  ingress host** as `https://<tool>.<domain>` (new `soa.consoleUrl` helper) when
  `ingress.enabled` — so Superset/Langfuse/Forgejo/Argo CD/OpenMetadata links in
  the deployed UI point at the public ingress, not `http://localhost:8088` etc.
  Tools with no public ingress host (e.g. Dagster) resolve to an empty URL and the
  UI **hides their "Open" link** instead of linking to an unreachable localhost.
  Local-kind keeps the port-forward defaults.
- **`global.profile: local`** is required for the self-contained overlay so the
  chart generates the bundled credential Secrets (`profile: stackit` skips them,
  causing `CreateContainerConfigError` on ~17 pods). The private-registry pull
  secret is attached to the namespace **ServiceAccounts** (the `global.imagePullSecrets`
  map/string formats clash between bespoke and subchart pods). Bespoke images must
  be built **`linux/amd64`** (ARM images crash on SKE with `exec format error`).

### Known limitations / scaffolded

- The **in-app authoring backends are partly scaffolded.** Authoring produces
  **draft specs/plans stored as lifecycle artifacts** (with full Personal/
  Shared/Certified scoping enforced server-side); **compiling or executing** those
  drafts into the live dbt / Cube / LangGraph (and software scaffold → CI →
  GitOps) runtimes is **draft-for-review**, not yet a one-click live build.
- Artifact/user **persistence** is an authoritative in-process cache with
  **best-effort OpenSearch write-through** — durable when OpenSearch is reachable,
  in-memory otherwise (so the teaching flows work with no live cluster).
- STACKIT Terraform now defaults to the validated single-node values
  (`kubernetes_version_min` `1.34`, `g2i.8`, single-AZ node pool). Still
  **confirm flavor/plan names and sizing in the STACKIT catalog before `apply`**
  — they change per project/region.
- **BLOCKER — cross-node pod networking is broken on SKE-in-an-SNA; single node
  is the only verified path.** On an SKE cluster attached to a STACKIT Network
  Area (SNA), **a pod scheduled on a node *without* a CoreDNS replica cannot reach
  DNS or any pod on another node** — verified: same-node traffic works, cross-node
  is **100% loss** ("no servers could be reached"). This — not the SNA's external
  resolvers — is the real root cause that took down the Postgres-backed components
  on the first multi-node deploy: **CloudNativePG's init pod landed on the bad
  node, could not resolve, and the stateful bootstrap cascaded.** A **single node
  sidesteps it entirely** (no cross-node traffic), which is why single-node is now
  the default and only-verified topology. Multi-node HA and Mode-B managed are
  therefore **known-blocked** until STACKIT confirms cross-node overlay.
  - *Correction to the earlier note:* this was first framed as an **"SNA DNS"**
    problem — the SNA's `8.8.8.8` resolvers "couldn't resolve the internal SKE API
    hostname". That was a **downstream symptom on the multi-node cluster**, not the
    root cause; the defect is the **cross-node overlay dataplane**, and it
    disappears on a single node. Still run `nslookup kubernetes.default` from a
    throwaway pod before deploying (it just works on one node); if it fails there,
    the **SNA itself** is misconfigured — open a STACKIT support ticket.

## [0.1.0-alpha.1]

Initial public pre-release: the umbrella Helm chart (Layers 1–4 + a
secure-by-default baseline), the OS UI front door, the Apache-2.0 licensing
baseline (LICENSE/NOTICE, third-party manifest, SBOM), and the end-user guide.

[0.2.0-alpha.4]: https://github.com/Data-Masterclass/sovereign-agentic-os/releases/tag/v0.2.0-alpha.4
[0.2.0-alpha.3]: https://github.com/Data-Masterclass/sovereign-agentic-os/releases/tag/v0.2.0-alpha.3
[0.2.0-alpha.2]: https://github.com/Data-Masterclass/sovereign-agentic-os/releases/tag/v0.2.0-alpha.2
[0.2.0-alpha.1]: https://github.com/Data-Masterclass/sovereign-agentic-os/releases/tag/v0.2.0-alpha.1
[0.1.0-alpha.1]: https://github.com/Data-Masterclass/sovereign-agentic-os/releases/tag/v0.1.0-alpha.1
