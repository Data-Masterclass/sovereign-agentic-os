<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# The dev environment

## What it is for

Dev is a second, smaller copy of the Sovereign Agentic OS on STACKIT. Every merge to `main` is
deployed there automatically, and the smoke test and the acceptance journeys (WP-02) run against
it. Production gets a release only after the same commit was green on dev
([`ci-cd.md`](ci-cd.md)).

- **Separate.** Dev has its own STACKIT project, its own SKE cluster with one node, its own
  network and router, its own public IP and hostname (`dev.agentic.datamasterclass.com`), its
  own bucket and credentials, and its own Terraform state. Nothing peers with or routes to
  production.
- **Real.** It runs the same chart and the same pinned images as production, with smaller
  sizes. The only stand-in is an optional model stub, and only if you choose it.
- **Synthetic.** It holds only the Northpeak demo: the gold mart is generated in SQL, and the
  demo cast works in their demo domains. There is no production data, no real user list, and
  no production backup restored here.

## The flow

```
merge to main ─▶ ci.yml green ─▶ dev.yml: build os-ui:main-<sha> ─▶ deploy to dev ─▶ smoke + acceptance ─▶ dev-green
                                                                                                              │
                                    prod.yml (manual, owner approves) ─▶ release.sh: CI green? dev-green? ─────┘
                                                                         ─▶ tag the SAME digest ─▶ deploy prod ─▶ smoke
```

| Piece | File |
|---|---|
| Infrastructure (own state, own project) | `deploy/envs/dev/` |
| DNS: one A record at Cloudflare, zone `datamasterclass.com` (an explicit record beats the `*.agentic` wildcard) (not Terraform; see below) | `tofu -chdir=deploy/envs/dev output dns_record` |
| Chart profile | `values.dev.yaml`, optionally `values.dev.model-stub.yaml` |
| Gateway models: none in git — LiteLLM database rows made by hand; `deploy.sh` layers an empty config list last | `deploy/gateway-no-config-models.yaml`, `scripts/check-gateway-parity-live.mjs` |
| Node budget for the capacity gate | `charts/sovereign-agentic-os/capacity.dev.yaml` |
| The env and context guard (dev can never reach prod) | `scripts/lib/env-guard.sh` |
| Deploy, release, smoke, rollback | `scripts/deploy.sh --env dev`, `scripts/release.sh --env dev`, `scripts/smoke-test.sh --env dev`, `scripts/rollback.sh --env dev` |
| Dev operations | `scripts/dev/{kubeconfig,bootstrap-secrets,platform,seed,reset,ci-kubeconfig}.sh` |
| CI | `.github/workflows/dev.yml`, `dev-nightly.yml`, `rollback.yml` |

**The guard.** Every deploy command first runs `scripts/lib/env-guard.sh`, and the env chooses
the kube context: prod uses `dmagenticos` and dev uses `dmagosdev`. The kubeconfig's
current-context is never used. The guard refuses each of these:

- a dev deploy with the production context name;
- a context whose API server is production's;
- a "dev" cluster without the marker `kube-public/sovereign-os-environment`
  (`environment=dev`), which `bootstrap-secrets.sh` writes;
- a prod deploy with the dev context, the dev API server, or a cluster marked dev.

The acceptance harness also refuses the production context (`E2E_KUBE_CONTEXT`). Tests:
`scripts/tests/env-guard.test.sh`.

*Optional hardening for production:* add the marker with `environment: prod` to the production
cluster. The guard then also refuses a production context that carries no marker. Nothing in this
change touches production.

## Sizing and cost

There are two node profiles, and **the owner chooses**. The default is `g2i.8`.

| Profile | Node | EUR / month (node) | Values | Capacity gate |
|---|---|---|---|---|
| **`g2i8` (default)** | `g2i.8`, 8 vCPU / 32 GB | 294.60 | `values.dev.yaml` | CPU requests 49.3 %, memory limits 83.3 %: comfortable |
| `m2i4` (cheaper) | `m2i.4`, 4 vCPU / 32 GB | 194.67 | `values.dev.yaml` + `values.dev.m2i4.yaml` (Trino 500m → 100m, Docling 250m → 50m CPU requests; ClickHouse limit 3Gi → 2816Mi; the read-only Dagster webserver off; the SeaweedFS trial on) | CPU requests 84.9 %, memory limits 84.4 % of 85 % (#423): passes, thin margin |

**Live as of 2026-11-29: the dev cluster runs one `m2i.4` node** (checked read-only with
`kubectl get nodes -L node.kubernetes.io/instance-type`). The SeaweedFS side-by-side trial is switched on in
`values.dev.m2i4.yaml` only and runs on dev since 2026-11-29 (`seaweedfs` 1/1 next to MinIO); see [`docs/components/seaweedfs.md`](../components/seaweedfs.md). MinIO stays dev's
live object store.

To use `m2i4`, apply with `-var node_machine_type=m2i.4` and deploy with `DEV_NODE=m2i4`.
`deploy.sh` refuses when `DEV_NODE` and the node's real flavour differ (`DEV_NODE_MISMATCH`). Set
`DEV_NODE` as a `dev` environment variable for CI. On `m2i4`, Trino and Docling keep their
limits, so they can burst when the node is idle; under load they are slower. Re-measure
allocatable after the first apply. Without the request cuts, `m2i.4`, `m3i.4` and `g2i.4` fail
the gate at 99.5 % CPU requests.

```
node scripts/check-capacity.mjs --profile default --budget charts/sovereign-agentic-os/capacity.dev.yaml --values values.dev.yaml
node scripts/check-capacity.mjs --profile default --budget charts/sovereign-agentic-os/capacity.dev-m2i4.yaml --values values.dev.yaml --values values.dev.m2i4.yaml
```

`deploy.sh` runs it with `--skip-schema-validation` on the full values it is about to apply, and
`scripts/tests/dev-bootstrap.test.sh` adds dev's private overlay; with the two committed files alone the `helm template` step can fail (it did on
2026-11-29), so use the same flags when you check by hand.

The node's allocatable memory (26 GiB) is an estimate until the node exists. After the first
apply, replace it with the value from `kubectl --context dmagosdev describe node`.

**Monthly cost, list price, net EUR.** The sources are the STACKIT price list 1.0.45 of
2026-11-03
(<https://stackit.com/en/asset/download/37788/file/STACKIT_price_list.pdf?version=33>, linked from
<https://stackit.com/en/prices/cloud>) and the flavour sizes on
<https://docs.stackit.cloud/products/compute-engine/server/basics/machine-types/>. A month is
720 hours.

| Item | EUR / month |
|---|---|
| Worker `g2i.8` (0.409165 / h) | 294.60 |
| SKE cluster management (0.0995951 / h per cluster; no free tier listed) | 71.71 |
| Node disk, 100 GB, Premium-Performance 1 (7.32 per disk + 0.0654 per GB) | 13.86 |
| 3 PVCs (MinIO 10 Gi, repos 2 Gi, Postgres 2 Gi): 3 × 7.32 + 14 GB × 0.0654 | 22.88 |
| Public IPv4, ingress | 2.92 |
| Network Load Balancer, smallest SKU (10k connections; the SKU SKE picks is inferred) | 9.39 |
| Object storage, about 10 GB at 0.027 per GB (no base fee listed) | 0.27 |
| DNS: a record in the existing Cloudflare zone | 0 |
| **Infrastructure total, `g2i8`** | **≈ 415.63** |
| Infrastructure total, `m2i4` (node line 194.67) | ≈ 315.70 |
| Model tokens: LiteLLM caps the dev keys at 5 a week shared plus 1 a week per agent system | at most ≈ 22 at full use |

The total is about **€416 a month** on `g2i8` and **€316** on `m2i4`, plus model spend. LiteLLM
caps that spend at **20 per 30 days in total** (`litellm_settings.max_budget`), so at most about
€20 a month.
GitHub-hosted runners are free for this public repository.

**Build pool (App Builder).** The cluster also has a node pool `builds` (`g2i.2`, minimum 0, maximum 1, tainted
`soa.dev/build=true:NoSchedule`, label `soa.dev/pool=builds`). It has no node, and costs nothing, while no build runs;
a build brings one node up for about 1.5 h at about EUR 0.117/h (server plus 50 GB disk), so about EUR 0.23 per build.
How it works, the targeted apply and the checks: [`app-builder-build.md`](../components/app-builder-build.md#dedicated-build-pool-with-scale-to-zero).
Apply it like everything here: `tofu -chdir=deploy/envs/dev plan -target=stackit_ske_cluster.dev ...`, never a plain apply.

To save money, SKE hibernation (nights and weekends) stops the node line. It does not stop the
cluster fee, which STACKIT bills whether the cluster runs or is hibernated. Hibernation is not
configured here; it is the owner's call.

## Create (coordinator, after the owner confirms the cost)

**Prerequisites**

- A new STACKIT project for dev that is **not** in the production network area.
- A service account of that project only (Editor), with its key at `stackit/dev-sa-key.json`
  (gitignored). `service_account_key_path` is **required**, with no fallback to
  `STACKIT_SERVICE_ACCOUNT_KEY_PATH`, which may hold the production key.
- `cp deploy/envs/dev/terraform.tfvars.example deploy/envs/dev/terraform.tfvars`, then set
  `project_id`.

Every command is targeted. **Never run a plain `tofu apply`, in either root.**

```bash
D=deploy/envs/dev
tofu -chdir=$D init

# cluster, kubeconfig, ingress IP, bucket, credentials group, credential (6 resources)
tofu -chdir=$D plan \
  -target=stackit_ske_cluster.dev -target=stackit_ske_kubeconfig.dev -target=stackit_public_ip.ingress \
  -target=stackit_objectstorage_bucket.dev -target=stackit_objectstorage_credentials_group.dev \
  -target=stackit_objectstorage_credential.dev \
  -out=dev.tfplan                                  # review: "Plan: 6 to add, 0 to change, 0 to destroy"
tofu -chdir=$D apply dev.tfplan                    # applies exactly the reviewed, targeted plan
tofu -chdir=$D output dns_record                   # dev.agentic.datamasterclass.com  A  <ip>
```

**DNS is one manual record.** The public zone `datamasterclass.com` is served by **Cloudflare**.
This was checked on 2026-11-20: `dig NS datamasterclass.com` returns `*.ns.cloudflare.com`, and
`agentic.datamasterclass.com` is not delegated to STACKIT. So the STACKIT zone in
`deploy/terraform/dns.tf` is not the one the internet asks, and production's Terraform is not
touched. Dev uses `dev.agentic.datamasterclass.com` (owner decision 2026-11-20): in Cloudflare, zone `datamasterclass.com`, add `dev.agentic`, type **A**, set to the IP
above, as **DNS only** (not proxied, so that cert-manager's HTTP-01 challenge reaches the
cluster).

**Then, on the dev cluster.** Each script refuses any other cluster.

```bash
scripts/dev/kubeconfig.sh                         # -> ~/.kube/dmagosdev.yaml, never ~/.kube/config
export KUBECONFIG=~/.kube/dmagosdev.yaml          # this shell only
scripts/dev/bootstrap-secrets.sh                  # marker + random secrets + private overlay
scripts/dev/platform.sh                           # ingress-nginx (platform-versions.env) on the dev IP, cert-manager v1.16.1
scripts/deploy.sh --env dev --from-registry main-<sha of origin/main>   # first install
scripts/dev/seed.sh                               # the Northpeak demo
scripts/dev/reseed-lakehouse.sh                   # after Polaris lost its catalog contents (see below)
scripts/dev/ci-kubeconfig.sh                      # the CI credential: a namespaced deploy role, no access to the model key
```

Then complete the owner checklist in [`ci-cd.md`](ci-cd.md#owner-checklist-github-settings). It
sets `DEV_ENVIRONMENT_ENABLED=true`, after which every merge deploys to dev.

**What was checked offline (no credentials).**

- `tofu -chdir=deploy/envs/dev validate` passes. The production root is unchanged.
- `tofu plan -refresh=false` with a throwaway, locally generated key file and a placeholder
  project lists exactly the 6 resources above. A key path containing `prod` is refused.
- The same plan with the production project id fails with `DEV_IN_PROD_PROJECT`.

## Dev model key

STACKIT AI Model Serving tokens carry no spend limit
(<https://docs.stackit.cloud/products/data-and-ai/ai-model-serving/how-tos/manage-auth-tokens/>).
The budget is therefore enforced in LiteLLM:

- a **total** of 20 per 30 days across every key, the master key included
  (`litellm_settings.max_budget` / `budget_duration`, LiteLLM's global proxy budget);
- under it, 5 a week for the shared key and 1 a week per agent system.

The token is a separate one, in the dev project, so its spend appears on the dev project's bill.
Add a budget alert there as the backstop.

**Where the key lives.** It is only in namespace `dev-model-key`, Secret `stackit-model-key`.
There, a pinned nginx reverse proxy (`model-key-proxy`) adds it to each request. LiteLLM calls
`http://model-key-proxy.dev-model-key.svc.cluster.local:8080/v1`, and its own `STACKIT_API_KEY`
is the placeholder `held-by-model-key-proxy`. NetworkPolicies allow only LiteLLM to reach the
proxy. The CI account has no rights in that namespace, so neither CI nor anything it deploys can
read the key.

**The owner:**

1. In the STACKIT portal, open the **dev** project, then AI Model Serving, then **Create token**.
   Name it `sovereign-os-dev-litellm` and give it a lifetime of 90 days. Choose "Order
   fee-based" and copy the token: it is shown once.
2. On the operator machine:

   ```bash
   install -m 600 /dev/null ~/.sovereign-os-secrets/dev/stackit-model-key
   pbpaste > ~/.sovereign-os-secrets/dev/stackit-model-key     # or paste with an editor; never echo it
   ```

3. Run `scripts/dev/bootstrap-secrets.sh` with the admin kubeconfig. The key goes into
   `dev-model-key` and nowhere else. It is never in the private overlay, and never in the
   Secret CI reads. Re-running bootstrap after rotating the token is enough; no reset is
   needed.

**Without a key**, deploy with the model stub: `DEV_MODEL=stub scripts/deploy.sh --env dev …`
(`values.dev.model-stub.yaml`). Every answer is then a labelled mock answer.

**The image pull token** for the private GHCR packages is a GitHub token with `read:packages`
only. Put it in `~/.sovereign-os-secrets/dev/ghcr-read-token`, and its login in `ghcr-read-user`.

## Models: created by hand, checked against production

Dev's gateway models are **LiteLLM database rows created by hand** in dev's LiteLLM, with dev's own provider
keys (owner decision 2026-11-23; docs/components/litellm.md "Models live in LiteLLM's database"). Nothing in
`values.dev.yaml` or the private overlay defines a model: `scripts/deploy.sh` layers
`deploy/gateway-no-config-models.yaml` (an empty config list) last. A new model goes to dev first, is tested
there, is then created the same way on production, and `scripts/check-gateway-parity-live.mjs` confirms the
two match (the production release stops when they do not). Dev and production may intentionally use different
models (owner decision 2026-11-29); then the owner releases with `--no-gateway-parity`
([`releasing.md`](releasing.md)).

- **Before the first deploy of this change**, move dev's 10 config models into the database:
  `DEV_KUBECONFIG=~/.kube/dmagosdev.yaml node scripts/gateway/migrate-config-models-to-db.mjs --env dev --apply`
  (plan first without `--apply`). It copies the `os.environ/STACKIT_*` references, never a key; the STACKIT
  rows keep going through `model-key-proxy`. The deploy refuses while a role alias, a key or a config model
  names a model with no database row.
- **Lyceum:** dev's two Lyceum rows already are database rows with dev's own key; nothing to migrate.
- **Private overlay cleanup (optional, no effect).** The Secret `sovereign-os-dev-values` still carries a
  `litellm.proxy_config.model_list` (dropped on every deploy) and `llmProviders.allowHosts:
  [api.lyceum.technology]` (joined with the chart's `llmProviders.platformHosts`, which holds the same host —
  a duplicate). Drop both from the Secret and from `~/.sovereign-os-secrets/dev/values.dev.private.yaml` at the
  next `bootstrap-secrets.sh` run so the overlay holds credentials only.

## Pod Security

The dev namespaces carry Pod Security Admission labels (`scripts/dev/manifests/namespaces.yaml`,
applied by `bootstrap-secrets.sh`):

| Namespace | Pod Security |
|---|---|
| `agentic-os` | `baseline` enforced, `restricted` warned and audited (some upstream subcharts run as root) |
| `agentic-apps` | `restricted`, as in production |
| `dev-model-key` | `restricted` |

OpenSearch's `vm.max_map_count` comes from the DaemonSet `sovereign-os-node-sysctl` in
`kube-system`, so `values.dev.yaml` turns off the subchart's privileged init container. The CI
account cannot change the labels and cannot create pods in `kube-system`. Proof:
`scripts/tests/dev-pod-security.kind.sh`.

## App Builder on dev

`values.dev.yaml` turns the App Builder switch on (`softwareRunner.environments.enabled`) with **builds off** (no gated
builder digest, Tekton off on dev: no registry, no build step, every release answers `no_builder`) and **app databases
off** (`osUI.software.databases.mode: ""`, pending the PostgreSQL image licence decision). The views, the go-live rule
table, the app sign-in and the "no builder" / "databases not set up" notices are testable; nothing runs in the env
namespaces. It adds no workload: the capacity gate reads the same 84.3 % CPU requests on the m2i.4 as without it
(`capacity.dev-m2i4.yaml` lists what to add when builds and databases go on, which needs the larger dev node first).

The env namespaces `apps-dev` and `apps-prod` are operator-owned on dev (`createNamespaces: false`), like
`agentic-os-conn-secrets`. **Before the first dev deploy with the switch on** (main auto-deploys to dev), with the admin
kubeconfig:

1. `kubectl apply -f scripts/dev/manifests/namespaces.yaml` (the two namespaces, Pod Security `restricted`, the
   chart's labels);
2. `kubectl apply -f scripts/dev/manifests/app-builder-roles.yaml` (os-ui's Roles and RoleBindings in both:
   `createOsUiRoles: false` on dev, because an account allowed to create them could grant itself every right in them;
   the file is generated from the chart and CI fails when it drifts - `node scripts/check-dev-app-builder-roles.mjs
   --write` regenerates it, then re-apply);
3. `kubectl apply -f scripts/dev/manifests/ci-rbac.yaml` (the CI account's rights in both: ONLY quotas, limit ranges
   and NetworkPolicies; plus update rights on the App Builder's admission policies by name);
4. `scripts/dev/bootstrap-secrets.sh` once, if `os-app-token-key` does not exist yet (the app identity token signing
   key; os-ui refuses app sign-in without it).

Proof that the dev render is accepted as the CI account: `scripts/tests/dev-pod-security.kind.sh`.

### Software scanner namespace on dev

The software security scanner runs its Jobs in its own namespace `agentic-os-scans` (never in `agentic-os`).
On dev the namespace and os-ui's Role there are operator-owned (`osUI.software.scanner.createNamespace: false`,
`createOsUiRoles: false`). **Before the first dev deploy with this change**, with the admin kubeconfig: apply
`scripts/dev/manifests/namespaces.yaml`, `scripts/dev/manifests/scanner-roles.yaml` and
`scripts/dev/manifests/ci-rbac.yaml` (the CI account gets only NetworkPolicies there, plus the scanner admission
policy by name). Commands and checks: `docs/components/software-scanner.md` "Dev".

## Secrets

`scripts/dev/bootstrap-secrets.sh` generates a random value for every credential in the chart's
`values.yaml`:

- the gateway master, UI and agent keys;
- the Langfuse keys, init user and core secrets;
- every Postgres role;
- ClickHouse, Valkey, MinIO and Polaris;
- the agent-runtime token.

It also generates the Northpeak cast with random passwords. The **model key is not among
them**: it lives only in `dev-model-key` (see "Dev model key"). These values are written to
**two places only**:

- `~/.sovereign-os-secrets/dev/values.dev.private.yaml` (mode 600; the directory is mode 700);
- the dev cluster: Secret `sovereign-os-dev-values`, which CI reads with
  `DEV_PRIVATE_VALUES=cluster`, plus `northpeak-seed-credentials`, `dev-backup-s3` and
  `registry-pull-secret`.

Nothing is printed, and nothing lands in git. `scripts/tests/dev-bootstrap.test.sh` renders the
chart with and without the overlay and fails if any credential is still the chart's literal.

## Reset (wipe and reseed)

```bash
KUBECONFIG=~/.kube/dmagosdev.yaml scripts/dev/reset.sh --yes-wipe-dev
```

The reset does the following:

1. Uninstalls the release and deletes the namespaces `agentic-os` and `agentic-apps`, with every
   PVC in them.
2. Generates new secrets.
3. Deploys `main-<origin/main sha>`.
4. Reseeds.

The cluster, the platform add-ons, the marker and the bucket stay. It takes about 30 minutes.

## Rollback

```bash
scripts/rollback.sh --env dev                 # one Helm revision back
scripts/rollback.sh --env dev --to <rev>      # the revision_before in a deploy record
```

From GitHub, use the `rollback` workflow with `env: dev`. A rollback restores manifests, not
data.

## Teardown (documented, never run by an agent)

The dev module has its own state, so a teardown can only reach dev resources. First delete the
Cloudflare record `dev.agentic.datamasterclass.com`.

```bash
tofu -chdir=deploy/envs/dev destroy \
  -target=stackit_objectstorage_credential.dev -target=stackit_objectstorage_credentials_group.dev \
  -target=stackit_objectstorage_bucket.dev -target=stackit_ske_kubeconfig.dev \
  -target=stackit_ske_cluster.dev -target=stackit_public_ip.ingress
```

Then:

- Set `DEV_ENVIRONMENT_ENABLED=false` (or delete it).
- Delete the `dev` Environment.
- Delete `~/.sovereign-os-secrets/dev/`.

The bucket must be empty before STACKIT deletes it.

## Refilling the lakehouse (`scripts/dev/reseed-lakehouse.sh`)

Polaris' metastore holds the `lakehouse` catalog and every Iceberg table registration. Dev ran Polaris
**in-memory** until the pilot fixes made `relational-jdbc` (Postgres) the chart default, so the **first dev
deploy after that switch starts from an empty metastore**: the Northpeak gold mart, the demo dbt project and
every dataset registered in Iceberg are gone from the catalog (their files stay in the bucket). The
post-upgrade hook `polaris-catalog-init` re-creates only the empty catalog; the marts and dbt hooks are
post-install-only and Helm never re-runs them on an upgrade.

**Run this right after that deploy** (and after any restart of an in-memory Polaris):

```sh
KUBECONFIG=~/.kube/dmagosdev.yaml scripts/dev/reseed-lakehouse.sh      # --no-seed skips seed.sh
```

It refuses any cluster that is not the marked dev cluster, then re-creates `polaris-catalog-init`,
`dbt-build` and `northpeak-marts-init` from the release's own rendered hooks (`helm get hooks`) in Helm's
weight order, waits for each (a failed one stops the run and is kept for `kubectl logs`), and finally runs
`scripts/dev/seed.sh`. Datasets users ingested by hand on dev are not re-created by the seed: re-ingest them,
or `scripts/dev/reset.sh --yes-wipe-dev` for a clean environment. From then on the metastore is durable.
