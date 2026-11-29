# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# Outputs of hetzner-dev: what the bootstrap and the owner's DNS step need. None is a secret.

output "environment" {
  description = "Always \"hetzner-dev\" — the env name scripts/lib/env-guard.sh and the bootstrap use."
  value       = "hetzner-dev"
}

output "server_ipv4" {
  description = "The fixed public IPv4 of the dev node (the primary IP survives a server rebuild)."
  value       = hcloud_primary_ip.ipv4.ip_address
}

output "ssh_target" {
  description = "The bootstrap's --ssh target."
  value       = "root@${hcloud_primary_ip.ipv4.ip_address}"
}

output "server_location" {
  description = "The bootstrap's --server-location."
  value       = var.location
}

output "backup_location" {
  description = "Where the Velero bucket must be created (manual step): a different location than the server."
  value       = var.backup_location
}

output "network_id" {
  description = "The private network (the bootstrap's --hcloud-network, for the cloud controller manager)."
  value       = hcloud_network.dev.id
}

output "dns_record" {
  description = "The ONE record the owner adds at Cloudflare (DNS only, not proxied)."
  value       = "${var.dns_name}  A  ${hcloud_primary_ip.ipv4.ip_address}  (and langfuse.${var.dns_name} to the same IP)"
}

output "bootstrap_command" {
  description = "The bootstrap, with every non-secret input filled in. Run it with --dry-run first, then --yes."
  value = join(" ", [
    "scripts/bootstrap/k3s-node.sh --env hetzner-dev --platform cloud",
    "--ssh root@${hcloud_primary_ip.ipv4.ip_address}",
    "--ssh-allow ${join(",", var.ssh_allow_cidrs)}",
    "--server-location ${var.location} --hcloud-network ${hcloud_network.dev.id}",
    "--hcloud-token-file ~/.sovereign-os-secrets/hetzner/hcloud-token",
    "--velero-bucket <bucket> --velero-location ${var.backup_location}",
    "--velero-credentials-file ~/.sovereign-os-secrets/hetzner-dev/velero-credentials",
    "--dry-run",
  ])
}
