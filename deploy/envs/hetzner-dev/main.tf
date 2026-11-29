# SPDX-License-Identifier: Apache-2.0
# Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
#
# hetzner-dev: ONE Hetzner Cloud CCX33 with a fixed primary IPv4, a private network, a cloud firewall
# and the operator's SSH key (6 resources). Everything turns into a cluster with
# scripts/bootstrap/k3s-node.sh --platform cloud (outputs.tf prints the command).

locals {
  labels = { environment = "hetzner-dev", "managed-by" = "tofu-deploy-envs-hetzner-dev" }
  # The network zone of both EU locations allowed by var.location.
  network_zone = "eu-central"
}

resource "hcloud_ssh_key" "operator" {
  name       = "${var.name_prefix}-operator"
  public_key = trimspace(file(pathexpand(var.ssh_public_key_path)))
  labels     = local.labels
}

resource "hcloud_network" "dev" {
  name     = "${var.name_prefix}-net"
  ip_range = var.network_ip_range
  labels   = local.labels
}

resource "hcloud_network_subnet" "dev" {
  network_id   = hcloud_network.dev.id
  type         = "cloud"
  network_zone = local.network_zone
  ip_range     = cidrsubnet(var.network_ip_range, 8, 1)
}

# The cloud firewall in front of the server; ufw on the node (k3s-node.sh) enforces the same rules again.
# 6443 has NO rule, so the API server is never reachable from the internet (SSH tunnel only).
resource "hcloud_firewall" "dev" {
  name   = "${var.name_prefix}-fw"
  labels = local.labels

  rule {
    description = "SSH from the operator's ranges only"
    direction   = "in"
    protocol    = "tcp"
    port        = "22"
    source_ips  = var.ssh_allow_cidrs
  }
  rule {
    description = "HTTP (ACME HTTP-01 and the redirect to HTTPS)"
    direction   = "in"
    protocol    = "tcp"
    port        = "80"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
  rule {
    description = "HTTPS"
    direction   = "in"
    protocol    = "tcp"
    port        = "443"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
  rule {
    description = "ICMP (path MTU discovery, ping)"
    direction   = "in"
    protocol    = "icmp"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
}

# A FIXED public IPv4, independent of the server: the Cloudflare record points at it, and it survives a
# server rebuild (auto_delete = false).
resource "hcloud_primary_ip" "ipv4" {
  name        = "${var.name_prefix}-ipv4"
  type        = "ipv4"
  location    = var.location
  auto_delete = false
  labels      = local.labels
}

resource "hcloud_server" "dev" {
  name         = "${var.name_prefix}-1"
  server_type  = var.server_type
  image        = var.image
  location     = var.location
  ssh_keys     = [hcloud_ssh_key.operator.id]
  firewall_ids = [hcloud_firewall.dev.id]
  labels       = merge(local.labels, { "sovereign-os/flavour" = var.server_type })

  public_net {
    ipv4_enabled = true
    ipv4         = hcloud_primary_ip.ipv4.id
    ipv6_enabled = true
  }

  network {
    network_id = hcloud_network.dev.id
    ip         = cidrhost(hcloud_network_subnet.dev.ip_range, 10)
  }

  # The OS is installed by the bootstrap over SSH, never by cloud-init user data, so a rebuild can never
  # replay a stale script. A change of image or SSH key must not silently rebuild the node.
  lifecycle {
    ignore_changes = [image, ssh_keys]

    precondition {
      condition     = var.backup_location != var.location
      error_message = "BACKUP_SAME_LOCATION: backup_location must differ from the server's location."
    }
  }

  depends_on = [hcloud_network_subnet.dev]
}

# --- Object Storage: a ONE-TIME MANUAL STEP, on purpose ----------------------------------------
# The hcloud provider (1.70) has no Object Storage resource: buckets and S3 credentials are made in the
# Hetzner Console (or with any S3 client against https://<location>.your-objectstorage.com), and the S3
# key pair is shown ONCE at creation. docs/ops/install-hetzner.md "Object Storage" has the steps; the
# bucket goes in var.backup_location, which must differ from var.location (variables.tf).

# --- DNS: NOT here, as in deploy/envs/dev ------------------------------------------------------------
# The zone datamasterclass.com is at Cloudflare. The owner adds the ONE record `tofu output dns_record`
# prints (DNS only, not proxied, so cert-manager's HTTP-01 reaches the node).
