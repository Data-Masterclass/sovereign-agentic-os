# Written offer for corresponding source — copyleft components

The Sovereign Agentic OS bundles a few copyleft-licensed components, each **unmodified** and each
under a reviewed exception allowed by `licenses/policy.json` (`licenses/exceptions.json`,
`licenses/exceptions.images.json`): git as a separate program (GPL-2.0-only), and weak-copyleft
libraries inside the LiteLLM gateway, App Builder and SeaweedFS images (LGPL-3.0, MPL-2.0). None of
them is linked into or derived from Borek Data Ventures UG's own Apache-2.0 code. This file records the
exact upstream source of each so the "corresponding source" is locatable, and constitutes a written
offer to provide that source for the air-gapped image bundle.

We redistribute it **unmodified** (the distribution package in our pinned images).
We make no changes to its source. Its corresponding source is the upstream
release identified below.

---

## git — GPL-2.0-only (separate program)

- Component: git (backup-tools, git-daemon and git-http images; `git bundle`/`fsck`, `git daemon`, `git-http-backend`)
- License: GPL-2.0-only (full text: `licenses/GPL-2.0.txt`)
- Distributed version: **2.47.3**, the unmodified Alpine package
- Upstream source repository: https://git.kernel.org/pub/scm/git/git.git (tag `v2.47.3`)
- Source tarball (corresponding source): https://mirrors.edge.kernel.org/pub/software/scm/git/git-2.47.3.tar.xz

git runs as its own process, invoked by the chart's jobs and containers; it is not linked into any Data Masterclass
code. The reviewed exception for it (condition `separate-program`) is in `licenses/exceptions.json`.

---

## litellm-oss image — psycopg (LGPL-3.0-only) and certifi / orjson / tqdm (MPL-2.0)

Shipped **unmodified** under a reviewed, written owner exception, signed off 2026-11-24, scoped to the
LiteLLM gateway image `ghcr.io/data-masterclass/sovereign-os/litellm-oss` only
(`licenses/exceptions.images.json`). They are separate Python packages, dynamically imported, not linked
into or derived from our code, and replaceable. How to replace psycopg is in the image's
`/usr/share/licenses/litellm-oss/THIRD_PARTY_NOTICES.md` (source: `images/extensions/litellm-oss/THIRD_PARTY_NOTICES.md`).
The full licence texts ship in the image under `/usr/share/licenses/litellm-oss/` (each package's own
files plus `texts/GPL-3.0.txt` and `texts/MPL-2.0.txt`).

| Package | Version | Licence | Corresponding source (PyPI sdist, sha256) |
|---|---|---|---|
| psycopg | 3.3.6 | LGPL-3.0-only | https://pypi.org/project/psycopg/3.3.6/ — `psycopg-3.3.6.tar.gz`, `c081f2250df751a943036e42db6df4571c66cd0aabe8291a7a506512b12007d2`; upstream https://github.com/psycopg/psycopg tag `3.3.6` |
| certifi | 2026.10.19 | MPL-2.0 | https://pypi.org/project/certifi/2026.10.19/ — `035c1e85572b141bf1c3a3eff0e33a8eb74917522f2559075ff8d2fea780a1ae` |
| orjson | 3.13.0 | MPL-2.0 AND (Apache-2.0 OR MIT) | https://pypi.org/project/orjson/3.13.0/ — `d1de5eb04485110c5da4c657e49168995d55e076b1ce60f1a042e254f4186c4f` |
| tqdm | 4.67.3 | MPL-2.0 AND MIT | https://pypi.org/project/tqdm/4.67.3/ — `7d825f03f89244ef73f1d4ce193cb1774a8179fd96f31d7e1dcde62092b960bb` |

The written offer below covers them like the components above.

---

## builder image — five MPL-2.0 Go modules linked by BuildKit and runc

Shipped **unmodified** under a narrow owner exception granted 2026-11-27, scoped to the App Builder image
`ghcr.io/data-masterclass/sovereign-os/builder` (`images/base/builder`) only (`licenses/exceptions.images.json`,
scope `builder`; enforced by `scripts/check-builder-sbom.mjs`). They are statically linked into the unmodified upstream
programs buildkitd/buildctl (`moby/buildkit` v0.35.1) and runc (`opencontainers/runc` v1.5.3), never into our code.
The image carries `/licenses/NOTICE`, `/licenses/MPL-2.0.txt` and each module's own licence files
(`/licenses/go/<module>@<version>/`). The versions are those pinned in the `go.mod`/`go.sum` and `vendor/modules.txt` of
`moby/buildkit` tag `v0.35.1` (commit `412cc86ad3c4252b82e929f9b1b1ad167376ded8`) and `opencontainers/runc` tag `v1.5.3`
(commit `46365c62967c76a765a5e347f48f0c7b3b571fe9`); the Dockerfile fails if `vendor/modules.txt` names another version.

| Module | Version | Licence | Corresponding source: Go module zip (go.sum `h1:`; sha256 of the zip) | Upstream tag |
|---|---|---|---|---|
| github.com/hashicorp/go-immutable-radix/v2 | v2.1.0 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-immutable-radix/v2/@v/v2.1.0.zip — `h1:CUW5RYIcysz+D3B+l1mDeXrQ7fUvGGCwJfdASSzbrfo=`; `60e7f581c8055e474b1ff5a9d88a68a9f755d0b3dc6d8e05fc0556b6e86de995` | https://github.com/hashicorp/go-immutable-radix/tree/v2.1.0 |
| github.com/hashicorp/go-retryablehttp | v0.7.8 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-retryablehttp/@v/v0.7.8.zip — `h1:ylXZWnqa7Lhqpk0L1P1LzDtGcCR0rPVUrx/c8Unxc48=`; `9e2c175e4af37cdfeba28ed89250ad1fd691eda0fab167fafa9928222646b71e` | https://github.com/hashicorp/go-retryablehttp/tree/v0.7.8 |
| github.com/hashicorp/go-cleanhttp | v0.5.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-cleanhttp/@v/v0.5.2.zip — `h1:035FKYIWjmULyFRBKPs8TBQoi0x6d9G4xc9neXJWAZQ=`; `e9f3dcfcb33172ba499b4f8e888169252d7f1e072082182124a6e2053523f7df` | https://github.com/hashicorp/go-cleanhttp/tree/v0.5.2 |
| github.com/hashicorp/golang-lru/v2 | v2.0.7 | MPL-2.0 AND BSD-3-Clause | https://proxy.golang.org/github.com/hashicorp/golang-lru/v2/@v/v2.0.7.zip — `h1:a+bsQ5rvGLjzHuww6tVxozPZFVghXaHOwFs4luLUK2k=`; `2eb92ff13970bccd460efae14255bfc03bb51474da0137e477a60f95561acc30` | https://github.com/hashicorp/golang-lru/tree/v2.0.7 |
| github.com/cyphar/filepath-securejoin | v0.7.0 | BSD-3-Clause AND MPL-2.0 | https://proxy.golang.org/github.com/cyphar/filepath-securejoin/@v/v0.7.0.zip — `h1:s0Y3ITPy6sQn5xt54DuYvTF8hu134ooYLUb58DX/HjE=`; `601684f1d3cfc8391cbaf7e5973b0485db6a5037426d9cccf47935ca0a4d65dd` | https://github.com/cyphar/filepath-securejoin/tree/v0.7.0 |

We modify none of these files. Should one ever be modified, the modified files must be published under MPL-2.0
(MPL-2.0 §3.1/§3.2), and this table must name where. The written offer below covers them like the components above.

---

## SeaweedFS image — seventeen MPL-2.0 Go modules linked into the upstream `weed` binary

Shipped **unmodified** under a narrow owner exception granted 2026-11-29 (MinIO -> SeaweedFS, decision 5), scoped to the
upstream image `chrislusf/seaweedfs:4.52@sha256:57877e32bb90073b37dc109b438ba66e84fd5ed9ced5f5c04f56444ef243ce59`
(`licenses/exceptions.images.json`, scope `seaweedfs`). They are statically linked into the unmodified upstream program
`/usr/bin/weed` (SeaweedFS tag `4.52`, commit `984eac6a790be89e2a11de175a7413e1e3e32dd3`, Apache-2.0), never into our code.
The versions are those in that tag's `go.mod`/`go.sum`. We do not rebuild the image; the binary and its sources are
upstream's (https://github.com/seaweedfs/seaweedfs/tree/984eac6a790be89e2a11de175a7413e1e3e32dd3).

| Module | Version | Licence | Corresponding source: Go module zip (go.sum `h1:`; sha256 of the zip) | Module page |
|---|---|---|---|---|
| github.com/hashicorp/raft | v1.8.0 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/raft/@v/v1.8.0.zip — `h1:YbfecBcuTar/LNFEDfVTpqu9Aw+MczTk7MYczvy+62k=`; `0bb7475d99760bafbde2d6eab196f8233cc1ec349faef5113511551fb5f594c8` | https://pkg.go.dev/github.com/hashicorp/raft@v1.8.0 |
| github.com/hashicorp/raft-boltdb/v2 | v2.4.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/raft-boltdb/v2/@v/v2.4.2.zip — `h1:r2RRgZ6ajT+VH8/9yC5mfoKAlt3KrYiUDhfbUSmaoTs=`; `8fb268b85dc58113da5c064fe000a4aa114448dd966ebfa7e2b83fc80a236bb6` | https://pkg.go.dev/github.com/hashicorp/raft-boltdb/v2@v2.4.2 |
| github.com/hashicorp/vault/api | v1.23.0 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/vault/api/@v/v1.23.0.zip — `h1:gXgluBsSECfRWTSW9niY2jwg2e9mMJc4WoHNv4g3h6A=`; `475fa3034ee78afd44ea82a1098424b172672bba26b10a3d8dd636cdefaa077b` | https://pkg.go.dev/github.com/hashicorp/vault/api@v1.23.0 |
| github.com/hashicorp/hcl | v1.0.1-vault-7 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/hcl/@v/v1.0.1-vault-7.zip — `h1:ag5OxFVy3QYTFTJODRzTKVZ6xvdfLLCA1cy/Y6xGI0I=`; `84fea514e70253c65e3caf90a8d9f366808bdfb4099914d1e6ab0d1fdba976b7` | https://pkg.go.dev/github.com/hashicorp/hcl@v1.0.1-vault-7 |
| github.com/hashicorp/golang-lru | v1.0.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/golang-lru/@v/v1.0.2.zip — `h1:dV3g9Z/unq5DpblPpw+Oqcv4dU/1omnb4Ok8iPY6p1c=`; `175d78ffe7391f3f6369cf58ddb87fc51016ba61f2de25bf4ea3962a0b4a0fac` | https://pkg.go.dev/github.com/hashicorp/golang-lru@v1.0.2 |
| github.com/hashicorp/golang-lru/v2 | v2.0.7 | MPL-2.0 AND BSD-3-Clause | https://proxy.golang.org/github.com/hashicorp/golang-lru/v2/@v/v2.0.7.zip — `h1:a+bsQ5rvGLjzHuww6tVxozPZFVghXaHOwFs4luLUK2k=`; `2eb92ff13970bccd460efae14255bfc03bb51474da0137e477a60f95561acc30` | https://pkg.go.dev/github.com/hashicorp/golang-lru/v2@v2.0.7 |
| github.com/hashicorp/go-retryablehttp | v0.7.8 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-retryablehttp/@v/v0.7.8.zip — `h1:ylXZWnqa7Lhqpk0L1P1LzDtGcCR0rPVUrx/c8Unxc48=`; `9e2c175e4af37cdfeba28ed89250ad1fd691eda0fab167fafa9928222646b71e` | https://pkg.go.dev/github.com/hashicorp/go-retryablehttp@v0.7.8 |
| github.com/hashicorp/go-cleanhttp | v0.5.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-cleanhttp/@v/v0.5.2.zip — `h1:035FKYIWjmULyFRBKPs8TBQoi0x6d9G4xc9neXJWAZQ=`; `e9f3dcfcb33172ba499b4f8e888169252d7f1e072082182124a6e2053523f7df` | https://pkg.go.dev/github.com/hashicorp/go-cleanhttp@v0.5.2 |
| github.com/hashicorp/go-multierror | v1.1.1 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-multierror/@v/v1.1.1.zip — `h1:H5DkEtf6CXdFp0N0Em5UCwQpXMWke8IA0+lD48awMYo=`; `972cd841ee51fdeac69c5a301e57f8ea27aebf15fddd7f621d5c240f28c3000c` | https://pkg.go.dev/github.com/hashicorp/go-multierror@v1.1.1 |
| github.com/hashicorp/errwrap | v1.1.0 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/errwrap/@v/v1.1.0.zip — `h1:OxrOeh75EUXMY8TBjag2fzXGZ40LB6IKw45YeGUDY2I=`; `209ae99bc039443e28e4d6bb66517d1756d9468b7578d31f1b63a28103d8e18c` | https://pkg.go.dev/github.com/hashicorp/errwrap@v1.1.0 |
| github.com/hashicorp/go-immutable-radix | v1.3.1 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-immutable-radix/@v/v1.3.1.zip — `h1:DKHmCUm2hRBK510BaiZlwvpD40f8bJFeZnpfm2KLowc=`; `47f3d79b57082d5db3f966547ad4de2a00544dfb362790fbf2cef1a161b4de3f` | https://pkg.go.dev/github.com/hashicorp/go-immutable-radix@v1.3.1 |
| github.com/hashicorp/go-rootcerts | v1.0.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-rootcerts/@v/v1.0.2.zip — `h1:jzhAVGtqPKbwpyCPELlgNWhE1znq+qwJtW5Oi2viEzc=`; `864a48e642e87a273fb5ef60bb3575bd74a7090510f93143163fa6700be31948` | https://pkg.go.dev/github.com/hashicorp/go-rootcerts@v1.0.2 |
| github.com/hashicorp/go-secure-stdlib/parseutil | v0.2.0 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-secure-stdlib/parseutil/@v/v0.2.0.zip — `h1:U+kC2dOhMFQctRfhK0gRctKAPTloZdMU5ZJxaesJ/VM=`; `715aecec5d925467704774d3ab4bd3c4eead5ddb525a4bceb06c6f1e697ddba8` | https://pkg.go.dev/github.com/hashicorp/go-secure-stdlib/parseutil@v0.2.0 |
| github.com/hashicorp/go-secure-stdlib/strutil | v0.1.2 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-secure-stdlib/strutil/@v/v0.1.2.zip — `h1:kes8mmyCpxJsI7FTwtzRqEy9CdjCtrXrXGuOpxEA7Ts=`; `8070c67bc97e15488b99b172ddb6631412dca0fcb8cea90e37fe55d95e1af00a` | https://pkg.go.dev/github.com/hashicorp/go-secure-stdlib/strutil@v0.1.2 |
| github.com/hashicorp/go-sockaddr | v1.0.7 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-sockaddr/@v/v1.0.7.zip — `h1:G+pTkSO01HpR5qCxg7lxfsFEZaG+C0VssTy/9dbT+Fw=`; `53ea8d77b68056fe7f40a53338aa73ed6ddca9558fe1156804070a060f1a930f` | https://pkg.go.dev/github.com/hashicorp/go-sockaddr@v1.0.7 |
| github.com/hashicorp/go-uuid | v1.0.3 | MPL-2.0 | https://proxy.golang.org/github.com/hashicorp/go-uuid/@v/v1.0.3.zip — `h1:2gKiV6YVmrJ1i2CKKa9obLvRieoRGviZFL26PcT/Co8=`; `5e9dc2bb3785d69a65d287a4b3fa7e9f583a127e41c6a2fd095ac862fed71dad` | https://pkg.go.dev/github.com/hashicorp/go-uuid@v1.0.3 |
| github.com/go-sql-driver/mysql | v1.10.1 | MPL-2.0 | https://proxy.golang.org/github.com/go-sql-driver/mysql/@v/v1.10.1.zip — `h1:arlSnNLq6a5yxGxV7qg9lF4j0C+KwD6NbQyKr9QL6ME=`; `540ca42579d19f7e548cda1a47f39cd26e1231577def50078ff9ab4c65b6dd7e` | https://pkg.go.dev/github.com/go-sql-driver/mysql@v1.10.1 |

We modify none of these files. Should one ever be modified, the modified files must be published under MPL-2.0
(MPL-2.0 §3.1/§3.2), and this table must name where. The written offer below covers them like the components above.

---

## Air-gapped image bundle

Per `stackit/packaging.md`, the air-gap bundle ships the SBOM (`sbom.cdx.json`),
`THIRD-PARTY-LICENSES.md`, and this `licenses/` directory alongside the mirrored
container images. For the copyleft components above, the bundle build SHOULD also
mirror the corresponding **source** tarballs (at the commits recorded here) next to
the images, or rely on this written offer, which is valid for any third party who
received the bundle: Borek Data Ventures UG will, on request, provide a copy of the
corresponding source for the exact versions shipped, for a charge no more than the
cost of physically performing the distribution.

Contact: alex@datamasterclass.com
