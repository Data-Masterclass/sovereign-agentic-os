# Sovereign Agentic OS

A governed operating system for building and running AI agents on your own infrastructure.
Agents are built as **LangGraph** graphs, call tools through **one** MCP dispatcher, read data,
files, knowledge and connections through **policy-checked** paths, route every model call through
**LiteLLM**, and emit **one trace per run**. Everything runs in your cluster — no SaaS dependency.

It runs on a laptop first. The same chart runs on a managed Kubernetes cluster.

---

## Quickstart

```bash
git clone https://github.com/Data-Masterclass/sovereign-agentic-os.git
cd sovereign-agentic-os
./scripts/os up
```

Prerequisites: Docker (Colima, Docker Desktop or Docker Engine, ~10 GB of memory for the builds), `kind`, `helm`,
`kubectl`, `curl`, `python3` with PyYAML. Behind a firewall or proxy, or when it fails: [docs/ops/install.md](docs/ops/install.md)
(network destinations, proxy settings, troubleshooting).

`os up` creates a kind cluster, builds the images for your architecture, installs the chart and
prints the URL. A first run takes 15 to 40 minutes, mostly image builds; later runs reuse the Docker build cache.

```
UI:     http://localhost:8080     login: admin / admin  (you set a real email + password on first login)
MCP:    http://localhost:8080/api/mcp
```

Without an API key the gateway has one offline model: the bundled **mock embedding** model, so
indexing and search work. The two chat roles (`sovereign-strong`, `sovereign-worker`) point at STACKIT
models and only answer with a key. To use STACKIT AI Model Serving, export its key before `os up`:

```bash
export STACKIT_API_KEY=...   # LiteLLM calls STACKIT AI Model Serving (os up then switches the mock model off)
./scripts/os up
```

Another provider (OpenAI-compatible, Azure, Ollama, Mistral, …) is added in LiteLLM:
[docs/components/litellm.md](docs/components/litellm.md), "Adding a provider".

Other commands:

```bash
./scripts/os test     # unit tests + regression gate + chart lint (+ health when the cluster is up)
./scripts/os down     # delete the cluster
make up / test / down # the same three
```

---

## The 13 tabs

The sidebar, as the app shows it (`os-ui/core/kernel/tabs.ts`, labels from `os-ui/messages/en/shell.json`):

| Group | Tabs |
|---|---|
| (top) | Home |
| Context | Data · KPIs · Files · Knowledge |
| Build | Workflows · Agents · Dashboards · Software |
| Manage | Connections · Governance · Monitoring · Platform |

Governance, Monitoring and Platform are shown to builders and above. The account menu under your name
holds **My Settings**, **My MCP access** and **About / Licenses**. In the code, KPIs is the `metrics`
module and Platform is the `admin` module.

Every tab is reachable from the UI and from MCP with the same permissions — the MCP server is a
front door to the same governed code, not a back door around it.

Scope ladder for every artifact: **My → Domain → Company**. A promotion to Domain needs a
domain admin's approval, a promotion to Company needs an admin's; a Company artifact is
visible to everyone in the tenant regardless of domain. Approvals land in **Governance**.

---

## What runs

| | Component | Why |
|---|---|---|
| Kernel | os-ui (Next.js — UI + MCP server) | the application |
| | OpenSearch | user directory, search and derived indexes |
| | PostgreSQL (CloudNativePG) | control-plane state, Langfuse, LiteLLM, Dagster, catalog |
| | Valkey | queues and caches |
| | MinIO | object storage: files, lakehouse, Langfuse blobs. Live everywhere today; being replaced by SeaweedFS ([status](docs/components/seaweedfs.md)) |
| | SeaweedFS | side-by-side trial behind a flag, off by default; on and running only on the m2i.4 dev node (since 2026-11-29) |
| | LiteLLM | the only model gateway |
| | OPA | authorization, fail-closed |
| | Langfuse + ClickHouse | run traces |
| | egress-proxy, web-fetch | governed outbound HTTP |
| | git-daemon, git-http (os-ui sidecars) | one git repository per domain; agents, data products and apps are versioned there |
| | VictoriaMetrics, VictoriaLogs, OpenTelemetry Collector, kube-state-metrics | metrics and logs for Monitoring |
| Data | Trino, Polaris, dbt, data-runner, query-tool | SQL, Iceberg catalog, transforms |
| Data/Files/Knowledge | Dagster | scheduled syncs and pipelines (SQL sources, OneDrive/Drive, re-indexing) |
| Files | Docling | PDF/Office text extraction |

Optional pieces are declared per tab: if a service is disabled, its tab is absent from the
navigation instead of broken.

---

## Repository layout

```
charts/sovereign-agentic-os/   the one Helm chart (local defaults; values.stackit-managed.yaml overlays a cloud install)
os-ui/                         the application: UI, API routes, MCP server, agent build + run
images/                        the images we build (base/: os-ui, egress-proxy, web-fetch, mock-model, git-daemon, git-http, builder, backup-tools;
                               extensions/: dagster, dbt, data-runner, query-tool, docling, litellm-oss, langfuse-oss, opensearch)
scripts/os                     local lifecycle: up · test · down
deploy/                        Terraform (targeted) and Velero backups for the managed install
docs/                          operations (docs/ops/), one page per component (docs/components/), plans and specs (docs/superpowers/)
```

---

## Deploying to a real cluster

```bash
helm upgrade --install agentic-os charts/sovereign-agentic-os -n agentic-os --create-namespace \
  -f values.stackit-managed.yaml -f values.private.yaml
```

`values.private.yaml` (git-ignored) holds your keys; `values.private.example.yaml` shows the shape.
Back up before every upgrade: `deploy/pre-upgrade-backup.sh`. The maintainers' own clusters are upgraded
with `scripts/deploy.sh` and released with `scripts/release.sh`: [docs/ops/releasing.md](docs/ops/releasing.md).

---

## Licence

Apache-2.0 — see `LICENSE`, `NOTICE` and `THIRD-PARTY-LICENSES.md`. Which licences bundled components may
have is one file, `licenses/policy.json`, enforced in CI (`scripts/license-gate.mjs`); `CONTRIBUTING.md` explains it.
Contributions: `CONTRIBUTING.md` and `CLA.md`. Security reports: `SECURITY.md`.
