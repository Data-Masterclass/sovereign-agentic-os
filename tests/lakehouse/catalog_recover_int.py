#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Real-container proof of the Polaris catalog recovery (incident 2026-11-29).
# USER STORY: As an operator I want CI to prove, against the chart's real Polaris 1.1 on Postgres and the chart's MinIO,
#             that the hook recovers the in-memory loss exactly once on the switch release, only reports otherwise,
#             never brings a later-dropped table back, and that the operator path skips ambiguous and metadata-less dirs,
#             reports shadowed dirs, is idempotent and never re-points a registered table.
# ARCHITECTURE:
#   - Runs inside the harness container `catalog-recover` (tests/lakehouse/compose.yaml: the data-runner image, with
#     the env and the script the chart renders for the hook Job — render.py).
#   - Isolated from the other lakehouse tests: every catalog it uses is its OWN (a clone of `lakehouse`'s storage config
#     under its own base location), so nothing it registers can reach the catalog the Trino tests use.
#   - Part A, the hook's main path: tables are written through catalog A; then A loses everything (each table dropped
#     WITHOUT purge, namespaces dropped, A deleted) and catalog B is created over the SAME base location — the state an
#     in-memory Polaris leaves after the switch: a brand-new empty catalog over a full bucket. The hook's main() runs
#     with the DEFAULT cutoff (B's createTimestamp): trigger none -> report only; trigger switch -> registers once and
#     writes the done marker; a recovered table dropped afterwards never comes back.
#   - Part B, the operator path: drops without purge after the catalog existed, duplicate and metadata-less dirs, a stray
#     dir beside a registered table, an explicit later cutoff (the operator's one-time decision).
#   - Part C, R1: a pending marker with a stored plan (a switch release that failed half-way) resumes only that plan:
#     a table registered then dropped since stays dropped, a dir outside the plan is not registered.
#   - Prints the recovery's own output and `CATALOG RECOVERY IT OK`; exits 1 on the first failed assertion.
import contextlib
import datetime
import importlib.util
import io
import json
import os
import random
import string
import sys
import time

import boto3
import pyarrow as pa
from botocore.config import Config
from pyiceberg.catalog.rest import RestCatalog
from pyiceberg.schema import Schema
from pyiceberg.types import LongType, NestedField, StringType

spec = importlib.util.spec_from_file_location("recover_catalog", "/recover/recover_catalog.py")
rc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rc)

ENV = dict(os.environ)
API = ENV["POLARIS_CATALOG_API"]
REALM, CID, SECRET = rc.credentials(ENV)
SUFFIX = "".join(random.choice(string.ascii_lowercase) for _ in range(6))
BUCKET, _ = rc.split_base(ENV["BASE_LOCATION"])
HEX_A, HEX_B, HEX_C = "a" * 32, "b" * 32, "c" * 32
S3 = boto3.client("s3", endpoint_url=ENV["S3_ENDPOINT"], region_name=ENV.get("S3_REGION", "us-east-1"),
                  config=Config(s3={"addressing_style": "path"}))
SCHEMA = Schema(NestedField(1, "id", LongType(), required=False), NestedField(2, "v", StringType(), required=False))


def check(what, ok, detail=""):
    print(f"  {'ok  ' if ok else 'FAIL'} {what}{(' — ' + str(detail)) if not ok and detail else ''}", flush=True)
    if not ok:
        sys.exit(1)


def root(cat):
    return rc.Polaris(API, cat, REALM, CID, SECRET)


def create_catalog(cat, base):
    p = root(ENV["CATALOG"])
    code, live = p.call("GET", f"/api/management/v1/catalogs/{ENV['CATALOG']}")
    check("read the live catalog's storage config", code == 200, live)
    props = {**live.get("properties", {}), "default-base-location": base}
    sci = {**live["storageConfigInfo"], "allowedLocations": [base, f"{base}/*"]}
    code, body = p.call("POST", "/api/management/v1/catalogs", body={
        "catalog": {"name": cat, "type": "INTERNAL", "properties": props, "storageConfigInfo": sci}})
    check(f"create the isolated catalog {cat} over {base}", code in (200, 201), body)
    time.sleep(2)  # S3 mtimes and the catalog's createTimestamp must not share a second


def delete_catalog(cat):
    code, body = root(cat).call("DELETE", f"/api/management/v1/catalogs/{cat}")
    check(f"delete catalog {cat} (its registrations are gone, its files stay)", code == 204, body)


def iceberg(cat):
    c = RestCatalog(cat, **{
        "uri": f"{API}/api/catalog", "warehouse": cat, "credential": f"{CID}:{SECRET}", "scope": "PRINCIPAL_ROLE:ALL",
        "header.Polaris-Realm": REALM,
        "s3.endpoint": ENV["S3_ENDPOINT"], "s3.access-key-id": ENV["AWS_ACCESS_KEY_ID"],
        "s3.secret-access-key": ENV["AWS_SECRET_ACCESS_KEY"], "s3.region": ENV.get("S3_REGION", "us-east-1"),
        "s3.path-style-access": "true"})
    # Static S3 keys, no vended credentials (the data-runner's documented setup on MinIO).
    for hk in list(c._session.headers.keys()):
        if hk.lower() == "x-iceberg-access-delegation":
            c._session.headers.pop(hk)
    return c


def write(c, ident, rows, location=None):
    t = c.create_table(ident, SCHEMA, location=location) if location else c.create_table(ident, SCHEMA)
    t.append(pa.table({"id": pa.array(range(rows), pa.int64()), "v": pa.array([f"r{i}" for i in range(rows)])}))
    return c.load_table(ident).metadata_location


def drop_keep_files(cat, ns, name):
    code, body = root(cat).call("DELETE", f"/api/catalog/v1/{cat}/namespaces/{ns}/tables/{name}",
                                query={"purgeRequested": "false"})
    check(f"drop {ns}.{name} from {cat}, files kept", code == 204, body)


def drop_namespace(cat, ns):
    code, body = root(cat).call("DELETE", f"/api/catalog/v1/{cat}/namespaces/{ns}")
    check(f"drop namespace {ns} from {cat}", code == 204, body)


def run(cat, base, context, trigger="none", cutoff=None, dry=False):
    env = {**ENV, "CATALOG": cat, "BASE_LOCATION": base, "RECOVER_CONTEXT": context, "RECOVER_TRIGGER": trigger,
           "RECOVER_DRY_RUN": "true" if dry else "false", "RECOVER_WRITTEN_BEFORE": cutoff or ""}
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = rc.main(env)
    out = buf.getvalue()
    print("\n".join("    | " + line for line in out.splitlines()), flush=True)
    check("no credential in the output", SECRET not in out and ENV["AWS_SECRET_ACCESS_KEY"] not in out)
    return code, out


def catalog_state(cat):
    p = root(cat)
    nss = p.namespaces()
    return nss, set().union(*[p.tables(ns) for ns in nss]) if nss else set()


def marker(cat):
    created = root(cat).catalog_created_ms()
    try:
        return json.loads(S3.get_object(Bucket=BUCKET, Key=rc.marker_key(cat, created))["Body"].read())["status"]
    except S3.exceptions.NoSuchKey:
        return None


def part_a():
    a, b = f"recover_a_{SUFFIX}", f"recover_b_{SUFFIX}"
    base = f"s3://{BUCKET}/recover-switch-{SUFFIX}"
    print(f"A) the in-memory switch: catalog {a} loses its registrations, {b} starts empty over {base}", flush=True)
    create_catalog(a, base)
    c = iceberg(a)
    c.create_namespace("sales")
    c.create_namespace("platform")
    write(c, ("sales", "orders"), 3)
    write(c, ("sales", "events"), 1)
    write(c, ("platform", "kpis"), 2)
    for ns, t in (("sales", "orders"), ("sales", "events"), ("platform", "kpis")):
        drop_keep_files(a, ns, t)
    drop_namespace(a, "sales")
    drop_namespace(a, "platform")
    delete_catalog(a)
    create_catalog(b, base)
    check("the new catalog is empty", catalog_state(b) == (set(), set()), catalog_state(b))

    print("A1) hook, no switch (fresh/durable install, lost metastore): report only", flush=True)
    code, out = run(b, base, "hook", "none")
    check("exit 0", code == 0)
    check("would register 3, writes nothing", "SUMMARY would-register=3 present=0 shadowed=0 skipped=0 failed=0" in out, out)
    check("tells the operator to run the script", "NOTICE:" in out and "polaris-recover-catalog.sh" in out, out)
    check("catalog unchanged, no marker", catalog_state(b) == (set(), set()) and marker(b) is None)

    print("A2) hook, a cutoff after the catalog was created: refused", flush=True)
    later = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        run(b, base, "hook", "switch", cutoff=later)
        check("refused", False)
    except RuntimeError as e:
        check("refused", "refused in the hook" in str(e), e)
    check("still nothing written", catalog_state(b) == (set(), set()) and marker(b) is None)

    print("A3) hook on the switch release, DEFAULT cutoff (the new catalog's createTimestamp): registers once", flush=True)
    code, out = run(b, base, "hook", "switch")
    check("exit 0", code == 0)
    check("registered 3", "SUMMARY registered=3 present=0 shadowed=0 skipped=0 failed=0" in out, out)
    nss, tables = catalog_state(b)
    check("namespaces and tables are back",
          nss == {"sales", "platform"} and tables == {("sales", "orders"), ("sales", "events"), ("platform", "kpis")}, tables)
    cb = iceberg(b)
    check("sales.orders reads its 3 rows back", cb.load_table(("sales", "orders")).scan().to_arrow().num_rows == 3)
    check("platform.kpis reads its 2 rows back", cb.load_table(("platform", "kpis")).scan().to_arrow().num_rows == 2)
    check("the done marker is written", marker(b) == "done")

    print("A4) a recovered table is dropped later (without purge): no later run brings it back", flush=True)
    drop_keep_files(b, "sales", "events")
    for trigger in ("switch", "none"):
        code, out = run(b, base, "hook", trigger)
        check(f"trigger {trigger}: exit 0, one-shot done", code == 0 and "SUMMARY done" in out, out)
    check("sales.events stays dropped", ("sales", "events") not in catalog_state(b)[1], catalog_state(b))


def part_b():
    cat = f"recover_op_{SUFFIX}"
    base = f"s3://{BUCKET}/recover-op-{SUFFIX}"
    print(f"B) the operator path: catalog {cat}, base {base}", flush=True)
    create_catalog(cat, base)
    c = iceberg(cat)
    c.create_namespace("sales")
    c.create_namespace("lost_ns")
    kept_loc = write(c, ("sales", "kept"), 2)
    write(c, ("sales", "lost"), 3)
    drop_keep_files(cat, "sales", "lost")
    write(c, ("lost_ns", "t"), 1)
    drop_keep_files(cat, "lost_ns", "t")
    drop_namespace(cat, "lost_ns")
    write(c, ("sales", "dup"), 1, location=f"{base}/sales/dup-{HEX_A}")
    drop_keep_files(cat, "sales", "dup")
    write(c, ("sales", "dup"), 1, location=f"{base}/sales/dup-{HEX_B}")
    drop_keep_files(cat, "sales", "dup")
    prefix = base[len(f"s3://{BUCKET}/"):]
    S3.put_object(Bucket=BUCKET, Key=f"{prefix}/sales/nometa/data/part-0.parquet", Body=b"not iceberg")
    # A stray dir for the REGISTERED table `kept`, with a newer metadata file than the catalog points at.
    S3.copy_object(Bucket=BUCKET, CopySource={"Bucket": BUCKET, "Key": kept_loc[len(f"s3://{BUCKET}/"):]},
                   Key=f"{prefix}/sales/kept-{HEX_C}/metadata/00009-stray.metadata.json")
    before = catalog_state(cat)
    check("set-up: only sales.kept is registered", before == ({"sales"}, {("sales", "kept")}), before)

    print("B1) default cutoff, dry run: tables dropped after the catalog existed stay dropped", flush=True)
    code, out = run(cat, base, "operator", dry=True)
    check("exit 0", code == 0)
    check("nothing to register", "SUMMARY would-register=0 present=2 shadowed=0 skipped=5 failed=0" in out, out)
    check("the dropped tables are after-cutoff", out.count("after-cutoff") == 2, out)

    future = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"B2) the operator's one-time cutoff {future}, dry run: reports, writes nothing", flush=True)
    code, out = run(cat, base, "operator", cutoff=future, dry=True)
    check("exit 0", code == 0)
    check("two to register, dup x2 + nometa skipped, the stray dir shadowed",
          "SUMMARY would-register=2 present=1 shadowed=1 skipped=3 failed=0" in out, out)
    check("the duplicates are reported as ambiguous", out.count("ambiguous: 2 dirs with metadata map to sales.dup") == 2, out)
    check("the metadata-less dir is reported", "SKIP     sales.nometa" in out and "no-metadata" in out, out)
    check("the stray dir is SHADOWED by the registered table", f"SHADOWED sales.kept  (sales/kept-{HEX_C})" in out, out)
    check("would create the lost namespace", "NAMESPACE would create lost_ns" in out, out)
    check("the dry run changed nothing in the catalog", catalog_state(cat) == before, catalog_state(cat))

    print("B3) apply", flush=True)
    code, out = run(cat, base, "operator", cutoff=future)
    check("exit 0", code == 0)
    check("registered 2", "SUMMARY registered=2 present=1 shadowed=1 skipped=3 failed=0" in out, out)
    nss, tables = catalog_state(cat)
    check("namespace lost_ns re-created", "lost_ns" in nss, nss)
    check("sales.lost and lost_ns.t registered, nothing else",
          tables == {("sales", "kept"), ("sales", "lost"), ("lost_ns", "t")}, tables)
    c = iceberg(cat)
    check("sales.lost reads its 3 rows back", c.load_table(("sales", "lost")).scan().to_arrow().num_rows == 3)
    check("lost_ns.t reads its row back", c.load_table(("lost_ns", "t")).scan().to_arrow().num_rows == 1)
    check("sales.lost registered at its newest metadata (the append, version 00001)",
          "/metadata/00001-" in c.load_table(("sales", "lost")).metadata_location)
    check("sales.kept still points where it did (the stray newer file was not used)",
          c.load_table(("sales", "kept")).metadata_location == kept_loc)

    print("B4) apply again: idempotent", flush=True)
    code, out = run(cat, base, "operator", cutoff=future)
    check("exit 0", code == 0)
    check("nothing registered the second time", "SUMMARY registered=0 present=3 shadowed=1 skipped=3 failed=0" in out, out)
    check("catalog unchanged by the second run", catalog_state(cat)[1] == tables)
    check("sales.kept still unchanged", iceberg(cat).load_table(("sales", "kept")).metadata_location == kept_loc)


def part_c():
    """R1: a pending marker (a switch release that failed half-way) resumes ONLY its stored plan."""
    c1, c2 = f"recover_c1_{SUFFIX}", f"recover_c2_{SUFFIX}"
    base = f"s3://{BUCKET}/recover-resume-{SUFFIX}"
    print(f"C) resume of a stored plan: {c1} loses its registrations, {c2} starts empty over {base}", flush=True)
    create_catalog(c1, base)
    c = iceberg(c1)
    c.create_namespace("sales")
    loc1 = write(c, ("sales", "first"), 1)
    loc2 = write(c, ("sales", "second"), 2)
    write(c, ("sales", "newcomer"), 1)
    for t in ("first", "second", "newcomer"):
        drop_keep_files(c1, "sales", t)
    drop_namespace(c1, "sales")
    delete_catalog(c1)
    create_catalog(c2, base)
    created = root(c2).catalog_created_ms()
    # The failed switch release planned `first` and `second`, registered `first`, and `first` was dropped since.
    entries = [{"namespace": "sales", "table": "first", "dir": "first", "metadata": loc1.rsplit("/", 1)[1], "state": "registered"},
               {"namespace": "sales", "table": "second", "dir": "second", "metadata": loc2.rsplit("/", 1)[1], "state": "failed"}]
    S3.put_object(Bucket=BUCKET, Key=rc.marker_key(c2, created), ContentType="application/json",
                  Body=json.dumps({"status": "pending", "catalog": c2, "catalogCreateTimestamp": created,
                                   "entries": entries}).encode())
    code, out = run(c2, base, "hook", "none")
    check("exit 0", code == 0)
    check("resumes the stored plan", "(resume of the stored plan)" in out, out)
    check("registers only `second`", "SUMMARY registered=1 present=0 shadowed=0 skipped=1 failed=0" in out, out)
    tables = catalog_state(c2)[1]
    check("`first` (dropped since) stays dropped, `newcomer` (not in the plan) is not registered",
          tables == {("sales", "second")}, tables)
    check("`second` reads its 2 rows back", iceberg(c2).load_table(("sales", "second")).scan().to_arrow().num_rows == 2)
    check("the marker is done", marker(c2) == "done")


def main():
    part_a()
    part_b()
    part_c()
    print("CATALOG RECOVERY IT OK", flush=True)


if __name__ == "__main__":
    main()
