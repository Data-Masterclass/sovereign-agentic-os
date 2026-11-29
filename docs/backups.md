<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# Backups — what is protected, by what, and what is not

Three tiers protect the self-hosted STACKIT deploy ("Mode A" in `deploy/stackit`: one SKE cluster, every
backend bundled — this is production today). Everything below assumes Velero (`deploy/velero/install.sh`) is
installed. The managed profile ("Mode B", `values.stackit-managed.yaml`) moves Postgres and object storage to
STACKIT services and is not covered here.

## The three tiers

| Tier | Mechanism | Schedule | Retention | Target |
|---|---|---|---|---|
| 0 | `pg-dump` CronJob (chart, `backup.pgDump`) — logical dump of **every** Postgres DB + globals | 02:30 UTC nightly | 14 days (job-enforced) | `s3://lakehouse/backups/pg/<stamp>/` (bundled MinIO) |
| 1 | Velero + kopia node-agent — file-level backup of **all pod volumes** in `agentic-os` (opt-out) | 03:00 UTC nightly | 30 days (`ttl: 720h`) | STACKIT Object Storage bucket `<prefix>-velero-backups` (off-cluster) |
| 2 | `deploy/pre-upgrade-backup.sh` — fresh pg dump **and** ad-hoc Velero backup, waits for both | before **every** helm upgrade / stateful roll | 10 days (`ttl: 240h`) | same as above |

The tiers chain: the nightly pg dump lands on the `minio-data` PVC, and Velero
carries that PVC off-cluster 30 minutes later — so the newest **off-cluster**
Postgres dump is at most one day old, and at most ~30 minutes stale relative to
that night's Velero backup.

## Per data class

| Data | Where it lives | Protected by | RPO | RTO (est.) |
|---|---|---|---|---|
| Langfuse / LiteLLM / Dagster / Polaris (Iceberg catalog) / `agent_runs` (LangGraph checkpoints) databases, and `os_governance` where it is on | `pg` StatefulSet, PVC `data-pg-0` | pg_dump (consistent); Velero **skips** live PGDATA on purpose | ≤ 24 h (minutes if you run `pre-upgrade-backup.sh` first) | ~30 min (restore dumps into a fresh pg) |
| Object storage: the Iceberg lakehouse, Files uploads, the personal lane, Langfuse blobs, **pg dumps** | MinIO, PVC `minio-data` | Velero fs-backup | ≤ 24 h | hours (kopia restore of ~20 Gi) |
| OpenSearch: `os-*` mirrors (approvals, audit, and every artifact store after the mirror-bootstrap deploy), `files`, `knowledge` | StatefulSet `opensearch-master`, PVC `opensearch-master-opensearch-master-0` | Velero fs-backup; OpenSearch's own snapshots (`opensearch-snapshot` CronJob, PVC `opensearch-snapshots`, `opensearchSnapshots`) | ≤ 24 h | ~1 h |
| Domain git repositories (agents, data products, apps) | PVC `os-repos` | Velero fs-backup; `git bundle` per repository when `backup.gitBundles` is on (off by default, below) | ≤ 24 h | ~1 h |
| ClickHouse (Langfuse analytics) | PVC `clickhouse-data` when `clickhouse.persistence.enabled` (production), otherwise emptyDir | Velero fs-backup — **crash-consistent at best** | ≤ 24 h, best effort | hours |
| VictoriaMetrics / VictoriaLogs (Monitoring) | PVCs `storage-victoria-metrics-0`, `storage-victoria-logs-0` | Velero fs-backup, best effort | ≤ 24 h | ~1 h |
| Valkey (queue/cache) | emptyDir | fs-backup best-effort; contents are cache — treat as disposable | n/a | n/a |

Production's namespace still holds PVCs of components the chart no longer deploys (`gitea-shared-storage`,
`ci-runner-data`, `magistral-reasoning-models`, `mail-data`; listed read-only on 2026-11-29). Velero's
namespace-wide schedule keeps backing them up until they are deleted; nothing in the OS reads them.

## Consistency notes (honest)

- **Postgres**: only the pg_dump path is consistent. Velero deliberately
  excludes the live PGDATA volume (annotation on the `pg` pod template) — a
  file-level copy of a running Postgres is not a valid backup.
- **MinIO / OpenSearch / ClickHouse under Velero**: kopia copies files while
  the service runs — *crash-consistent*, not application-consistent. MinIO's
  immutable object layout tolerates this well; OpenSearch usually recovers
  (and the `os-*` indices are re-mirrored by os-ui on next write); ClickHouse
  is best-effort. For a guaranteed-clean cut, run `pre-upgrade-backup.sh`
  during a quiet window.
- **Restore is only proven by drills** — see
  [runbooks/git-backup-drills.md](runbooks/git-backup-drills.md) (the weekly
  git + Postgres + OpenSearch drill and the monthly Velero drill, both off by
  default: `backup.drill`, `backup.veleroDrill`). Run one after the first
  Velero backup and after any storage change.
- **Git repositories (WP-56, off by default)**: Velero's kopia copy of the
  `os-repos` volume can catch a commit half-written. The consistent path is a
  `git bundle` per repository after every commit, to an object-locked bucket,
  plus an hourly hash-chained ref-heads record; a weekly drill restores git,
  Postgres and OpenSearch, a monthly one restores Velero into a scratch
  namespace. See [runbooks/git-backup-drills.md](runbooks/git-backup-drills.md).

## STILL UNPROTECTED (know the gaps)

- **In-process-only os-ui state**: anything written to an os-ui in-process
  store that has not (yet) mirrored to OpenSearch dies with the os-ui pod.
  After the mirror-bootstrap deploy every store mirrors on write, so the
  exposure is the write-to-mirror race only.
- **Kubernetes objects outside `agentic-os`**: the nightly schedule in git
  (`deploy/velero/values.yaml`) covers `agentic-os` and `agentic-os-conn-secrets`
  (connection credentials, ciphertext only; their key Secret is excluded from
  backups). **The live production schedule does not match it yet:** read on
  2026-11-29 it lists `includedNamespaces: ["agentic-os"]` only, so connection
  credentials are in the pre-upgrade backups (`deploy/pre-upgrade-backup.sh` adds
  `agentic-os-conn-secrets` and `agentic-apps` when they exist) but not in the
  nightly one until the Velero release is upgraded with that file.
  `agentic-os-scans`, `kserve` and cert-manager/ingress config are re-creatable
  from git (`helm upgrade` + `deploy/`), not backed up.
- **Terraform state** (`deploy/terraform/terraform.tfstate`): local to the
  operator machine — copy it somewhere safe or move to the S3 backend stub in
  `versions.tf`.
- **Secrets not in git**: `deploy/values.stackit-deploy.yaml`, `stackit/sa-key.json`,
  the kubeconfig, registry pull secrets — gitignored by design; keep an
  operator-side copy (password manager / encrypted disk).
- **The backup bucket itself** has no second copy (no cross-region
  replication). Losing the STACKIT project loses cluster + backups together.

## Operations

```bash
# state of the nightly jobs
kubectl -n agentic-os get cronjob pg-dump; kubectl -n agentic-os get jobs | grep pg-dump
kubectl -n velero get schedules,backups

# the standing rule (deploy/README.md): before EVERY upgrade
deploy/pre-upgrade-backup.sh
```

## Alerts on a failed backup (WP-05)

Monitoring raises a **critical** alert when the newest finished run of a backup failed, read from
the tool itself: the `pg-dump` and `opensearch-snapshot` CronJobs' newest Job (Kubernetes Job
condition `Failed`), the Velero schedule's newest Backup (`Failed`, `PartiallyFailed`,
`FailedValidation`) and each OpenSearch repository's newest snapshot (`FAILED`, `PARTIAL`). A
source that cannot be read raises a **warning**. Nothing alerts on age alone. The Velero part
needs `observability.backupAlerts.velero.namespace` (production:
`VALUES_OVERLAY=deploy/overlays/backup-alerts-velero.stackit.yaml`).

