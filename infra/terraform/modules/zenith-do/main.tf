locals {
  prefix = "${var.name}-${var.environment}"
  tags   = ["zenith", var.environment, "terraform"]
}

data "digitalocean_kubernetes_versions" "this" {
  version_prefix = var.kubernetes_version_prefix == "" ? null : var.kubernetes_version_prefix
}

# Everything this module creates lands in one project, so the control panel shows what to delete.
resource "digitalocean_project" "this" {
  name        = local.prefix
  description = "Zenith ${var.environment}, managed by Terraform."
  purpose     = "Web Application"
  environment = var.environment == "prod" ? "Production" : (var.environment == "staging" ? "Staging" : "Development")
  resources = [
    digitalocean_kubernetes_cluster.this.urn,
    digitalocean_database_cluster.mongodb.urn,
    digitalocean_database_cluster.valkey.urn,
  ]
}

resource "digitalocean_vpc" "this" {
  name     = "${local.prefix}-vpc"
  region   = var.region
  ip_range = var.vpc_cidr
}

resource "digitalocean_kubernetes_cluster" "this" {
  name          = local.prefix
  region        = var.region
  version       = data.digitalocean_kubernetes_versions.this.latest_version
  vpc_uuid      = digitalocean_vpc.this.id
  auto_upgrade  = true
  surge_upgrade = true
  ha            = var.environment == "prod"
  tags          = local.tags

  maintenance_policy {
    day        = "sunday"
    start_time = "04:00"
  }

  node_pool {
    name       = "${local.prefix}-default"
    size       = var.node_size
    auto_scale = true
    min_nodes  = var.node_min
    max_nodes  = var.node_max
    tags       = local.tags
  }
}

resource "digitalocean_database_cluster" "mongodb" {
  name                 = "${local.prefix}-mongodb"
  engine               = "mongodb"
  version              = var.mongodb_version
  size                 = var.database_size
  region               = var.region
  node_count           = var.database_nodes
  private_network_uuid = digitalocean_vpc.this.id
  tags                 = local.tags
}

resource "digitalocean_database_cluster" "valkey" {
  name                 = "${local.prefix}-valkey"
  engine               = "valkey"
  version              = var.valkey_version
  size                 = var.database_size
  region               = var.region
  node_count           = var.database_nodes
  private_network_uuid = digitalocean_vpc.this.id
  tags                 = local.tags
}

# Only the cluster's nodes reach the databases; without a firewall rule they accept any address.
resource "digitalocean_database_firewall" "mongodb" {
  cluster_id = digitalocean_database_cluster.mongodb.id
  rule {
    type  = "k8s"
    value = digitalocean_kubernetes_cluster.this.id
  }
}

resource "digitalocean_database_firewall" "valkey" {
  cluster_id = digitalocean_database_cluster.valkey.id
  rule {
    type  = "k8s"
    value = digitalocean_kubernetes_cluster.this.id
  }
}

resource "digitalocean_database_db" "zenith" {
  cluster_id = digitalocean_database_cluster.mongodb.id
  name       = "zenith"
}

resource "digitalocean_database_user" "zenith" {
  cluster_id = digitalocean_database_cluster.mongodb.id
  name       = "zenith"
}
