#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# FEATURE:    S3 conformance test for the bundled object store (MinIO -> SeaweedFS, design
#             docs/superpowers/specs/2026-11-27-minio-to-seaweedfs-design.md, "Compensating controls").
# USER STORY: As an operator I want CI to fail when an object-store upgrade breaks one of the S3 operations
#             an OS component relies on, before that build ever reaches a cluster.
# ARCHITECTURE:
#   - Covers EXACTLY the operations the consumers in the spec's §2 inventory use, one check per consumer need,
#     each tagged with who needs it. Nothing else: a feature no consumer uses is not tested here.
#   - Plain boto3/botocore (Apache-2.0), the client library the data-runner and pg-dump paths already use. The
#     os-ui `UNSIGNED-PAYLOAD` PUT is signed with botocore's own SigV4 signer (payload hashing switched off),
#     not with a hand-written signer.
#   - Runs against any S3 endpoint: CI points it at the pinned SeaweedFS container started with the chart's own
#     rendered arguments and IAM config (tests/object-store/run-conformance.sh); the dev trial runs it in-cluster
#     (helm test seaweedfs-trial). Writes only under a unique prefix of S3_BUCKET and deletes what it wrote.
#   - Env: S3_ENDPOINT, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, S3_BUCKET (created when missing),
#     S3_REGION (default us-east-1), STS_ROLE_ARN (the role Polaris assumes; its policy must allow S3_BUCKET),
#     STS_DENIED_BUCKET (optional: a bucket the role must NOT reach; created with the static key when missing and
#     removed again, so the check sees AccessDenied and nothing else).
#   - Exit 0 when every check passes, 1 otherwise. Prints one line per check, never a credential.
import hashlib
import json
import os
import sys
import time
import urllib.request
import uuid

import boto3
from botocore.auth import S3SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.config import Config
from botocore.exceptions import ClientError

ENDPOINT = os.environ["S3_ENDPOINT"]
REGION = os.environ.get("S3_REGION", "us-east-1")
BUCKET = os.environ["S3_BUCKET"]
ROLE_ARN = os.environ.get("STS_ROLE_ARN", "")
DENIED_BUCKET = os.environ.get("STS_DENIED_BUCKET", "")
RUN = f"conformance/{time.strftime('%Y%m%dT%H%M%S')}-{uuid.uuid4().hex[:8]}"
MiB = 1024 * 1024

# Path-style, as every consumer configures it (Trino s3.path-style-access, Langfuse forcePathStyle, os-ui).
CFG = Config(region_name=REGION, s3={"addressing_style": "path"}, retries={"max_attempts": 2, "mode": "standard"},
             signature_version="s3v4")
session = boto3.session.Session()
s3 = session.client("s3", endpoint_url=ENDPOINT, config=CFG)

results = []


def check(name, consumers):
    def wrap(fn):
        try:
            fn()
            results.append((True, name, consumers, ""))
            print(f"PASS  {name}  [{consumers}]", flush=True)
        except Exception as e:  # noqa: BLE001 - every failure is reported, none is swallowed
            msg = f"{type(e).__name__}: {e}"
            results.append((False, name, consumers, msg))
            print(f"FAIL  {name}  [{consumers}]  {msg}", flush=True)
        return fn
    return wrap


def k(name):
    return f"{RUN}/{name}"


def body(n, seed=b"x"):
    h = hashlib.sha256(seed).digest()
    return (h * (n // len(h) + 1))[:n]


def expect_code(fn, *codes):
    try:
        fn()
    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        status = str(e.response.get("ResponseMetadata", {}).get("HTTPStatusCode", ""))
        if code in codes or status in codes:
            return
        raise AssertionError(f"expected {codes}, got {code}/{status}") from e
    raise AssertionError(f"expected {codes}, the call succeeded")


@check("CreateBucket + HeadBucket + ListBuckets", "bucket-init (aws s3 mb / s3 ls)")
def _():
    try:
        s3.head_bucket(Bucket=BUCKET)
    except ClientError:
        s3.create_bucket(Bucket=BUCKET)
    s3.head_bucket(Bucket=BUCKET)
    names = [b["Name"] for b in s3.list_buckets()["Buckets"]]
    assert BUCKET in names, f"{BUCKET} not in ListBuckets"


@check("HeadBucket on a missing bucket is 404", "bucket-init (decides whether to create)")
def _():
    expect_code(lambda: s3.head_bucket(Bucket=f"missing-{uuid.uuid4().hex[:12]}"), "404", "NoSuchBucket", "NotFound")


@check("PutObject + GetObject + HeadObject", "all consumers")
def _():
    data = body(70_000)
    s3.put_object(Bucket=BUCKET, Key=k("plain.bin"), Body=data, ContentType="application/octet-stream")
    got = s3.get_object(Bucket=BUCKET, Key=k("plain.bin"))["Body"].read()
    assert got == data, "GET returned different bytes"
    head = s3.head_object(Bucket=BUCKET, Key=k("plain.bin"))
    assert head["ContentLength"] == len(data), f"HEAD length {head['ContentLength']}"
    assert head["ETag"].strip('"') == hashlib.md5(data).hexdigest(), "single-part ETag is not the MD5"


@check("GetObject on a missing key is NoSuchKey", "os-ui, data-runner, Iceberg readers")
def _():
    expect_code(lambda: s3.get_object(Bucket=BUCKET, Key=k("absent")), "NoSuchKey", "404")


@check("ranged GetObject", "Trino (Parquet footer / column chunks), pyarrow")
def _():
    data = body(1 * MiB, b"range")
    s3.put_object(Bucket=BUCKET, Key=k("range.bin"), Body=data)
    part = s3.get_object(Bucket=BUCKET, Key=k("range.bin"), Range="bytes=1000-1999")["Body"].read()
    assert part == data[1000:2000], "range 1000-1999 wrong"
    tail = s3.get_object(Bucket=BUCKET, Key=k("range.bin"), Range="bytes=-8")["Body"].read()
    assert tail == data[-8:], "suffix range wrong"


@check("PutObject with UNSIGNED-PAYLOAD (botocore SigV4, payload hash off)", "os-ui (Data uploads, Files, OKF freeze)")
def _():
    class UnsignedPayloadAuth(S3SigV4Auth):
        def _should_sha256_sign_payload(self, request):  # botocore's documented switch point
            return False

    creds = session.get_credentials().get_frozen_credentials()
    data = body(200_000, b"unsigned")
    url = f"{ENDPOINT.rstrip('/')}/{BUCKET}/{k('unsigned.bin')}"
    req = AWSRequest(method="PUT", url=url, data=data, headers={"Content-Type": "application/octet-stream"})
    UnsignedPayloadAuth(creds, "s3", REGION).add_auth(req)
    assert req.headers["X-Amz-Content-SHA256"] == "UNSIGNED-PAYLOAD"
    prepared = req.prepare()
    r = urllib.request.Request(prepared.url, data=data, method="PUT", headers=dict(prepared.headers))
    with urllib.request.urlopen(r, timeout=30) as resp:
        assert resp.status == 200, f"status {resp.status}"
    assert s3.get_object(Bucket=BUCKET, Key=k("unsigned.bin"))["Body"].read() == data


@check("PutObject with flexible checksums CRC32 / SHA1 / SHA256", "pg-dump (aws-cli 2.31 default CRC), Langfuse media")
def _():
    for algo in ("CRC32", "SHA1", "SHA256"):
        data = body(300_000, algo.encode())
        s3.put_object(Bucket=BUCKET, Key=k(f"cksum-{algo}.bin"), Body=data, ChecksumAlgorithm=algo)
        assert s3.get_object(Bucket=BUCKET, Key=k(f"cksum-{algo}.bin"))["Body"].read() == data, algo


@check("ListObjectsV2: prefix, delimiter, pagination", "Trino remove_orphan_files, pg-dump retention, Langfuse, aws s3 ls")
def _():
    for i in range(7):
        s3.put_object(Bucket=BUCKET, Key=k(f"list/a/{i:02d}.txt"), Body=b"x")
    s3.put_object(Bucket=BUCKET, Key=k("list/b/one.txt"), Body=b"x")
    r = s3.list_objects_v2(Bucket=BUCKET, Prefix=k("list/"), Delimiter="/")
    prefixes = sorted(p["Prefix"] for p in r.get("CommonPrefixes", []))
    assert prefixes == [k("list/a/"), k("list/b/")], f"common prefixes {prefixes}"
    keys, token = [], None
    while True:
        kw = {"Bucket": BUCKET, "Prefix": k("list/a/"), "MaxKeys": 3}
        if token:
            kw["ContinuationToken"] = token
        page = s3.list_objects_v2(**kw)
        keys += [o["Key"] for o in page.get("Contents", [])]
        assert all("LastModified" in o for o in page.get("Contents", [])), "LastModified missing (pg-dump retention)"
        if not page.get("IsTruncated"):
            break
        token = page["NextContinuationToken"]
    assert keys == [k(f"list/a/{i:02d}.txt") for i in range(7)], f"paginated keys {keys}"


@check("CopyObject", "aws s3 cp between prefixes, migration tooling")
def _():
    s3.copy_object(Bucket=BUCKET, Key=k("copy.bin"), CopySource={"Bucket": BUCKET, "Key": k("plain.bin")})
    assert s3.get_object(Bucket=BUCKET, Key=k("copy.bin"))["Body"].read() == body(70_000)


@check("multipart: create, upload parts, list parts, complete", "Trino large data files, pyarrow, Langfuse exports, aws-cli > 8 MB")
def _():
    p1, p2 = body(5 * MiB, b"p1"), body(3 * MiB + 17, b"p2")
    mpu = s3.create_multipart_upload(Bucket=BUCKET, Key=k("mpu.bin"))
    uid = mpu["UploadId"]
    e1 = s3.upload_part(Bucket=BUCKET, Key=k("mpu.bin"), UploadId=uid, PartNumber=1, Body=p1)["ETag"]
    e2 = s3.upload_part(Bucket=BUCKET, Key=k("mpu.bin"), UploadId=uid, PartNumber=2, Body=p2)["ETag"]
    parts = s3.list_parts(Bucket=BUCKET, Key=k("mpu.bin"), UploadId=uid)["Parts"]
    assert [p["PartNumber"] for p in parts] == [1, 2], f"ListParts {parts}"
    s3.complete_multipart_upload(Bucket=BUCKET, Key=k("mpu.bin"), UploadId=uid,
                                 MultipartUpload={"Parts": [{"PartNumber": 1, "ETag": e1}, {"PartNumber": 2, "ETag": e2}]})
    got = s3.get_object(Bucket=BUCKET, Key=k("mpu.bin"))["Body"].read()
    assert hashlib.sha256(got).digest() == hashlib.sha256(p1 + p2).digest(), "multipart object bytes differ"
    assert s3.head_object(Bucket=BUCKET, Key=k("mpu.bin"))["ETag"].strip('"').endswith("-2"), "multipart ETag suffix"


@check("multipart: abort + ListMultipartUploads", "Trino / aws-cli failure path")
def _():
    uid = s3.create_multipart_upload(Bucket=BUCKET, Key=k("aborted.bin"))["UploadId"]
    s3.upload_part(Bucket=BUCKET, Key=k("aborted.bin"), UploadId=uid, PartNumber=1, Body=body(5 * MiB))
    listed = [u["UploadId"] for u in s3.list_multipart_uploads(Bucket=BUCKET, Prefix=k("aborted")).get("Uploads", [])]
    assert uid in listed, "in-progress upload not listed"
    s3.abort_multipart_upload(Bucket=BUCKET, Key=k("aborted.bin"), UploadId=uid)
    expect_code(lambda: s3.head_object(Bucket=BUCKET, Key=k("aborted.bin")), "404", "NoSuchKey", "NotFound")


@check("managed parallel multipart transfer (16 MiB parts, 4 threads)", "Trino native S3, @aws-sdk/lib-storage, pyarrow")
def _():
    from boto3.s3.transfer import TransferConfig
    import io
    data = body(40 * MiB, b"parallel")
    tc = TransferConfig(multipart_threshold=8 * MiB, multipart_chunksize=16 * MiB, max_concurrency=4)
    s3.upload_fileobj(io.BytesIO(data), BUCKET, k("parallel.bin"), Config=tc)
    out = io.BytesIO()
    s3.download_fileobj(BUCKET, k("parallel.bin"), out, Config=tc)
    assert hashlib.sha256(out.getvalue()).digest() == hashlib.sha256(data).digest(), "parallel transfer bytes differ"


@check("presigned GET and presigned PUT", "Langfuse (export download, media upload)")
def _():
    data = body(12_345, b"presigned")
    put_url = s3.generate_presigned_url("put_object", Params={"Bucket": BUCKET, "Key": k("presigned.bin")}, ExpiresIn=300)
    with urllib.request.urlopen(urllib.request.Request(put_url, data=data, method="PUT"), timeout=30) as r:
        assert r.status == 200, f"presigned PUT {r.status}"
    get_url = s3.generate_presigned_url("get_object", Params={"Bucket": BUCKET, "Key": k("presigned.bin")}, ExpiresIn=300)
    with urllib.request.urlopen(get_url, timeout=30) as r:
        assert r.read() == data, "presigned GET bytes differ"


@check("DeleteObject + DeleteObjects (batch, quiet)", "Trino expire_snapshots / DROP purge, os-ui delete, pg-dump retention")
def _():
    s3.delete_object(Bucket=BUCKET, Key=k("copy.bin"))
    expect_code(lambda: s3.head_object(Bucket=BUCKET, Key=k("copy.bin")), "404", "NoSuchKey", "NotFound")
    keys = [k(f"list/a/{i:02d}.txt") for i in range(7)]
    r = s3.delete_objects(Bucket=BUCKET, Delete={"Objects": [{"Key": x} for x in keys], "Quiet": True})
    assert not r.get("Errors"), f"batch delete errors {r.get('Errors')}"
    left = s3.list_objects_v2(Bucket=BUCKET, Prefix=k("list/a/")).get("KeyCount", 0)
    assert left == 0, f"{left} keys left after DeleteObjects"


if ROLE_ARN:
    sts = session.client("sts", endpoint_url=ENDPOINT, config=Config(region_name=REGION, signature_version="v4"))
    scoped = f"{RUN}/sts"

    @check("STS AssumeRole with a session policy, then use the temporary credentials", "Polaris credential vending")
    def _():
        policy = {"Version": "2012-10-17", "Statement": [
            {"Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
             "Resource": [f"arn:aws:s3:::{BUCKET}/{scoped}/*"]},
            {"Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": [f"arn:aws:s3:::{BUCKET}"],
             "Condition": {"StringLike": {"s3:prefix": [f"{scoped}/*"]}}}]}
        c = sts.assume_role(RoleArn=ROLE_ARN, RoleSessionName="conformance", DurationSeconds=900,
                            Policy=json.dumps(policy))["Credentials"]
        assert c["SessionToken"], "no session token"
        assert c["AccessKeyId"] != session.get_credentials().access_key, "temporary key equals the static key"
        tmp = boto3.client("s3", endpoint_url=ENDPOINT, config=CFG, aws_access_key_id=c["AccessKeyId"],
                           aws_secret_access_key=c["SecretAccessKey"], aws_session_token=c["SessionToken"])
        tmp.put_object(Bucket=BUCKET, Key=f"{scoped}/ok.bin", Body=b"vended")
        assert tmp.get_object(Bucket=BUCKET, Key=f"{scoped}/ok.bin")["Body"].read() == b"vended"
        listed = tmp.list_objects_v2(Bucket=BUCKET, Prefix=f"{scoped}/").get("KeyCount", 0)
        assert listed == 1, f"scoped list returned {listed}"
        # Credential sub-scoping is the point of vending: outside the session policy must be refused.
        expect_code(lambda: tmp.put_object(Bucket=BUCKET, Key=f"{RUN}/outside.bin", Body=b"no"), "AccessDenied")
        if DENIED_BUCKET:
            # The bucket exists (created with the static key), so only an authorisation refusal counts — never a
            # NoSuchBucket that would pass without the role's policy being evaluated at all.
            created = False
            try:
                s3.head_bucket(Bucket=DENIED_BUCKET)
            except ClientError:
                s3.create_bucket(Bucket=DENIED_BUCKET)
                created = True
            try:
                expect_code(lambda: tmp.put_object(Bucket=DENIED_BUCKET, Key=f"{RUN}/x.bin", Body=b"no"), "AccessDenied")
            finally:
                if created:
                    s3.delete_bucket(Bucket=DENIED_BUCKET)
        tmp.delete_object(Bucket=BUCKET, Key=f"{scoped}/ok.bin")

    @check("STS AssumeRole of an unknown role is refused", "Polaris credential vending (misconfiguration surfaces)")
    def _():
        expect_code(lambda: sts.assume_role(RoleArn="arn:aws:iam::000000000000:role/does-not-exist",
                                            RoleSessionName="conformance"), "AccessDenied", "403", "InvalidParameterValue",
                    "NoSuchEntity", "400", "404")
else:
    print("SKIP  STS checks: STS_ROLE_ARN is not set", flush=True)


def cleanup():
    token = None
    while True:
        kw = {"Bucket": BUCKET, "Prefix": f"{RUN}/"}
        if token:
            kw["ContinuationToken"] = token
        page = s3.list_objects_v2(**kw)
        objs = [{"Key": o["Key"]} for o in page.get("Contents", [])]
        if objs:
            s3.delete_objects(Bucket=BUCKET, Delete={"Objects": objs, "Quiet": True})
        if not page.get("IsTruncated"):
            break
        token = page["NextContinuationToken"]


cleanup()
failed = [r for r in results if not r[0]]
print(f"s3-conformance: {len(results) - len(failed)}/{len(results)} checks passed against {ENDPOINT} (prefix {RUN})")
sys.exit(1 if failed else 0)
