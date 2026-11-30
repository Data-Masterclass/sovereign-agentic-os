#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    The SeaweedFS dev trial (MinIO -> SeaweedFS, phase 2; spec
#             docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md §7 items 1-3).
# USER STORY: As the owner I want proof, on dev and against the real Polaris 1.1.0, Trino 476 and pyiceberg 0.8, that
#             SeaweedFS does what MinIO does for the lakehouse, before any data moves.
# ARCHITECTURE:
#   - Runs inside the helm test Job `seaweedfs-trial` (data-runner image: pyiceberg 0.8 + pyarrow + boto3) in three modes:
#       setup     — trial bucket on SeaweedFS; the SEPARATE Polaris catalog `$TRIAL_CATALOG` (never the live one) whose
#                   storage config points Polaris at SeaweedFS for S3 *and* STS, with NO static keys in the catalog, so
#                   every Polaris write goes through STS AssumeRole; then the explicit STS proof: a table loaded with
#                   `X-Iceberg-Access-Delegation: vended-credentials` must carry temporary credentials that work inside
#                   the table location and are refused outside it (credential sub-scoping).
#       pyiceberg — pyiceberg writes two appends (multipart Parquet via pyarrow) with the vended credentials, reads the
#                   row count back, and reads the table Trino wrote in the previous step (cross-engine).
#       cleanup   — drops the trial tables with purge, the namespaces and the trial catalog, and empties the trial bucket.
#   - Talks to Polaris's documented REST APIs (management + Iceberg REST) and uses pyiceberg/boto3 as documented. MinIO is
#     never contacted: every S3 call goes to $S3_ENDPOINT (the `object-store` Service = SeaweedFS).
#   - Prints evidence lines `EVIDENCE <key>=<value>`; never prints a credential. Any failed proof exits 1.
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

MODE = sys.argv[1] if len(sys.argv) > 1 else "setup"
S3 = os.environ["S3_ENDPOINT"]
REGION = os.environ.get("S3_REGION", "us-east-1")
BUCKET = os.environ["TRIAL_BUCKET"]
CATALOG = os.environ["TRIAL_CATALOG"]
ROLE_ARN = os.environ["TRIAL_ROLE_ARN"]
NAMESPACE = os.environ["TRIAL_NAMESPACE"]
POLARIS = os.environ.get("POLARIS_URL", "http://polaris:8181")
POLARIS_MGMT = os.environ.get("POLARIS_MGMT_URL", "http://polaris:8182")
ROWS = int(os.environ.get("PYICEBERG_ROWS", "3000000"))
# The Trino step of the same Job writes its final count here (a shared emptyDir), for the cross-engine check.
TRINO_COUNT_FILE = os.environ.get("TRINO_COUNT_FILE", "/shared/trino-rowcount")
_creds = os.environ["BOOTSTRAP_CREDS"].split(",")
CLIENT_ID, CLIENT_SECRET = _creds[1], _creds[2]
STATIC_KEY = os.environ["AWS_ACCESS_KEY_ID"]
BASE = f"s3://{BUCKET}/wh"
CFG = Config(region_name=REGION, s3={"addressing_style": "path"}, retries={"max_attempts": 3, "mode": "standard"})


def evidence(key, value):
    print(f"EVIDENCE {key}={value}", flush=True)


def die(msg):
    print(f"TRIAL FAILED: {msg}", flush=True)
    sys.exit(1)


def http(method, url, token=None, body=None, headers=None, form=None, ok=(200, 201, 204)):
    h = dict(headers or {})
    data = None
    if token:
        h["Authorization"] = f"Bearer {token}"
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        h["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        if e.code in ok:
            return e.code, {}
        return e.code, {"_error": raw[:600]}


def wait(url, what, tries=60):
    for _ in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=5) as r:
                if r.status == 200:
                    return
        except Exception:  # noqa: BLE001 - retried, and the final failure is reported below
            pass
        time.sleep(5)
    die(f"{what} not ready at {url}")


def token():
    code, body = http("POST", f"{POLARIS}/api/catalog/v1/oauth/tokens", form={
        "grant_type": "client_credentials", "client_id": CLIENT_ID, "client_secret": CLIENT_SECRET,
        "scope": "PRINCIPAL_ROLE:ALL"})
    if code != 200 or "access_token" not in body:
        die(f"Polaris token: HTTP {code} {body.get('_error', '')}")
    return body["access_token"]


# Names the trial must never act on (the chart's render refuses them too; this is the second line of defence).
RESERVED_CATALOGS = {"lakehouse", *[c for c in os.environ.get("RESERVED_CATALOGS", "").split(",") if c]}
RESERVED_BUCKETS = {"lakehouse", *[b for b in os.environ.get("RESERVED_BUCKETS", "").split(",") if b]}


def assert_isolated():
    """Refuse to run against anything but the trial: own catalog name, own bucket, SeaweedFS endpoint (never MinIO)."""
    if CATALOG in RESERVED_CATALOGS:
        die(f"TRIAL_CATALOG={CATALOG} is a live catalog name; refusing")
    if BUCKET in RESERVED_BUCKETS:
        die(f"TRIAL_BUCKET={BUCKET} is a live bucket name; refusing")
    host = urllib.parse.urlparse(S3).hostname or ""
    if host.split(".")[0] == "minio":
        die(f"S3_ENDPOINT={S3} is the MinIO Service; the trial only talks to SeaweedFS")


def verify_catalog(tok):
    """The catalog must exist AND point at SeaweedFS for S3 and STS, inside the trial bucket. Called before any write,
    grant, purge or delete; a pre-existing catalog is never reused without it. Returns False when it does not exist."""
    code, cat = http("GET", f"{POLARIS}/api/management/v1/catalogs/{CATALOG}", tok, ok=(200,))
    if code == 404:
        return False
    if code != 200:
        die(f"read catalog {CATALOG}: HTTP {code} {cat.get('_error', '')}")
    sci = cat.get("storageConfigInfo") or {}
    props = cat.get("properties") or {}
    wrong = {k: sci.get(k) for k in ("endpoint", "endpointInternal", "stsEndpoint") if sci.get(k) != S3}
    if sci.get("storageType") != "S3":
        wrong["storageType"] = sci.get("storageType")
    if not str(props.get("default-base-location", "")).startswith(f"s3://{BUCKET}/"):
        wrong["default-base-location"] = props.get("default-base-location")
    bad_locations = [loc for loc in sci.get("allowedLocations") or [] if not str(loc).startswith(f"s3://{BUCKET}/")]
    if bad_locations:
        wrong["allowedLocations"] = bad_locations
    if wrong:
        die(f"catalog {CATALOG} does not point only at the trial store ({S3}, s3://{BUCKET}/): {wrong}; refusing to touch it")
    evidence("trial_catalog_verified", f"{CATALOG}: endpoint, endpointInternal and stsEndpoint = {S3}, locations under s3://{BUCKET}/")
    return True


def s3_static():
    return boto3.client("s3", endpoint_url=S3, config=CFG)


def catalog_client():
    from pyiceberg.catalog.rest import RestCatalog
    return RestCatalog(CATALOG, **{
        "uri": f"{POLARIS}/api/catalog",
        "warehouse": CATALOG,
        "credential": f"{CLIENT_ID}:{CLIENT_SECRET}",
        "oauth2-server-uri": f"{POLARIS}/api/catalog/v1/oauth/tokens",
        "scope": "PRINCIPAL_ROLE:ALL",
        # Ask Polaris to vend credentials (STS AssumeRole against SeaweedFS) instead of using any static key.
        "header.X-Iceberg-Access-Delegation": "vended-credentials",
        "s3.endpoint": S3,
        "s3.path-style-access": "true",
        "s3.region": REGION,
    })


def setup():
    assert_isolated()
    wait(f"{S3}/healthz", "SeaweedFS")
    wait(f"{POLARIS_MGMT}/q/health/ready", "Polaris")
    # A pre-existing catalog is verified BEFORE anything is written anywhere.
    tok = token()
    existing = verify_catalog(tok)
    s3 = s3_static()
    try:
        s3.head_bucket(Bucket=BUCKET)
    except ClientError:
        s3.create_bucket(Bucket=BUCKET)
    evidence("trial_bucket", f"{BUCKET} on {S3}")

    if existing:
        evidence("trial_catalog", f"{CATALOG} exists (kept from an earlier run, verified above)")
    else:
        storage = {
            "storageType": "S3",
            "roleArn": ROLE_ARN,
            "allowedLocations": [BASE, f"{BASE}/*"],
            "region": REGION,
            # Polaris 1.1.0 AwsStorageConfigInfo: clients see `endpoint`; the server uses endpointInternal for S3 and
            # stsEndpoint for AssumeRole. All three are SeaweedFS.
            "endpoint": S3,
            "endpointInternal": S3,
            "stsEndpoint": S3,
            "pathStyleAccess": True,
        }
        body = {"catalog": {"name": CATALOG, "type": "INTERNAL", "properties": {
            "default-base-location": BASE,
            "s3.endpoint": S3, "s3.path-style-access": "true", "s3.region": REGION,
            "table-default.s3.endpoint": S3, "table-default.s3.path-style-access": "true", "table-default.s3.region": REGION,
            # DROP TABLE ... PURGE in the cleanup step (Polaris refuses purge unless the catalog allows it).
            "polaris.config.drop-with-purge.enabled": "true",
        }, "storageConfigInfo": storage}}
        code, resp = http("POST", f"{POLARIS}/api/management/v1/catalogs", tok, body)
        if code not in (200, 201):
            die(f"create trial catalog: HTTP {code} {resp.get('_error', '')}")
        evidence("trial_catalog", f"{CATALOG} created (storage + STS endpoint {S3}, role {ROLE_ARN}, no static keys)")
        if not verify_catalog(token()):
            die(f"catalog {CATALOG} is missing right after it was created")

    # The root principal administers the catalog (service_admin -> catalog_admin) but may not read or write table data
    # with delegated credentials until the catalog role holds a content privilege. Grant it on the TRIAL catalog only,
    # the way polaris-purge.yaml does for its own catalog (management API).
    # Polaris 1.1.0 answers a repeated PUT of an existing grant with HTTP 500 (duplicate grant_records_pkey) instead of
    # a no-op, so a rerun against a catalog kept from an earlier run reads the grants first and only adds a missing one.
    grants_url = f"{POLARIS}/api/management/v1/catalogs/{CATALOG}/catalog-roles/catalog_admin/grants"
    tok = token()
    code, listed = http("GET", grants_url, tok)
    if code != 200:
        die(f"list grants of {CATALOG}.catalog_admin: HTTP {code} {listed.get('_error', '')}")
    held = {(g.get("type"), g.get("privilege")) for g in listed.get("grants", [])}
    if ("catalog", "CATALOG_MANAGE_CONTENT") in held:
        evidence("trial_catalog_grant", f"CATALOG_MANAGE_CONTENT already held by {CATALOG}.catalog_admin (earlier run)")
    else:
        code, resp = http("PUT", grants_url, tok, {"grant": {"type": "catalog", "privilege": "CATALOG_MANAGE_CONTENT"}})
        if code not in (200, 201, 204):
            die(f"grant CATALOG_MANAGE_CONTENT on {CATALOG}: HTTP {code} {resp.get('_error', '')}")
        evidence("trial_catalog_grant", f"CATALOG_MANAGE_CONTENT -> {CATALOG}.catalog_admin")

    cat = catalog_client()
    try:
        cat.create_namespace(NAMESPACE)
    except Exception as e:  # noqa: BLE001 - an existing namespace is fine; anything else fails below on use
        if "AlreadyExists" not in type(e).__name__:
            die(f"create namespace {NAMESPACE}: {type(e).__name__}: {e}")
    import pyarrow as pa
    schema = pa.schema([("id", pa.int64()), ("note", pa.string())])
    ident = f"{NAMESPACE}.sts_probe"
    # Polaris writes this table's metadata.json with its OWN FileIO: on a catalog without static keys that write is
    # only possible with credentials from STS AssumeRole against SeaweedFS.
    # A catalog kept from an earlier run may still hold the probe (that run stopped before cleanup): purge it first so
    # the create below proves the STS write again instead of failing with TableAlreadyExists.
    if cat.table_exists(ident):
        cat.purge_table(ident)
        evidence("polaris_probe_reset", f"{ident} left by an earlier run was purged")
    tbl = cat.create_table(ident, schema=schema)
    evidence("polaris_create_table", f"{ident} at {tbl.location()} (metadata written by Polaris via STS)")

    tok = token()
    code, load = http("GET", f"{POLARIS}/api/catalog/v1/{CATALOG}/namespaces/{NAMESPACE}/tables/sts_probe", tok,
                      headers={"X-Iceberg-Access-Delegation": "vended-credentials"}, ok=(200,))
    if code != 200:
        die(f"loadTable with vended credentials: HTTP {code} {load.get('_error', '')}")
    conf = dict(load.get("config") or {})
    for sc in load.get("storage-credentials") or []:
        conf.update(sc.get("config") or {})
    ak, sk, st = conf.get("s3.access-key-id"), conf.get("s3.secret-access-key"), conf.get("s3.session-token")
    if not (ak and sk and st):
        die("Polaris returned no vended credentials (s3.access-key-id / s3.secret-access-key / s3.session-token)")
    if ak == STATIC_KEY:
        die("the vended access key equals the static key: no STS happened")
    evidence("sts_vended", f"temporary credentials received (session token {len(st)} chars, expires {conf.get('s3.session-token-expires-at-ms', '?')})")
    tmp = boto3.client("s3", endpoint_url=S3, config=CFG, aws_access_key_id=ak, aws_secret_access_key=sk, aws_session_token=st)
    loc = tbl.location().replace(f"s3://{BUCKET}/", "")
    tmp.put_object(Bucket=BUCKET, Key=f"{loc}/data/sts-probe.txt", Body=b"written with vended credentials")
    if tmp.get_object(Bucket=BUCKET, Key=f"{loc}/data/sts-probe.txt")["Body"].read() != b"written with vended credentials":
        die("read-back with vended credentials returned different bytes")
    evidence("sts_inside_location", "PUT+GET inside the table location with vended credentials: OK")
    try:
        tmp.put_object(Bucket=BUCKET, Key="outside-the-table.txt", Body=b"must be refused")
        die("vended credentials could write OUTSIDE the table location: credential sub-scoping is not enforced")
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        if code not in ("AccessDenied", "403"):
            die(f"write outside the table location failed with {code}, expected AccessDenied")
    evidence("sts_outside_location", "PUT outside the table location with vended credentials: AccessDenied (sub-scoping enforced)")
    tmp.delete_object(Bucket=BUCKET, Key=f"{loc}/data/sts-probe.txt")
    print("TRIAL setup: Polaris 1.1.0 STS AssumeRole against SeaweedFS PROVEN", flush=True)


def pyiceberg_writes():
    import pyarrow as pa
    assert_isolated()
    if not verify_catalog(token()):
        die(f"catalog {CATALOG} does not exist: run the setup step first")
    cat = catalog_client()
    schema = pa.schema([("id", pa.int64()), ("amount", pa.float64()), ("payload", pa.string())])
    ident = f"{NAMESPACE}.pyiceberg_events"
    try:
        cat.drop_table(ident)
    except Exception:  # noqa: BLE001 - the table usually does not exist; a real problem fails on create below
        pass
    tbl = cat.create_table(ident, schema=schema)
    io_props = getattr(tbl.io, "properties", {}) or {}
    if not io_props.get("s3.session-token"):
        die("pyiceberg got no vended session token for the table FileIO")
    evidence("pyiceberg_vended", "the table FileIO uses Polaris-vended STS credentials")

    def batch(start):
        ids = pa.array(range(start, start + ROWS), pa.int64())
        amounts = pa.array([float(i % 9973) / 7.0 for i in range(start, start + ROWS)], pa.float64())
        # Incompressible payload so the Parquet files are large enough for multipart uploads.
        payload = pa.array([os.urandom(12).hex() for _ in range(ROWS)], pa.string())
        return pa.Table.from_arrays([ids, amounts, payload], schema=schema)

    t0 = time.time()
    tbl.append(batch(0))
    tbl.append(batch(ROWS))
    tbl = cat.load_table(ident)
    files = list(tbl.inspect.files().to_pylist()) if hasattr(tbl, "inspect") else []
    size = sum(f.get("file_size_in_bytes", 0) for f in files)
    evidence("pyiceberg_append", f"2 appends x {ROWS} rows in {time.time() - t0:.1f}s, {len(files)} data files, {size} bytes")
    n = tbl.scan(selected_fields=("id",)).to_arrow().num_rows
    evidence("pyiceberg_rowcount", n)
    if n != 2 * ROWS:
        die(f"pyiceberg read back {n} rows, wrote {2 * ROWS}")
    snaps = len(tbl.metadata.snapshots)
    evidence("pyiceberg_snapshots", snaps)

    expected = open(TRINO_COUNT_FILE).read().strip() if os.path.exists(TRINO_COUNT_FILE) else ""
    if expected:
        trino_tbl = cat.load_table(f"{NAMESPACE}.lineitem")
        m = trino_tbl.scan(selected_fields=("orderkey",)).to_arrow().num_rows
        evidence("cross_engine_rowcount", f"pyiceberg reads the Trino-written table: {m} rows (Trino counted {expected})")
        if str(m) != expected:
            die(f"cross-engine count mismatch: pyiceberg {m}, Trino {expected}")
    print("TRIAL pyiceberg: Iceberg writes (multipart) + reads + row counts PROVEN", flush=True)


def cleanup():
    assert_isolated()
    s3 = s3_static()
    if verify_catalog(token()):
        cat = catalog_client()
        for ns in cat.list_namespaces():
            for ident in cat.list_tables(ns):
                cat.purge_table(ident)
                evidence("dropped_with_purge", ".".join(ident))
            cat.drop_namespace(ns)
        code, resp = http("DELETE", f"{POLARIS}/api/management/v1/catalogs/{CATALOG}", token())
        if code not in (200, 204):
            die(f"delete trial catalog: HTTP {code} {resp.get('_error', '')}")
        evidence("trial_catalog", f"{CATALOG} deleted")
    deleted = 0
    try:
        for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
            objs = [{"Key": o["Key"]} for o in page.get("Contents", [])]
            if objs:
                s3.delete_objects(Bucket=BUCKET, Delete={"Objects": objs, "Quiet": True})
                deleted += len(objs)
        evidence("trial_bucket_objects_deleted", deleted)
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") != "NoSuchBucket":
            raise
    print("TRIAL cleanup: done (run the vacuum step of scripts/ops/seaweedfs-trial.sh to reclaim the space)", flush=True)


{"setup": setup, "pyiceberg": pyiceberg_writes, "cleanup": cleanup}[MODE]()
