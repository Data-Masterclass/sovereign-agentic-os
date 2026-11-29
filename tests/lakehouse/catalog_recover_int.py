#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    Real-container proof of the Polaris catalog recovery (incident 2026-11-29).
# USER STORY: As an operator I want CI to prove, against the chart's real Polaris 1.1 on Postgres and the chart's MinIO,
#             that the recovery hook registers tables that are in the bucket but missing from the catalog, keeps
#             dropped tables dropped, skips ambiguous and metadata-less dirs, is idempotent, and never re-points a
#             registered table.
# ARCHITECTURE:
#   - Runs inside the harness container `catalog-recover` (tests/lakehouse/compose.yaml: the data-runner image, with
#     the env and the script the chart renders for the hook Job — render.py).
#   - Isolated from the other lakehouse tests: it creates its OWN catalog `recover_it_<rand>` (a clone of `lakehouse`'s
#     storage config under its own base location) and points the recovery at it, so nothing it registers can reach
#     the catalog the Trino tests use.
#   - Simulates the incident with the documented APIs: pyiceberg writes tables, the Iceberg REST dropTable WITHOUT
#     purge removes them from the catalog and leaves their files — exactly the state after the in-memory catalog was
#     lost. Then the hook's own main() runs (dry run, apply, apply again) and the catalog is read back.
#   - Prints the recovery's own output and `CATALOG RECOVERY IT OK`; exits 1 on the first failed assertion.
import contextlib
import datetime
import importlib.util
import io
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
CAT = f"recover_it_{SUFFIX}"
BUCKET, _ = rc.split_base(ENV["BASE_LOCATION"])
BASE = f"s3://{BUCKET}/recover-it-{SUFFIX}"
HEX_A, HEX_B, HEX_C = "a" * 32, "b" * 32, "c" * 32


def check(what, ok, detail=""):
    print(f"  {'ok  ' if ok else 'FAIL'} {what}{(' — ' + str(detail)) if not ok and detail else ''}", flush=True)
    if not ok:
        sys.exit(1)


def root():
    return rc.Polaris(API, CAT, REALM, CID, SECRET)


def create_catalog():
    p = rc.Polaris(API, ENV["CATALOG"], REALM, CID, SECRET)
    code, live = p.call("GET", f"/api/management/v1/catalogs/{ENV['CATALOG']}")
    check("read the live catalog's storage config", code == 200, live)
    props = {**live.get("properties", {}), "default-base-location": BASE}
    sci = {**live["storageConfigInfo"], "allowedLocations": [BASE, f"{BASE}/*"]}
    code, body = p.call("POST", "/api/management/v1/catalogs", body={
        "catalog": {"name": CAT, "type": "INTERNAL", "properties": props, "storageConfigInfo": sci}})
    check(f"create the isolated catalog {CAT}", code in (200, 201), body)
    time.sleep(2)  # every table below is written strictly after the catalog's createTimestamp


def iceberg():
    cat = RestCatalog(CAT, **{
        "uri": f"{API}/api/catalog", "warehouse": CAT, "credential": f"{CID}:{SECRET}", "scope": "PRINCIPAL_ROLE:ALL",
        "header.Polaris-Realm": REALM,
        "s3.endpoint": ENV["S3_ENDPOINT"], "s3.access-key-id": ENV["AWS_ACCESS_KEY_ID"],
        "s3.secret-access-key": ENV["AWS_SECRET_ACCESS_KEY"], "s3.region": ENV.get("S3_REGION", "us-east-1"),
        "s3.path-style-access": "true"})
    # Static S3 keys, no vended credentials (the data-runner's documented setup on MinIO).
    for hk in list(cat._session.headers.keys()):
        if hk.lower() == "x-iceberg-access-delegation":
            cat._session.headers.pop(hk)
    return cat


SCHEMA = Schema(NestedField(1, "id", LongType(), required=False), NestedField(2, "v", StringType(), required=False))


def write(cat, ident, rows, location=None):
    t = cat.create_table(ident, SCHEMA, location=location) if location else cat.create_table(ident, SCHEMA)
    t.append(pa.table({"id": pa.array(range(rows), pa.int64()), "v": pa.array([f"r{i}" for i in range(rows)])}))
    return cat.load_table(ident).metadata_location


def drop_keep_files(ns, name):
    code, body = root().call("DELETE", f"/api/catalog/v1/{CAT}/namespaces/{ns}/tables/{name}",
                             query={"purgeRequested": "false"})
    check(f"drop {ns}.{name} from the catalog, files kept", code == 204, body)


def run(cutoff=None, dry=False):
    env = {**ENV, "CATALOG": CAT, "BASE_LOCATION": BASE, "RECOVER_DRY_RUN": "true" if dry else "false",
           "RECOVER_WRITTEN_BEFORE": cutoff or ""}
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = rc.main(env)
    out = buf.getvalue()
    print("\n".join("    | " + line for line in out.splitlines()), flush=True)
    return code, out


def catalog_state():
    p = root()
    nss = p.namespaces()
    return nss, set().union(*[p.tables(ns) for ns in nss]) if nss else set()


def main():
    print(f"catalog recovery IT: catalog {CAT}, base {BASE}", flush=True)
    create_catalog()
    cat = iceberg()
    cat.create_namespace("sales")
    cat.create_namespace("lost_ns")
    kept_loc = write(cat, ("sales", "kept"), 2)
    write(cat, ("sales", "lost"), 3)
    drop_keep_files("sales", "lost")
    write(cat, ("lost_ns", "t"), 1)
    drop_keep_files("lost_ns", "t")
    code, body = root().call("DELETE", f"/api/catalog/v1/{CAT}/namespaces/lost_ns")
    check("drop the emptied namespace lost_ns", code == 204, body)
    write(cat, ("sales", "dup"), 1, location=f"{BASE}/sales/dup-{HEX_A}")
    drop_keep_files("sales", "dup")
    write(cat, ("sales", "dup"), 1, location=f"{BASE}/sales/dup-{HEX_B}")
    drop_keep_files("sales", "dup")
    s3 = boto3.client("s3", endpoint_url=ENV["S3_ENDPOINT"], region_name=ENV.get("S3_REGION", "us-east-1"),
                      config=Config(s3={"addressing_style": "path"}))
    prefix = BASE[len(f"s3://{BUCKET}/"):]
    s3.put_object(Bucket=BUCKET, Key=f"{prefix}/sales/nometa/data/part-0.parquet", Body=b"not iceberg")
    # A stray dir for the REGISTERED table `kept`, with a newer metadata file than the catalog points at.
    src_key = kept_loc[len(f"s3://{BUCKET}/"):]
    s3.copy_object(Bucket=BUCKET, CopySource={"Bucket": BUCKET, "Key": src_key},
                   Key=f"{prefix}/sales/kept-{HEX_C}/metadata/00009-stray.metadata.json")
    before = catalog_state()
    check("set-up: only sales.kept is registered", before == ({"sales"}, {("sales", "kept")}), before)

    print("1) default cutoff (the catalog's createTimestamp), dry run: dropped tables stay dropped", flush=True)
    code, out = run(dry=True)
    check("exit 0", code == 0)
    check("nothing to register", "SUMMARY would-register=0 present=2 skipped=5 failed=0" in out, out)
    check("the dropped tables are after-cutoff", out.count("after-cutoff") == 2, out)

    future = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M:%SZ")
    print(f"2) cutoff {future}, dry run: reports, writes nothing", flush=True)
    code, out = run(cutoff=future, dry=True)
    check("exit 0", code == 0)
    check("two to register, dup x2 + nometa skipped, kept x2 present",
          "SUMMARY would-register=2 present=2 skipped=3 failed=0" in out, out)
    check("the duplicates are reported as ambiguous", out.count("ambiguous: 2 dirs map to sales.dup") == 2, out)
    check("the metadata-less dir is reported", "SKIP     sales.nometa" in out and "no-metadata" in out, out)
    check("would create the lost namespace", "NAMESPACE would create lost_ns" in out, out)
    check("the dry run changed nothing in the catalog", catalog_state() == before, catalog_state())

    print("3) apply", flush=True)
    code, out = run(cutoff=future)
    check("exit 0", code == 0)
    check("registered 2", "SUMMARY registered=2 present=2 skipped=3 failed=0" in out, out)
    nss, tables = catalog_state()
    check("namespace lost_ns re-created", "lost_ns" in nss, nss)
    check("sales.lost and lost_ns.t registered, nothing else",
          tables == {("sales", "kept"), ("sales", "lost"), ("lost_ns", "t")}, tables)
    cat = iceberg()
    check("sales.lost reads its 3 rows back", cat.load_table(("sales", "lost")).scan().to_arrow().num_rows == 3)
    check("lost_ns.t reads its row back", cat.load_table(("lost_ns", "t")).scan().to_arrow().num_rows == 1)
    check("sales.lost registered at its newest metadata (the append, version 00001)",
          "/metadata/00001-" in cat.load_table(("sales", "lost")).metadata_location)
    check("sales.kept still points where it did (the stray newer file was not used)",
          cat.load_table(("sales", "kept")).metadata_location == kept_loc)

    print("4) apply again: idempotent", flush=True)
    code, out = run(cutoff=future)
    check("exit 0", code == 0)
    check("nothing registered the second time", "SUMMARY registered=0 present=4 skipped=3 failed=0" in out, out)
    check("catalog unchanged by the second run", catalog_state()[1] == tables)
    check("sales.kept still unchanged", iceberg().load_table(("sales", "kept")).metadata_location == kept_loc)
    print("CATALOG RECOVERY IT OK", flush=True)


if __name__ == "__main__":
    main()
