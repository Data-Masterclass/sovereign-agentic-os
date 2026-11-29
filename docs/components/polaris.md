# Polaris — Iceberg REST catalog

**What it is:** Apache Polaris (Apache 2.0) — the **Iceberg REST catalog** for the lakehouse.
Manages table metadata; data files live on object storage: the bundled MinIO on the laptop, dev and
production today ([`minio.md`](minio.md); SeaweedFS is on trial to replace it), or STACKIT Object Storage on the
managed STACKIT profile (`values.stackit-managed.yaml`). Deployed as the production catalog service.

## Access (API)
```bash
kubectl -n agentic-os port-forward svc/polaris 8181:8181
# health: curl http://localhost:8181/q/health   (management port 8182)
```
**Auth:** OAuth2 client-credentials, root `root` / `polaris-local-dev-secret`:
```bash
curl http://localhost:8181/api/catalog/v1/oauth/tokens \
  -d grant_type=client_credentials -d client_id=root -d client_secret=polaris-local-dev-secret \
  -d scope=PRINCIPAL_ROLE:ALL
```

## How it fits
- **Central Trino** reads/writes/maintains Iceberg tables through the Polaris REST catalog (OAuth2).
  With the bundled MinIO (chart default `vendedCredentials: false`) Trino uses static S3 credentials, because
  that setup has no STS for Polaris' credential vending.
- The managed STACKIT profile sets `vendedCredentials: true` (`values.stackit-managed.yaml`): Polaris vends scoped
  credentials to clients. The SeaweedFS trial tests vending against SeaweedFS's own STS on a separate trial catalog
  ([`seaweedfs.md`](seaweedfs.md)).

## FAQ
**Q: Persistence?** `relational-jdbc` by default, on every profile: the catalog metadata (the
`lakehouse` warehouse, its namespaces and tables) lives in the bundled `polaris` Postgres DB on `pg-rw`
(itself PVC-backed) and survives a Polaris restart. A `bootstrap` initContainer (the Polaris admin tool)
creates the schema + realm root once before the server starts. `in-memory` is an opt-in for throwaway
renders only: every restart, an OOM kill included, loses the catalog (a pilot install lost `lakehouse`
mid-install that way). Production has run `relational-jdbc` all along.
**Q: Upgraded from in-memory and tables are gone (`SCHEMA_NOT_FOUND`)?** The switch to `relational-jdbc` starts
with an empty catalog while the tables stay in the bucket. The hook `polaris-catalog-recover` re-registers them
(Polaris `registerTable`, newest metadata file, only tables written before the catalog's `createTimestamp`, never
touching a registered table) — only on the release that switches from in-memory (Helm `lookup` of the live Polaris)
and only once (a marker in the bucket). Every later recovery goes through `scripts/ops/polaris-recover-catalog.sh`.
Learned the hard way (incident 2026-11-29, independent review): a drop without purge leaves the table's files, so "in
the bucket but not in the catalog" does not by itself mean "lost" — a recovery that runs on every upgrade would
resurrect dropped tables and deleted domains. Details:
[`docs/ops/install.md`](../ops/install.md#upgrading-an-install-that-ran-polaris-in-memory).
**Q: Memory?** The image's launcher (`run-java.sh`) sizes the heap as a percentage of the container limit,
80 % by default. Polaris' non-heap is about 300Mi RSS (production, 2026-11-27: RSS 497Mi with 85Mi heap
used), so 80 % of a 768Mi limit overran it and the container was OOM-killed. The chart sets
`JAVA_MAX_MEM_RATIO` from `polaris.jvm.maxRamPercentage` (default 50, allowed 10–90) on the server and on the
bootstrap admin tool: 768Mi → 384Mi heap (verified: `-XX:MaxRAMPercentage=50.0`, `MaxHeapSize=402653184`).
Limits: 1Gi chart default (production), 768Mi on the laptop and dev overlays.
**Q: A hook failed with "Unable to find warehouse lakehouse"?** See
[`docs/runbooks/failed-install-hooks.md`](../runbooks/failed-install-hooks.md).
**Q: Why two catalog paths?** See the query-tool doc — the bundled MinIO store has
no STS for credential vending, so reads/writes use static-cred FileIO via the SQL catalog.
