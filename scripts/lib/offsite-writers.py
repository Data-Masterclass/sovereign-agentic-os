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
import ipaddress
import re
import sys
from urllib.parse import urlsplit

import yaml

HETZNER_APEX = "your-objectstorage.com"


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
    """The PARSED, lower-cased hostname of a URL or a bare host[:port][/path] (IPv6 literals without brackets).
    Only the host is ever judged: a Hetzner name in a path or query proves nothing. '' when none can be parsed."""
    s = str(v or "").strip()
    if not s:
        return ""
    if not re.match(r"^[a-z][a-z0-9+.-]*://", s, re.I):
        s = "//" + s.lstrip("/")
    try:
        return (urlsplit(s).hostname or "").lower().rstrip(".")
    except ValueError:
        return ""


def is_ip(h):
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        return False


def in_cluster(v):
    """A Kubernetes service: a bare service name (no dot), or <name>.svc / *.svc.cluster.local. An IP literal is NOT
    in-cluster (it can be anywhere), and neither is a name that merely contains '.svc.' (x.svc.onstackit.cloud)."""
    h = host_of(v)
    if not h or is_ip(h):
        return False
    return "." not in h or h.endswith(".svc") or h.endswith(".svc.cluster.local")


def hetzner(v):
    """Hetzner Object Storage: the parsed host is <location>.your-objectstorage.com (or a bucket sub-domain of it)."""
    h = host_of(v)
    return h.endswith("." + HETZNER_APEX) and h[: -len(HETZNER_APEX) - 1] != ""


def truthy(v):
    """Enabled the way a Helm template `if` reads it: true, a non-zero number, or a string that does not say no."""
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return v != 0
    if isinstance(v, str):
        return v.strip().lower() not in ("", "false", "no", "0", "off", "null", "~")
    return False


def falsy(v):
    """Explicitly OFF (a managed backend is used only when the bundled one is switched off)."""
    if isinstance(v, bool):
        return not v
    if isinstance(v, (int, float)):
        return v == 0
    if isinstance(v, str):
        return v.strip().lower() in ("false", "no", "0", "off")
    return False


def flatten(o, prefix=""):
    """{'s3': {'client': {'default': {'endpoint': x}}}} and {'s3.client.default.endpoint': x} both -> dotted keys."""
    out = {}
    if isinstance(o, dict):
        for k, v in o.items():
            out.update(flatten(v, f"{prefix}{k}."))
    else:
        out[prefix[:-1]] = o
    return out


def s3_client_endpoints(yml):
    """Every s3.client.<name>.endpoint in an opensearch.yml string, flat or nested, plus any a YAML parser misses."""
    found = []
    try:
        doc = yaml.safe_load(yml)
    except yaml.YAMLError:
        doc = None
    if isinstance(doc, dict):
        for k, v in flatten(doc).items():
            if re.fullmatch(r"s3\.client\.[^.]+\.endpoint", k):
                found.append(str(v))
    # Belt and braces: a flat line the parse did not yield (e.g. an unparsable file).
    for m in re.finditer(r"^\s*s3\.client\.[^.\s:]+\.endpoint\s*:\s*(\S+)", yml, re.M):
        if m.group(1) not in found:
            found.append(m.group(1).strip("'\""))
    return found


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
                found.append(f"{name}: {p} = {host_of(v) or str(v)[:80]}")

    t = lambda p: truthy(get(vals, p))  # noqa: E731 — "true", "yes", "1", "on" count, as in a Helm template
    writer("OpenSearch S3 snapshots (repository + snapshot policy)",
           t("opensearchSnapshots.enabled") and t("opensearchSnapshots.s3.enabled"), "opensearchSnapshots.s3.endpointHost")
    writer("git-bundle backups (hash-chained)", t("backup.gitBundles.enabled"),
           "backup.gitBundles.endpoint", "backup.gitBundles.endpointHost")
    writer("CloudNativePG WAL archive + base backups (Barman)", t("postgres.cnpg.backup.enabled"),
           "postgres.cnpg.backup.endpointURL")
    writer("Langfuse event store (S3)", True, "langfuse.s3.endpoint")
    writer("Polaris / Iceberg warehouse (S3)", True, "polaris.s3.endpoint")
    ext = get(vals, "objectStorage.external.endpoint")
    if str(get(vals, "objectStorage.mode") or "").strip().lower() == "external" and ext and not hetzner(ext):
        found.append(f"object storage in external mode (the lakehouse itself): objectStorage.external.endpoint = {host_of(ext)}")
    # A shared managed datastore: Hetzner has none of STACKIT's managed services.
    for name, flag, host in (("managed Postgres (shared with STACKIT)", "postgres.enabled", "postgres.external.host"),
                             ("managed OpenSearch (shared with STACKIT)", "opensearch.enabled", "opensearch.external.host")):
        h = get(vals, host)
        if falsy(get(vals, flag)) and h:
            found.append(f"{name}: {host} = {host_of(h)}")
    # OpenSearch's own S3 client. A RESTORED OpenSearch keeps its snapshot repository and its snapshot-management
    # policy in the cluster state and goes on writing wherever this client points, whatever the chart's flags say.
    cfg = get(vals, "opensearch.config")
    yml = cfg.get("opensearch.yml") if isinstance(cfg, dict) else None
    if isinstance(yml, str):
        for ep in s3_client_endpoints(yml):
            if not in_cluster(ep) and not hetzner(ep):
                found.append(f"OpenSearch S3 client (a restored cluster keeps its repository + SM policy): "
                             f"opensearch.config.opensearch.yml s3.client.*.endpoint = {host_of(ep) or ep[:80]}")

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
