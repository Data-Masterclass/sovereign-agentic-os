# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# Inputs of hetzner-dev. No secrets: the API token comes from HCLOUD_TOKEN or a file (versions.tf).

variable "hcloud_token_file" {
  description = <<-EOT
    Path to a file holding the Hetzner Cloud API token of the DEV project (Read & Write), e.g.
    ~/.sovereign-os-secrets/hetzner/hcloud-token (mode 600). Empty = the provider reads HCLOUD_TOKEN from
    the environment. Hetzner Cloud tokens are per project, so a dev-project token cannot touch anything else.
  EOT
  type        = string
  default     = ""

  validation {
    condition     = !can(regex("prod", var.hcloud_token_file))
    error_message = "hcloud_token_file must name the DEV project's token (not a prod one)."
  }
}

variable "name_prefix" {
  description = "Prefix of every resource name. Must contain \"dev\"."
  type        = string
  default     = "sovereign-os-hetzner-dev"

  validation {
    condition     = can(regex("dev", var.name_prefix))
    error_message = "name_prefix must contain \"dev\"."
  }
}

variable "location" {
  description = "Hetzner Cloud location of the server (EU): fsn1 (Falkenstein) or nbg1 (Nuremberg)."
  type        = string
  default     = "fsn1"

  validation {
    condition     = contains(["fsn1", "nbg1"], var.location)
    error_message = "location must be fsn1 or nbg1 (the EU locations that offer the CCX line in network zone eu-central)."
  }
}

variable "backup_location" {
  description = <<-EOT
    Hetzner Object Storage location of the Velero bucket: fsn1, nbg1 or hel1. It MUST differ from
    var.location, so a location-wide outage cannot take the server and its backups together. The bucket
    itself is a one-time manual step (the hcloud provider has no Object Storage resource; main.tf).
  EOT
  type        = string
  default     = "nbg1"

  validation {
    condition     = contains(["fsn1", "nbg1", "hel1"], var.backup_location)
    error_message = "backup_location must be fsn1, nbg1 or hel1."
  }
}

variable "server_type" {
  description = "The ONE dev node. CCX33 = 8 dedicated vCPU / 32 GB / 240 GB NVMe (charts/sovereign-agentic-os/capacity.hetzner-ccx33.yaml)."
  type        = string
  default     = "ccx33"

  validation {
    condition     = var.server_type == "ccx33"
    error_message = "server_type is ccx33: deploy.sh gates hetzner-dev against capacity.hetzner-ccx33.yaml only. A new type needs its own budget first."
  }
}

variable "image" {
  description = "The OS image. scripts/bootstrap/k3s-node.sh supports Ubuntu 24.04 LTS only."
  type        = string
  default     = "ubuntu-24.04"

  validation {
    condition     = var.image == "ubuntu-24.04"
    error_message = "image must be ubuntu-24.04 (the bootstrap refuses anything else)."
  }
}

variable "ssh_public_key_path" {
  description = "The operator's SSH PUBLIC key (the server allows key-only root login with it)."
  type        = string
  default     = "~/.ssh/id_ed25519.pub"
}

variable "ssh_allow_cidrs" {
  description = <<-EOT
    Source ranges that may reach port 22 (the operator's fixed IPs, e.g. ["203.0.113.7/32"]). Required.
    The same list goes to the bootstrap's --ssh-allow, so the cloud firewall and ufw agree.
  EOT
  type        = list(string)

  validation {
    condition     = length(var.ssh_allow_cidrs) > 0 && alltrue([for c in var.ssh_allow_cidrs : can(cidrhost(c, 0)) && c != "0.0.0.0/0" && c != "::/0"])
    error_message = "ssh_allow_cidrs must list at least one CIDR, and never 0.0.0.0/0 or ::/0."
  }
}

variable "network_ip_range" {
  description = "Private network of the server. Must not overlap k3s's pod (10.42.0.0/16) and service (10.43.0.0/16) ranges."
  type        = string
  default     = "10.10.0.0/16"
}

variable "dns_name" {
  description = "The dev hostname (Cloudflare record, owner step; deploy/envs/hetzner-dev/values.hetzner-dev.yaml uses it)."
  type        = string
  default     = "hz-dev.agentic.datamasterclass.com"
}
