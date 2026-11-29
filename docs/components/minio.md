# MinIO — object storage (live today, being replaced by SeaweedFS)

**What it is:** S3-compatible object storage. It is the bundled object store the chart deploys by
default (`objectStorage.enabled: true`, `mode: bundled`) and the live store on the laptop, dev and
production today (checked read-only on 2026-11-29: the `minio` Deployment runs on dev and
production). The buckets are `langfuse` (Langfuse event blobs), `lakehouse` (the Iceberg warehouse
behind Polaris and Trino), `sandbox` (the personal lane's private prefixes) and `files` (the original
bytes of Files uploads) — `objectStorage.buckets` in the chart's `values.yaml`.

**Being replaced.** MinIO is AGPL-3.0, which `licenses/policy.json` does not allow. The replacement
is SeaweedFS (Apache-2.0): design and owner decisions in
[`docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md`](../superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md),
status in [`seaweedfs.md`](seaweedfs.md). Until the cutover, MinIO stays the live store everywhere and the
`minio` Service keeps selecting it. The managed STACKIT profile (`values.stackit-managed.yaml`) runs no
bundled store at all and uses STACKIT Object Storage (`objectStorage.enabled: false`, `external.endpoint`).

**Image:** the same digest everywhere (`sha256:1887982b…bb23a7`, Chainguard's community build of MinIO).
Dev and production pull it from the private mirror `ghcr.io/data-masterclass/sovereign-os/minio` with the
registry pull secret; the laptop profile (`values.local.yaml`) pulls it anonymously from
`cgr.dev/chainguard/minio`.

## Access
```bash
kubectl -n agentic-os port-forward svc/minio 9001:9001     # web console
# http://localhost:9001
```
**Login on a laptop:** `agentic-os-local` / `agentic-os-local-secret` (also the S3 access key and
secret; `objectStorage.local`, used only when `global.profile` is `local`). Other installs read the
key pair from the `object-storage-credentials` Secret.

## How to use it
- Browse buckets and objects in the console. The S3 API is on port 9000 (`http://minio:9000`).
- Used by: Polaris and Trino (lakehouse data), the personal lane (private prefixes), Langfuse (blobs),
  the Files tab (original uploads).

## FAQ
**Q: Turning it off?** Only together with an external S3 endpoint (`objectStorage.mode: external`, as
the STACKIT profile does). Langfuse, the lakehouse and Files depend on an object store.
**Q: Licence?** MinIO is AGPL-3.0, not allowed by `licenses/policy.json`. The licence records
(`licenses/components.tsv`, `THIRD-PARTY-LICENSES.md`) still describe it as a local dev-only stand-in;
the 2026-11-24 image licence audit (`docs/compliance/image-licence-audit-2026-11-24.md`, finding 2) and the
SeaweedFS spec (§1) record that this contradicts what the chart deploys. The SeaweedFS migration is the fix.
