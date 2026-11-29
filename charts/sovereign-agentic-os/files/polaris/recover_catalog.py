#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Polaris catalog recovery after the in-memory -> relational-jdbc switch (incident 2026-11-29).
# USER STORY: As an operator whose install ran Polaris `in-memory` before the chart made `relational-jdbc` the
#             default, I want every Iceberg table that is still in the lakehouse bucket but no longer in the (new,
#             empty) JDBC catalog registered again at its newest metadata file, so promote/materialize stop failing
#             with SCHEMA_NOT_FOUND — without any table that IS registered ever being dropped, overwritten or re-pointed.
# ARCHITECTURE:
#   - Runs as the chart hook Job `polaris-catalog-recover` (data-runner image: boto3) and, unchanged, through
#     scripts/ops/polaris-recover-catalog.sh (`kubectl exec` into the data-runner pod).
#   - Storage side: boto3 (the documented S3 client) lists `<base>/<namespace>/<table-dir>/metadata/*.metadata.json`
#     under polaris.catalog.baseLocation. Catalog side: the documented Polaris REST APIs only — OAuth2
#     client-credentials token, Iceberg REST listNamespaces / listTables (following next-page-token), createNamespace,
#     registerTable (POST /v1/{prefix}/namespaces/{ns}/register), and the management API GET catalog for its
#     createTimestamp. No Iceberg metadata is written or edited: Polaris registers the existing file as it is.
#   - plan() is pure (tested in scripts/tests/polaris_recover_catalog_test.py). Rules, in order, per table dir:
#       * table name = dir name minus a trailing `-<32 hex>` (Trino's location suffix; pyiceberg/dlt dirs have none);
#       * name already in the catalog -> `present`: never touched, whatever its location;
#       * no *.metadata.json -> skip `no-metadata`;
#       * two or more dirs map to the same unregistered name -> skip all of them `ambiguous` (never guessed);
#       * newest metadata (by object mtime) written at/after the cutoff -> skip `after-cutoff`. The cutoff defaults to
#         the catalog's createTimestamp: the switch lost only tables written BEFORE the JDBC catalog existed, while a
#         table written after it and now absent was DROPPED from this catalog (a drop without purge leaves its files),
#         and must not come back. RECOVER_WRITTEN_BEFORE (RFC 3339) overrides it, for an operator who knows better;
#       * newest-by-mtime is not the highest metadata version (or two files tie) -> skip `inconsistent-metadata`;
#       * otherwise `register` at that newest file (creating the namespace first when it is missing).
#   - RECOVER_DRY_RUN=true makes only GET/LIST calls (plus the token request) and prints what it would do.
#   - Output: one line per dir, then `SUMMARY registered=… present=… skipped=… failed=…`. Never prints a credential.
#     Exit 1 if any register/namespace call failed or Polaris/S3 could not be read (fail closed, no silent success).
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

UUID_SUFFIX = re.compile(r"^(?P<name>.+)-[0-9a-f]{32}$")
METADATA_VERSION = re.compile(r"^(?:v)?(?P<v>\d+)(?:-[^/]*)?\.metadata\.json$")


def table_name(dir_name):
    """`raw_orders-0123…(32 hex)` -> `raw_orders`; a dir without the suffix is the table name itself."""
    m = UUID_SUFFIX.match(dir_name)
    return m.group("name") if m else dir_name


def newest_metadata(files):
    """files: [(file name, mtime ms)] of *.metadata.json. Returns (file, None) or (None, reason)."""
    if not files:
        return None, "no-metadata"
    ordered = sorted(files, key=lambda f: f[1])
    newest = ordered[-1]
    if len(ordered) > 1 and ordered[-2][1] == newest[1]:
        return None, "inconsistent-metadata: two metadata files share the newest mtime"
    versions = {f: int(m.group("v")) for f, _ in files if (m := METADATA_VERSION.match(f))}
    if newest[0] in versions and versions[newest[0]] < max(versions.values()):
        return None, f"inconsistent-metadata: newest by mtime ({newest[0]}) is not the highest version"
    return newest, None


def plan(dirs, registered, cutoff_ms):
    """dirs: {(namespace, dir name): [(metadata file name, mtime ms)]}; registered: set of (namespace, table);
    cutoff_ms: only metadata written strictly before it is registered. Returns a list of decisions, sorted."""
    by_name = {}
    for (ns, d) in dirs:
        by_name.setdefault((ns, table_name(d)), []).append(d)
    out = []
    for (ns, d), files in sorted(dirs.items()):
        name = table_name(d)
        base = {"namespace": ns, "dir": d, "table": name}
        if (ns, name) in registered:
            out.append({**base, "action": "present", "reason": "table is in the catalog; not touched"})
            continue
        newest, why = newest_metadata(files)
        if why == "no-metadata":
            out.append({**base, "action": "skip", "reason": "no-metadata: no *.metadata.json under metadata/"})
            continue
        siblings = by_name[(ns, name)]
        if len(siblings) > 1:
            out.append({**base, "action": "skip",
                        "reason": f"ambiguous: {len(siblings)} dirs map to {ns}.{name} ({', '.join(sorted(siblings))})"})
            continue
        if why:
            out.append({**base, "action": "skip", "reason": why})
            continue
        if newest[1] >= cutoff_ms:
            out.append({**base, "action": "skip",
                        "reason": f"after-cutoff: newest metadata {iso(newest[1])} is not before the cutoff "
                                  f"{iso(cutoff_ms)} (dropped from this catalog, not lost by the switch)"})
            continue
        out.append({**base, "action": "register", "metadata": newest[0], "reason": f"newest metadata {iso(newest[1])}"})
    return out


def iso(ms):
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_cutoff(text):
    t = datetime.datetime.fromisoformat(text.strip().replace("Z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("RECOVER_WRITTEN_BEFORE needs a timezone (e.g. 2026-11-28T00:00:00Z)")
    return int(t.timestamp() * 1000)


def split_base(base):
    """s3://bucket/some/prefix -> (bucket, 'some/prefix/')."""
    u = urllib.parse.urlparse(base)
    if u.scheme != "s3" or not u.netloc:
        raise ValueError(f"base location {base!r} is not s3://bucket/prefix")
    prefix = u.path.strip("/")
    return u.netloc, (prefix + "/") if prefix else ""


# ---- storage (boto3) --------------------------------------------------------------------------------------------

def scan(s3, bucket, prefix):
    """{(namespace, dir): [(metadata file, mtime ms)]} for every <prefix><ns>/<dir>/ (one namespace level)."""
    pages = s3.get_paginator("list_objects_v2")

    def subdirs(p):
        for page in pages.paginate(Bucket=bucket, Prefix=p, Delimiter="/"):
            for cp in page.get("CommonPrefixes", []):
                yield cp["Prefix"][len(p):].rstrip("/")

    dirs = {}
    for ns in subdirs(prefix):
        for d in subdirs(f"{prefix}{ns}/"):
            files = []
            mp = f"{prefix}{ns}/{d}/metadata/"
            for page in pages.paginate(Bucket=bucket, Prefix=mp):
                for o in page.get("Contents", []):
                    rest = o["Key"][len(mp):]
                    if "/" not in rest and rest.endswith(".metadata.json"):
                        files.append((rest, int(o["LastModified"].timestamp() * 1000)))
            dirs[(ns, d)] = files
    return dirs


# ---- Polaris (documented REST APIs) ------------------------------------------------------------------------------

class Polaris:
    def __init__(self, api, catalog, realm, client_id, client_secret, scope="PRINCIPAL_ROLE:ALL"):
        self.api, self.catalog, self.realm = api.rstrip("/"), catalog, realm
        self.token = None
        code, body = self.call("POST", "/api/catalog/v1/oauth/tokens", form={
            "grant_type": "client_credentials", "client_id": client_id, "client_secret": client_secret, "scope": scope})
        if code != 200 or "access_token" not in body:
            raise RuntimeError(f"Polaris token: HTTP {code} {body.get('_error', '')}")
        self.token = body["access_token"]

    def call(self, method, path, body=None, form=None, query=None):
        h = {"Accept": "application/json"}
        if self.realm:
            h["Polaris-Realm"] = self.realm
        if self.token:
            h["Authorization"] = f"Bearer {self.token}"
        data = None
        if form is not None:
            data = urllib.parse.urlencode(form).encode()
            h["Content-Type"] = "application/x-www-form-urlencoded"
        elif body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        url = self.api + path + (("?" + urllib.parse.urlencode(query)) if query else "")
        req = urllib.request.Request(url, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            return e.code, {"_error": e.read().decode(errors="replace")[:400]}

    def _all(self, path, key):
        items = []
        token = None
        while True:
            code, body = self.call("GET", path, query={"pageToken": token} if token else None)
            if code != 200:
                return code, items, body.get("_error", "")
            items.extend(body.get(key) or [])
            token = body.get("next-page-token")
            if not token:
                return 200, items, ""

    def catalog_created_ms(self):
        code, body = self.call("GET", f"/api/management/v1/catalogs/{urllib.parse.quote(self.catalog)}")
        if code != 200 or not isinstance(body.get("createTimestamp"), int):
            raise RuntimeError(f"read catalog {self.catalog} createTimestamp: HTTP {code} {body.get('_error', '')}")
        return body["createTimestamp"]

    def namespaces(self):
        code, items, err = self._all(f"/api/catalog/v1/{self.catalog}/namespaces", "namespaces")
        if code != 200:
            raise RuntimeError(f"list namespaces: HTTP {code} {err}")
        return {".".join(n) for n in items}

    def tables(self, ns):
        code, items, err = self._all(f"/api/catalog/v1/{self.catalog}/namespaces/{urllib.parse.quote(ns)}/tables",
                                     "identifiers")
        if code != 200:
            raise RuntimeError(f"list tables of {ns}: HTTP {code} {err}")
        return {(ns, i["name"]) for i in items}

    def create_namespace(self, ns):
        code, body = self.call("POST", f"/api/catalog/v1/{self.catalog}/namespaces", body={"namespace": [ns]})
        return code in (200, 409), code, body.get("_error", "")

    def register(self, ns, name, location):
        code, body = self.call("POST", f"/api/catalog/v1/{self.catalog}/namespaces/{urllib.parse.quote(ns)}/register",
                               body={"name": name, "metadata-location": location})
        return code, body.get("_error", "")


def credentials(env):
    """(realm, client id, secret): BOOTSTRAP_CREDS = `realm,clientId,secret` (the chart's Polaris Secret)."""
    parts = env.get("BOOTSTRAP_CREDS", "").strip().split(",")
    if len(parts) != 3 or not all(parts):
        raise RuntimeError("BOOTSTRAP_CREDS must be `realm,clientId,clientSecret`")
    return parts[0], parts[1], parts[2]


def execute(decisions, polaris, base, catalog_namespaces, dry_run, say=print):
    """Apply the `register` decisions. Never calls anything but createNamespace and registerTable."""
    counts = {"registered": 0, "present": 0, "skipped": 0, "failed": 0}
    verb = "would register" if dry_run else "registered"
    for d in decisions:
        where = f"{d['namespace']}/{d['dir']}"
        if d["action"] == "present":
            counts["present"] += 1
            say(f"PRESENT  {d['namespace']}.{d['table']}  ({where}) {d['reason']}")
            continue
        if d["action"] == "skip":
            counts["skipped"] += 1
            say(f"SKIP     {d['namespace']}.{d['table']}  ({where}) {d['reason']}")
            continue
        loc = f"{base.rstrip('/')}/{d['namespace']}/{d['dir']}/metadata/{d['metadata']}"
        if d["namespace"] not in catalog_namespaces:
            if dry_run:
                say(f"NAMESPACE would create {d['namespace']}")
            else:
                ok, code, err = polaris.create_namespace(d["namespace"])
                if not ok:
                    counts["failed"] += 1
                    say(f"FAILED   {d['namespace']}.{d['table']}  create namespace: HTTP {code} {err}")
                    continue
                say(f"NAMESPACE created {d['namespace']} (HTTP {code})")
            catalog_namespaces.add(d["namespace"])
        if dry_run:
            counts["registered"] += 1
            say(f"REGISTER {d['namespace']}.{d['table']}  {verb} at {loc}")
            continue
        code, err = polaris.register(d["namespace"], d["table"], loc)
        if code == 200:
            counts["registered"] += 1
            say(f"REGISTER {d['namespace']}.{d['table']}  {verb} at {loc}")
        elif code == 409:
            # Registered meanwhile by someone else: that registration stands; nothing is re-pointed.
            counts["present"] += 1
            say(f"PRESENT  {d['namespace']}.{d['table']}  ({where}) appeared in the catalog meanwhile (HTTP 409); not touched")
        else:
            counts["failed"] += 1
            say(f"FAILED   {d['namespace']}.{d['table']}  register: HTTP {code} {err}")
    return counts


def main(env=os.environ):
    import boto3
    from botocore.config import Config

    dry_run = env.get("RECOVER_DRY_RUN", "false").lower() in ("1", "true", "yes")
    base = env["BASE_LOCATION"]
    catalog = env["CATALOG"]
    bucket, prefix = split_base(base)
    realm, cid, secret = credentials(env)
    print(f"polaris-catalog-recover: catalog={catalog} base={base} mode={'DRY RUN' if dry_run else 'apply'}", flush=True)

    polaris = Polaris(env.get("POLARIS_CATALOG_API", "http://polaris:8181"), catalog, realm, cid, secret)
    if env.get("RECOVER_WRITTEN_BEFORE", "").strip():
        cutoff = parse_cutoff(env["RECOVER_WRITTEN_BEFORE"])
        print(f"cutoff: {iso(cutoff)} (RECOVER_WRITTEN_BEFORE)")
    else:
        cutoff = polaris.catalog_created_ms()
        print(f"cutoff: {iso(cutoff)} (catalog {catalog} createTimestamp)")

    s3 = boto3.client("s3", endpoint_url=env["S3_ENDPOINT"], region_name=env.get("S3_REGION", "us-east-1"),
                      config=Config(s3={"addressing_style": "path"}, retries={"max_attempts": 3, "mode": "standard"}))
    dirs = scan(s3, bucket, prefix)
    namespaces = polaris.namespaces()
    registered = set()
    for ns in sorted({ns for ns, _ in dirs} & namespaces):
        registered |= polaris.tables(ns)
    print(f"scanned: {len(dirs)} table dir(s) in {len({ns for ns, _ in dirs})} namespace dir(s); "
          f"catalog: {len(namespaces)} namespace(s), {len(registered)} table(s) in those namespaces", flush=True)

    counts = execute(plan(dirs, registered, cutoff), polaris, base, set(namespaces), dry_run)
    label = "would-register" if dry_run else "registered"
    print(f"SUMMARY {label}={counts['registered']} present={counts['present']} skipped={counts['skipped']} "
          f"failed={counts['failed']}{' (DRY RUN: nothing was written)' if dry_run else ''}", flush=True)
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001 — any failure ends the Job non-zero, with the reason, never a secret
        print(f"polaris-catalog-recover FAILED: {type(e).__name__}: {e}", flush=True)
        sys.exit(1)
