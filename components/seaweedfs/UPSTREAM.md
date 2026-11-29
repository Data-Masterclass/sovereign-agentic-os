# SeaweedFS

Upstream, unmodified. Nothing in this folder is ours — see the rule in `components/README.md`.

- **Licence:** Apache-2.0
- **Source:** https://github.com/seaweedfs/seaweedfs
- **Pinned as:** image `chrislusf/seaweedfs:4.52@sha256:57877e32bb90073b37dc109b438ba66e84fd5ed9ced5f5c04f56444ef243ce59`
  (released 2026-11-02).
- **Docs:** https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API ,
  https://github.com/seaweedfs/seaweedfs/wiki/Filer-Server-API

**Why the OS uses it:** the S3 store for dev and CI (MASTER-PLAN WP-46: STACKIT Object Storage in
production, SeaweedFS for dev/CI). Today it backs the kind acceptance harness
(`tests/e2e/kind/manifests/seaweedfs.yaml`, `weed server -s3` with the documented identity file);
the chart still bundles MinIO until WP-46. The pin lives in `tests/e2e/kind/versions.env`.

**MinIO -> SeaweedFS (2026-11-29):** SeaweedFS replaces the bundled MinIO (AGPL-3.0). Design and owner decisions:
`docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md`. The chart now carries it as a side-by-side
trial, off by default (`templates/base/object-storage/seaweedfs.yaml`, `objectStorage.seaweedfs` in `values.yaml`,
same digest as above), with the S3 conformance suite in CI (`tests/object-store/run-conformance.sh`). Only the
open-source image is allowed, never `chrislusf/seaweedfs-enterprise`. The 17 MPL-2.0 Go modules inside its `weed`
binary are under the owner exception of 2026-11-29 (`THIRD-PARTY-LICENSES.md`).
