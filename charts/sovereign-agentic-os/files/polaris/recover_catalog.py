#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Polaris catalog recovery after the in-memory -> relational-jdbc switch (incident 2026-11-29).
# USER STORY: As an operator whose install ran Polaris `in-memory` before the chart made `relational-jdbc` the
#             default, I want every Iceberg table that is still in the lakehouse bucket but no longer in the (new,
#             empty) JDBC catalog registered again at its newest metadata file, so promote/materialize stop failing
#             with SCHEMA_NOT_FOUND — without any table that IS registered ever being dropped, overwritten or re-pointed,
#             and without a table that was dropped later ever coming back.
# ARCHITECTURE:
#   - Two contexts (RECOVER_CONTEXT):
#       hook     — the chart hook Job `polaris-catalog-recover`. It REGISTERS only on the release that switches Polaris
#                  from in-memory to relational-jdbc (RECOVER_TRIGGER=switch, decided by the chart at render time from
#                  the live Polaris Deployment), and only ONCE per catalog: a marker object
#                  `<bucket>/_polaris-catalog-recovery/<catalog>-<createTimestamp>.json` is written `pending` before the
#                  first register and `done` after a run with no failure. The pending marker STORES THE PLAN (namespace,
#                  table, dir, metadata file, state per entry; rewritten after every register). A later run that finds it
#                  pending (a failed switch release is retried with Polaris already on JDBC) never re-plans: it acts only
#                  on stored entries not yet registered whose table is still absent and whose dir still has the same
#                  newest metadata file, so a table dropped after the partial recovery stays dropped. A done marker ends
#                  it for good. Every other run — fresh or durable installs, a lost metastore under a fresh Postgres — is
#                  a REPORT (dry run) that names what it would register and points at the operator script.
#   - Failure policy: only an APPLY run (switch, pending resume, operator --apply, --mark-done --apply) may fail the
#     Job, on a failed write or a read error that makes the plan unsafe. A REPORT never fails: a read or scan error is
#     logged as `WARN …` and the run exits 0, so a broken table can never block an upgrade. A loadTable error for a
#     registered table is always only a `SHADOW-UNKNOWN` warning (it changes a report line, never a write).
#       operator — scripts/ops/polaris-recover-catalog.sh (`kubectl exec` into the data-runner pod). Dry run unless
#                  RECOVER_DRY_RUN=false; never reads or writes the marker; RECOVER_WRITTEN_BEFORE may be any time
#                  (a deliberate one-time decision of the operator).
#   - Storage side: boto3 (the documented S3 client) lists `<base>/<namespace>/<table-dir>/metadata/*.metadata.json`
#     under polaris.catalog.baseLocation. Catalog side: the documented Polaris REST APIs only — OAuth2
#     client-credentials token, Iceberg REST listNamespaces / listTables (following next-page-token), loadTable (only
#     for a name that has more than one dir), createNamespace, registerTable (POST /v1/{prefix}/namespaces/{ns}/register),
#     and the management API GET catalog for its createTimestamp. No Iceberg metadata is written or edited.
#   - plan() is pure (tested in scripts/tests/polaris_recover_catalog_test.py). Rules, per table dir:
#       * table name = dir name minus a trailing `-<32 hex>` (Trino's location suffix; pyiceberg/dlt dirs have none);
#       * name in the catalog -> never touched: `present` for its own dir, `shadowed` for another dir of the same name
#         holding metadata written before the cutoff (reported: the registered table does not use it);
#       * no *.metadata.json -> skip `no-metadata`;
#       * two or more dirs WITH metadata map to the same unregistered name -> skip all `ambiguous` (never guessed);
#       * more than one version-0 metadata file -> skip `two-generations` (the dir was reused by another table);
#       * more than one file with the highest version, or newest-by-mtime is not the highest version -> skip
#         `inconsistent-metadata` (never picked by mtime);
#       * newest metadata written at/after the cutoff -> skip `after-cutoff`. Cutoff = the catalog's createTimestamp
#         (the switch lost only tables written before the JDBC catalog existed); the hook refuses a RECOVER_WRITTEN_BEFORE
#         later than that or than now;
#       * otherwise `register` at the newest file (creating the namespace first when it is missing).
#   - RECOVER_MARK_DONE=true (operator only, `--mark-done`): closes a stuck pending marker for the current catalog —
#     a preview in a dry run, writes `done` with --apply. Nothing else is read or written.
#   - Output: one line per dir, then `SUMMARY …`. Never prints a credential.
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UUID_SUFFIX = re.compile(r"^(?P<name>.+)-[0-9a-f]{32}$")
METADATA_VERSION = re.compile(r"^(?:v)?(?P<v>\d+)(?:-[^/]*)?\.metadata\.json$")
MARKER_DIR = "_polaris-catalog-recovery"


def table_name(dir_name):
    """`raw_orders-0123…(32 hex)` -> `raw_orders`; a dir without the suffix is the table name itself."""
    m = UUID_SUFFIX.match(dir_name)
    return m.group("name") if m else dir_name


def newest_metadata(files):
    """files: [(file name, mtime ms)] of *.metadata.json. Returns (file, None) or (None, reason)."""
    if not files:
        return None, "no-metadata: no *.metadata.json under metadata/"
    versions = {f: int(m.group("v")) for f, _ in files if (m := METADATA_VERSION.match(f))}
    if sum(1 for v in versions.values() if v == 0) > 1:
        return None, "two-generations: more than one version-0 metadata file (the dir was reused by another table)"
    if versions:
        top = max(versions.values())
        if sum(1 for v in versions.values() if v == top) > 1:
            return None, f"inconsistent-metadata: more than one metadata file has the highest version {top}"
    ordered = sorted(files, key=lambda f: f[1])
    newest = ordered[-1]
    if len(ordered) > 1 and ordered[-2][1] == newest[1]:
        return None, "inconsistent-metadata: two metadata files share the newest mtime"
    if newest[0] in versions and versions[newest[0]] < max(versions.values()):
        return None, f"inconsistent-metadata: newest by mtime ({newest[0]}) is not the highest version"
    return newest, None


def plan(dirs, registered, cutoff_ms, registered_dirs=None):
    """dirs: {(namespace, dir name): [(metadata file name, mtime ms)]}; registered: set of (namespace, table);
    cutoff_ms: only metadata written strictly before it is registered; registered_dirs: {(namespace, table): dir name
    the registered table's metadata lives in} for the names that were loaded. Returns decisions, sorted."""
    registered_dirs = registered_dirs or {}
    with_metadata = {}
    for (ns, d), files in dirs.items():
        if files:
            with_metadata.setdefault((ns, table_name(d)), []).append(d)
    out = []
    for (ns, d), files in sorted(dirs.items()):
        name = table_name(d)
        base = {"namespace": ns, "dir": d, "table": name}
        newest, why = newest_metadata(files)
        if (ns, name) in registered:
            own = registered_dirs.get((ns, name))
            if own is not None and own != d and newest and newest[1] < cutoff_ms:
                out.append({**base, "action": "shadowed",
                            "reason": f"the registered table uses {ns}/{own}; this pre-cutoff dir is not used and not touched"})
            else:
                out.append({**base, "action": "present", "reason": "table is in the catalog; not touched"})
            continue
        if not files:
            out.append({**base, "action": "skip", "reason": why})
            continue
        siblings = with_metadata[(ns, name)]
        if len(siblings) > 1:
            out.append({**base, "action": "skip",
                        "reason": f"ambiguous: {len(siblings)} dirs with metadata map to {ns}.{name} ({', '.join(sorted(siblings))})"})
            continue
        if why:
            out.append({**base, "action": "skip", "reason": why})
            continue
        if newest[1] >= cutoff_ms:
            out.append({**base, "action": "skip",
                        "reason": f"after-cutoff: newest metadata {iso(newest[1])} is not before the cutoff {iso(cutoff_ms)}"})
            continue
        out.append({**base, "action": "register", "metadata": newest[0], "reason": f"newest metadata {iso(newest[1])}"})
    return out


def decide(context, trigger, marker_status, dry_run):
    """marker_status: None, `pending` or `done` (the marker's status field)."""
    # What this run may do: `apply` (register), `report` (dry run) or `done` (the one-shot hook already finished).
    if context == "operator":
        return "report" if dry_run else "apply"
    if context != "hook":
        raise RuntimeError(f"RECOVER_CONTEXT must be hook or operator (got {context!r})")
    if marker_status == "done":
        return "done"
    if trigger == "switch" or marker_status == "pending":
        return "report" if dry_run else "apply"
    return "report"


def resume_plan(entries, dirs, registered):
    """A pending marker's stored plan, re-checked — never re-planned. entries: [{namespace, table, dir, metadata, state}].
    Returns decisions for execute(): `register` only for an entry not yet registered by this recovery, whose table is
    still absent and whose dir still has the same newest metadata file; everything else is reported, never acted on."""
    out = []
    for e in entries:
        ns, name, d = e["namespace"], e["table"], e["dir"]
        base = {"namespace": ns, "dir": d, "table": name}
        if (ns, name) in registered:
            out.append({**base, "action": "present", "reason": "in the catalog; not touched (resume)"})
            continue
        if e.get("state") == "registered":
            out.append({**base, "action": "skip",
                        "reason": "dropped-since: registered by an earlier run of this recovery and absent now; stays dropped"})
            continue
        newest, why = newest_metadata(dirs.get((ns, d), []))
        if newest is None or newest[0] != e["metadata"]:
            now = newest[0] if newest else (why or "no dir")
            out.append({**base, "action": "skip",
                        "reason": f"changed-since-plan: planned {e['metadata']}, now {now}; not registered"})
            continue
        out.append({**base, "action": "register", "metadata": e["metadata"], "reason": "stored plan (resume)"})
    return out


def check_cutoff(context, cutoff_ms, created_ms, now_ms):
    """The hook may only look BEFORE the catalog existed; the operator decides for themself (one-time use)."""
    if context == "hook" and (cutoff_ms > created_ms or cutoff_ms > now_ms):
        raise RuntimeError(f"RECOVER_WRITTEN_BEFORE {iso(cutoff_ms)} is later than the catalog's createTimestamp "
                           f"{iso(created_ms)} or than now: refused in the hook (use scripts/ops/polaris-recover-catalog.sh)")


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


def dir_of(location, base):
    """s3://lakehouse/wh/<ns>/<dir>/metadata/<f> -> (<ns>, <dir>), or None when it is not in that layout."""
    head = base.rstrip("/") + "/"
    if not location or not location.startswith(head):
        return None
    parts = location[len(head):].split("/")
    return (parts[0], parts[1]) if len(parts) == 4 and parts[2] == "metadata" else None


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
        if ns == MARKER_DIR:
            continue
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


def marker_key(catalog, created_ms):
    return f"{MARKER_DIR}/{catalog}-{created_ms}.json"


def read_marker(s3, bucket, key):
    """The marker (a dict with `status` pending/done and, when pending, `entries`), or None when there is none. Any
    other error is raised."""
    try:
        body = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
    except Exception as e:  # botocore ClientError: only a missing key means "no marker"
        code = getattr(e, "response", {}).get("Error", {}).get("Code")
        if code in ("NoSuchKey", "404", "NotFound"):
            return None
        raise
    m = json.loads(body)
    if m.get("status") not in ("pending", "done"):
        raise RuntimeError(f"marker s3://{bucket}/{key} has an unknown status {m.get('status')!r}")
    if m["status"] == "pending" and not isinstance(m.get("entries"), list):
        raise RuntimeError(f"marker s3://{bucket}/{key} is pending without a stored plan; close it with "
                           "scripts/ops/polaris-recover-catalog.sh --mark-done")
    return m


def write_marker(s3, bucket, key, status, catalog, created_ms, entries=None, counts=None, note=None):
    body = {"status": status, "catalog": catalog, "catalogCreateTimestamp": created_ms,
            "at": iso(int(time.time() * 1000)), "entries": entries or [], "counts": counts or {}}
    if note:
        body["note"] = note
    s3.put_object(Bucket=bucket, Key=key, ContentType="application/json", Body=json.dumps(body).encode())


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

    def metadata_location(self, ns, name):
        """(HTTP status, metadata-location or None). Never raises on a non-200: a broken registered table only makes
        its SHADOWED/PRESENT line unknown."""
        code, body = self.call("GET", f"/api/catalog/v1/{self.catalog}/namespaces/{urllib.parse.quote(ns)}/tables/"
                                      f"{urllib.parse.quote(name)}")
        return code, (body.get("metadata-location") if code == 200 else None)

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


def execute(decisions, polaris, base, catalog_namespaces, dry_run, say=print, progress=None):
    """Apply the `register` decisions. Never calls anything but createNamespace and registerTable. progress(decision,
    state) is called after each register attempt (`registered` / `failed`), to keep the pending marker current."""
    counts = {"registered": 0, "present": 0, "shadowed": 0, "skipped": 0, "failed": 0}
    verb = "would register" if dry_run else "registered"
    for d in decisions:
        where = f"{d['namespace']}/{d['dir']}"
        if d["action"] in ("present", "shadowed"):
            counts[d["action"]] += 1
            say(f"{d['action'].upper():8} {d['namespace']}.{d['table']}  ({where}) {d['reason']}")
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
            if progress:
                progress(d, "registered")
        elif code == 409:
            # Registered meanwhile by someone else: that registration stands; nothing is re-pointed.
            counts["present"] += 1
            say(f"PRESENT  {d['namespace']}.{d['table']}  ({where}) appeared in the catalog meanwhile (HTTP 409); not touched")
        else:
            counts["failed"] += 1
            say(f"FAILED   {d['namespace']}.{d['table']}  register: HTTP {code} {err}")
            if progress:
                progress(d, "failed")
    return counts


def main(env=os.environ):
    """Runs one recovery; returns the exit code. A REPORT (dry run) never fails (R2): any read/scan error is a WARN and
    exit 0. Only an APPLY may exit 1."""
    context = env.get("RECOVER_CONTEXT", "")
    trigger = env.get("RECOVER_TRIGGER", "none")
    want_dry = env.get("RECOVER_DRY_RUN", "true" if context == "operator" else "false").lower() in ("1", "true", "yes")
    # Until the marker is read, only a run that is going to write may fail.
    state = {"may_fail": (not want_dry) and (context == "operator" or trigger == "switch")}
    if context not in ("hook", "operator"):
        raise RuntimeError(f"RECOVER_CONTEXT must be hook or operator (got {context!r})")
    try:
        return _run(env, context, trigger, want_dry, state)
    except Exception as e:  # noqa: BLE001 — classified right here, never swallowed silently
        if state["may_fail"]:
            raise
        print(f"WARN     the report is incomplete: {type(e).__name__}: {e}", flush=True)
        print("SUMMARY report-incomplete (DRY RUN: nothing was written; a report never fails the Job)", flush=True)
        return 0


def _run(env, context, trigger, want_dry, state):
    import boto3
    from botocore.config import Config

    base = env["BASE_LOCATION"]
    catalog = env["CATALOG"]
    bucket, prefix = split_base(base)
    realm, cid, secret = credentials(env)
    mark_done = env.get("RECOVER_MARK_DONE", "").lower() in ("1", "true", "yes")
    if mark_done and context != "operator":
        raise RuntimeError("RECOVER_MARK_DONE is an operator action (scripts/ops/polaris-recover-catalog.sh --mark-done)")
    polaris = Polaris(env.get("POLARIS_CATALOG_API", "http://polaris:8181"), catalog, realm, cid, secret)
    created = polaris.catalog_created_ms()
    s3 = boto3.client("s3", endpoint_url=env["S3_ENDPOINT"], region_name=env.get("S3_REGION", "us-east-1"),
                      config=Config(s3={"addressing_style": "path"}, retries={"max_attempts": 3, "mode": "standard"}))
    mkey = marker_key(catalog, created)

    if mark_done:
        m = read_marker(s3, bucket, mkey)
        left = [e for e in (m or {}).get("entries", []) if e.get("state") != "registered"]
        now = (m or {}).get("status", "none")
        if want_dry:
            print(f"MARK-DONE would write s3://{bucket}/{mkey} = done (now: {now}; {len(left)} stored entr(y/ies) not "
                  "registered would be abandoned). Pass --apply to write it.", flush=True)
            print("SUMMARY mark-done preview (DRY RUN: nothing was written)", flush=True)
            return 0
        write_marker(s3, bucket, mkey, "done", catalog, created, entries=(m or {}).get("entries", []),
                     note=f"closed by the operator (--mark-done); was {now}, {len(left)} entr(y/ies) abandoned")
        print(f"MARK-DONE s3://{bucket}/{mkey} = done (was {now}); the hook will not register for this catalog", flush=True)
        print("SUMMARY mark-done written", flush=True)
        return 0

    marker = read_marker(s3, bucket, mkey) if context == "hook" else None
    mode = decide(context, trigger, (marker or {}).get("status"), want_dry)
    state["may_fail"] = mode == "apply"
    resuming = context == "hook" and (marker or {}).get("status") == "pending"
    print(f"polaris-catalog-recover: context={context} trigger={trigger} marker={(marker or {}).get('status', 'none')} -> "
          f"{ {'apply': 'APPLY', 'report': 'REPORT (dry run)', 'done': 'DONE'}[mode] }"
          f"{' (resume of the stored plan)' if resuming else ''}; catalog={catalog} base={base}", flush=True)
    if mode == "done":
        print(f"the one-shot recovery of catalog {catalog} (created {iso(created)}) already finished "
              f"(s3://{bucket}/{mkey}); later recoveries go through scripts/ops/polaris-recover-catalog.sh")
        print("SUMMARY done (nothing scanned, nothing written)", flush=True)
        return 0
    dry_run = mode == "report"

    if env.get("RECOVER_WRITTEN_BEFORE", "").strip():
        cutoff = parse_cutoff(env["RECOVER_WRITTEN_BEFORE"])
        check_cutoff(context, cutoff, created, int(time.time() * 1000))
        print(f"cutoff: {iso(cutoff)} (RECOVER_WRITTEN_BEFORE; catalog created {iso(created)})")
    else:
        cutoff = created
        print(f"cutoff: {iso(cutoff)} (catalog {catalog} createTimestamp)")

    dirs = scan(s3, bucket, prefix)
    namespaces = polaris.namespaces()
    registered = set()
    for ns in sorted({ns for ns, _ in dirs} & namespaces):
        registered |= polaris.tables(ns)
    print(f"scanned: {len(dirs)} table dir(s) in {len({ns for ns, _ in dirs})} namespace dir(s); "
          f"catalog: {len(namespaces)} namespace(s), {len(registered)} table(s) in those namespaces", flush=True)

    if resuming:
        entries = marker["entries"]
        decisions = resume_plan(entries, dirs, registered)
    else:
        multi = {}
        for (ns, d) in dirs:
            multi.setdefault((ns, table_name(d)), []).append(d)
        # Only a name with more than one dir can be shadowed: load just those (one loadTable each). A failed load only
        # makes that report line unknown (PRESENT), in every mode.
        registered_dirs = {}
        for k, ds in multi.items():
            if k in registered and len(ds) > 1:
                code, loc = polaris.metadata_location(*k)
                if code != 200:
                    print(f"WARN     SHADOW-UNKNOWN {k[0]}.{k[1]}: loadTable HTTP {code}; its other dirs are reported "
                          "PRESENT", flush=True)
                    continue
                at = dir_of(loc, base)
                registered_dirs[k] = at[1] if at and at[0] == k[0] else ""
        decisions = plan(dirs, registered, cutoff, registered_dirs)
        entries = [{"namespace": d["namespace"], "table": d["table"], "dir": d["dir"], "metadata": d["metadata"],
                    "state": "planned"} for d in decisions if d["action"] == "register"]

    progress = None
    if mode == "apply" and context == "hook":
        by_key = {(e["namespace"], e["table"], e["dir"]): e for e in entries}

        def progress(d, st):
            by_key[(d["namespace"], d["table"], d["dir"])]["state"] = st
            write_marker(s3, bucket, mkey, "pending", catalog, created, entries=entries)

        if not resuming:
            write_marker(s3, bucket, mkey, "pending", catalog, created, entries=entries)
            print(f"marker: s3://{bucket}/{mkey} = pending ({len(entries)} planned)")
    counts = execute(decisions, polaris, base, set(namespaces), dry_run, progress=progress)
    if mode == "apply" and context == "hook" and not counts["failed"]:
        write_marker(s3, bucket, mkey, "done", catalog, created, entries=entries, counts=counts)
        print(f"marker: s3://{bucket}/{mkey} = done (the hook will not register again for this catalog)")
    label = "would-register" if dry_run else "registered"
    print(f"SUMMARY {label}={counts['registered']} present={counts['present']} shadowed={counts['shadowed']} "
          f"skipped={counts['skipped']} failed={counts['failed']}{' (DRY RUN: nothing was written)' if dry_run else ''}",
          flush=True)
    if dry_run and context == "hook" and counts["registered"]:
        print(f"NOTICE: {counts['registered']} table(s) are in the bucket but not in the catalog. This release does not "
              "switch Polaris from in-memory to relational-jdbc, so the hook does not register them. If they were lost "
              "(not dropped), run scripts/ops/polaris-recover-catalog.sh --context <ctx> (dry run first, then --apply).",
              flush=True)
    if counts["failed"] and mode == "apply" and context == "hook":
        print(f"marker: s3://{bucket}/{mkey} stays pending: the next upgrade resumes the stored plan only "
              "(or close it: scripts/ops/polaris-recover-catalog.sh --mark-done)")
    return 1 if counts["failed"] else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001 — any failure ends the Job non-zero, with the reason, never a secret
        print(f"polaris-catalog-recover FAILED: {type(e).__name__}: {e}", flush=True)
        sys.exit(1)
