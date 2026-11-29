#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG
"""offsite-writers.py — refuse a Hetzner deploy whose values would write into ANOTHER environment's storage.

  python3 scripts/lib/offsite-writers.py <values.yaml> [-f] <file> [-f <file> ...]

FEATURE: the off-cluster writer guard of the Hetzner target (docs/ops/install-hetzner.md "Off-cluster writers").
USER STORY: As the owner I bring the AX102 up next to a LIVE STACKIT production, from STACKIT production's own
  values. Nothing on the new node may write into STACKIT's buckets or databases while both run: two OpenSearch
  clusters in one snapshot repository corrupt it, two writers break the git-bundle hash chain, two Postgres
  instances archiving WAL to one path destroy the backups.
ARCHITECTURE: scripts/deploy.sh calls this for --env hetzner-prod and hetzner-dev on EVERY deploy (the first install
  included), before the capacity gate, with the files in the order Helm merges them (chart values, the derived
  release values, the Hetzner overlay, VALUES_OVERLAY; maps merge, lists and scalars replace). It reads only.

A writer is FOUND when it is enabled AND its target is outside the cluster AND not Hetzner Object Storage
(`<location>.your-objectstorage.com`). A shared managed datastore (Postgres, OpenSearch, object storage in
"external" mode) is always found: Hetzner has none of STACKIT's managed services, so that host is STACKIT's.
Exit 0 + `OFFSITE_WRITERS_OK` when none is found; exit 1 + `OFFSITE_WRITER_REFUSED` and one line per finding
(the value path, the target host — never a credential) otherwise. Exit 2 on a usage or YAML error.
"""
import re
import sys

import yaml

HETZNER_S3 = re.compile(r"(^|//|\.)[a-z0-9-]+\.your-objectstorage\.com(:\d+)?(/|$)", re.I)


def merge(a, b):
    if isinstance(a, dict) and isinstance(b, dict):
        out = dict(a)
        for k, v in b.items():
            out[k] = merge(a.get(k), v)
        return out
    return a if b is None else b


def get(d, path, default=None):
    for p in path.split("."):
        if not isinstance(d, dict) or p not in d:
            return default
        d = d[p]
    return d


def host_of(v):
    s = str(v or "").strip()
    s = re.sub(r"^[a-z][a-z0-9+.-]*://", "", s, flags=re.I)
    return s.split("/")[0]


def in_cluster(v):
    """An empty target, or a Kubernetes service name (no dot, or *.svc / *.svc.cluster.local)."""
    h = host_of(v).split(":")[0]
    return h == "" or "." not in h or h.endswith(".svc") or ".svc." in h


def hetzner(v):
    return bool(HETZNER_S3.search(str(v or "").strip()))


def main(argv):
    files = [a for a in argv if a != "-f"]
    if not files:
        print("usage: offsite-writers.py <values.yaml> [-f <file> ...]", file=sys.stderr)
        return 2
    vals = {}
    try:
        for f in files:
            vals = merge(vals, yaml.safe_load(open(f)) or {})
    except (OSError, yaml.YAMLError) as e:
        print(f"OFFSITE_WRITERS_UNREADABLE — {e}", file=sys.stderr)
        return 2

    found = []

    def writer(name, enabled, *paths):
        if not enabled:
            return
        for p in paths:
            v = get(vals, p)
            if v and not in_cluster(v) and not hetzner(v):
                found.append(f"{name}: {p} = {host_of(v)}")

    t = lambda p: get(vals, p) is True  # noqa: E731 — enabled only when literally true
    writer("OpenSearch S3 snapshots (repository + snapshot policy)",
           t("opensearchSnapshots.enabled") and t("opensearchSnapshots.s3.enabled"), "opensearchSnapshots.s3.endpointHost")
    writer("git-bundle backups (hash-chained)", t("backup.gitBundles.enabled"),
           "backup.gitBundles.endpoint", "backup.gitBundles.endpointHost")
    writer("CloudNativePG WAL archive + base backups (Barman)", t("postgres.cnpg.backup.enabled"),
           "postgres.cnpg.backup.endpointURL")
    writer("Langfuse event store (S3)", True, "langfuse.s3.endpoint")
    writer("Polaris / Iceberg warehouse (S3)", True, "polaris.s3.endpoint")
    ext = get(vals, "objectStorage.external.endpoint")
    if get(vals, "objectStorage.mode") == "external" and ext and not hetzner(ext):
        found.append(f"object storage in external mode (the lakehouse itself): objectStorage.external.endpoint = {host_of(ext)}")
    # A shared managed datastore: Hetzner has none of STACKIT's managed services.
    for name, flag, host in (("managed Postgres (shared with STACKIT)", "postgres.enabled", "postgres.external.host"),
                             ("managed OpenSearch (shared with STACKIT)", "opensearch.enabled", "opensearch.external.host")):
        h = get(vals, host)
        if get(vals, flag) is False and h:
            found.append(f"{name}: {host} = {host_of(h)}")
    # OpenSearch's own S3 client. A RESTORED OpenSearch keeps its snapshot repository and its snapshot-management
    # policy in the cluster state and goes on writing wherever this client points, whatever the chart's flags say.
    cfg = get(vals, "opensearch.config")
    yml = cfg.get("opensearch.yml") if isinstance(cfg, dict) else None
    if isinstance(yml, str):
        m = re.search(r"^\s*s3\.client\.[A-Za-z0-9_-]+\.endpoint\s*:\s*(\S+)", yml, re.M)
        if m and not in_cluster(m.group(1)) and not hetzner(m.group(1)):
            found.append(f"OpenSearch S3 client (a restored cluster keeps its repository + SM policy): "
                         f"opensearch.config.opensearch.yml s3.client.*.endpoint = {host_of(m.group(1))}")

    if not found:
        print("OFFSITE_WRITERS_OK — no writer outside the cluster except Hetzner Object Storage")
        return 0
    print("OFFSITE_WRITER_REFUSED — these values would write outside this cluster, into storage that is not Hetzner "
          "Object Storage (on hetzner-prod next to a live STACKIT production: STACKIT's buckets and databases):",
          file=sys.stderr)
    for f in found:
        print(f"   - {f}", file=sys.stderr)
    print("   Turn each one off or point it at a Hetzner bucket (<location>.your-objectstorage.com) in the Hetzner overlay "
          "or VALUES_OVERLAY: docs/ops/install-hetzner.md \"Off-cluster writers\". Nothing was changed.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
