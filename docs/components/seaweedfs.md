<!--
SPDX-License-Identifier: Apache-2.0
Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
-->
# SeaweedFS (bundled S3 store, replacing MinIO)

Design, owner decisions and the migration plan: [`docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md`](../superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md).
Upstream record: [`components/seaweedfs/UPSTREAM.md`](../../components/seaweedfs/UPSTREAM.md). Licence: Apache-2.0
(17 MPL-2.0 Go modules inside the binary under the owner exception of 2026-11-29, `THIRD-PARTY-LICENSES.md`).

## Where it stands

Phase 2 (as of 2026-11-29): a **side-by-side trial behind a flag**. Nothing is switched over: MinIO is still the live
object store on the laptop, dev and production ([`minio.md`](minio.md)), and the `minio` Service keeps selecting it until
the cutover (spec §6, P3); after the cutover `minio` stays as a permanent alias of the SeaweedFS pod (owner decision 3).

| Where | `objectStorage.seaweedfs.enabled` / `.trial.enabled` | Source |
|---|---|---|
| Chart default, laptop, STACKIT profile, production | off / off | `charts/sovereign-agentic-os/values.yaml` |
| Dev, g2i.8 profile (`values.dev.yaml` alone) | off / off (with it on, memory limits would reach 85.8 %) | `values.dev.yaml` |
| Dev, m2i.4 node (`values.dev.yaml` + `values.dev.m2i4.yaml`) | **on / on** (owner, 2026-11-29; #420, #423) | `values.dev.m2i4.yaml` |

The room on the m2i.4 node comes from ClickHouse: its dev limit there went from 3Gi to 2816Mi (measured use about
1.4Gi). When the values were merged (2026-11-29) they were not yet rolled out: the dev cluster had no SeaweedFS pod
and ClickHouse still at 3Gi (checked read-only). The trial itself is run by hand after that deploy, with
`scripts/ops/seaweedfs-trial.sh` (below). Spec §12 has the measurements and the capacity figures. Rollback: both
flags back to `false` (this removes the trial and its PVC; MinIO is never touched).

| Object | Name | Notes |
|---|---|---|
| Deployment | `seaweedfs` | `weed server -filer -s3`, one pod, `Recreate`; internal ports on 127.0.0.1 |
| Service | `object-store` :9000 | S3 only; selector `component=seaweedfs` (never MinIO's `object-storage`) |
| PVC | `seaweedfs-data` | volumes + filer leveldb2 (`/data/filerldb2`) + `meta-backup/` |
| Secret | `seaweedfs-s3-config` | `s3.json` (identity = `object-storage-credentials`' key pair, STS, roles), `sts-signing-key` |
| NetworkPolicy | `seaweedfs-allow-callers` | Polaris + the trial Job (+ the control plane), port 9000 only |

## Operating it

No console. Operators use SeaweedFS's own shell inside the pod (it reaches the loopback ports):

```bash
kubectl -n agentic-os exec deploy/seaweedfs -- sh -c 'echo volume.list | weed shell -master=127.0.0.1:9333'
kubectl -n agentic-os exec deploy/seaweedfs -- sh -c 'printf "lock\nvolume.vacuum -garbageThreshold 0.01\nunlock\n" | weed shell -master=127.0.0.1:9333'
kubectl -n agentic-os port-forward svc/object-store 9000:9000   # S3 from a laptop (aws-cli, rclone)
```

The dev trial (the three proofs of spec §7, volume growth and a vacuum run) is one command:
`scripts/ops/seaweedfs-trial.sh` (dev context only; it refuses production).

## Things that cost time (learned 2026-11-29)

- **Memory is page cache plus bursts, not the idle number.** Idle is ~58 MiB, but a 300 MiB multipart upload with
  16 MiB parts was OOM-killed at 160Mi (even with 2 parallel parts) and at 192Mi, and passed at 256Mi. Size the limit
  for the largest parallel multipart write (Trino CTAS, pyarrow), not for idle. A `tmpfs` `/data` in a local test is
  charged to the container's memory and makes it look far worse; use a real volume.
- **Polaris needs a content privilege for delegated credentials.** On a catalog it created, the root principal holds
  `catalog_admin` but `CREATE_TABLE_DIRECT_WITH_WRITE_DELEGATION` is refused until the catalog role has
  `CATALOG_MANAGE_CONTENT` (the trial grants it on its own catalog only).
- **The image's entrypoint is bypassed on purpose**: it adds its own `-dir`/`-volume.max` flags to `server`, and it
  only drops privileges when started as root. The chart runs `/usr/bin/weed` directly as uid 1000 and sets
  `GODEBUG=fips140=on`, which is what the entrypoint would have set.
- **Turn off what `weed server` starts by default**: the Iceberg REST port (8181) and Lance port (9101) (`=0`),
  telemetry to seaweedfs.com (`-master.telemetry=false`), bucket auto-creation (`-s3.autoCreateBucket=false`).
- **`volume.list` sizes lag a vacuum**; `du -sk /data` shows the reclaimed space at once.
