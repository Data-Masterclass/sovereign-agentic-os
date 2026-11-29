# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# HETZNER-DEV — the Hetzner Cloud dev environment of the Sovereign Agentic OS (docs/ops/install-hetzner.md
# "Hetzner dev"). Its own OpenTofu root, so its state can never be another environment's.
#
#   - Separate root module. Nothing here references deploy/envs/dev (STACKIT dev) or deploy/terraform
#     (STACKIT production); the Hetzner production server is ordered by hand in Hetzner Robot and is not
#     managed by OpenTofu at all.
#   - LOCAL STATE OUTSIDE THE REPOSITORY, like the other private files: the backend path is given at
#     init time (a backend block cannot expand ~):
#       tofu -chdir=deploy/envs/hetzner-dev init -backend-config="path=$HOME/.sovereign-os-secrets/tofu/hetzner-dev.tfstate"
#     The state holds no API token (the provider reads it from HCLOUD_TOKEN or a file), but it names the
#     server and its IP: keep it private. *.tfstate is gitignored here too, in case init ran without the flag.
#   - Apply ONLY with -target (docs/ops/install-hetzner.md "Hetzner dev: create"). Never a plain apply.
terraform {
  required_version = ">= 1.6.0"

  required_providers {
    hcloud = {
      source = "hetznercloud/hcloud"
      # v1.70.2 (2026-10-26) is the newest release; the lock file pins the exact build and its hashes.
      version = "~> 1.70"
    }
  }

  backend "local" {}
}

# The API token: HCLOUD_TOKEN in the environment (the provider's own variable), or the file named by
# var.hcloud_token_file. It is never a variable VALUE, so it can never land in a tfvars file or in git.
provider "hcloud" {
  token = var.hcloud_token_file == "" ? null : trimspace(file(pathexpand(var.hcloud_token_file)))
}
