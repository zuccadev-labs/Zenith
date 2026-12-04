# Throwaway environment to try the zenith-do module: smallest sizes, local state, nothing to keep.
# terraform apply, check, terraform destroy. The token comes from DIGITALOCEAN_TOKEN, never from a file.
terraform {
  required_version = ">= 1.6.0"

  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.109"
    }
  }
}

provider "digitalocean" {}

module "zenith" {
  source = "../../modules/zenith-do"

  name        = "zenith"
  environment = "dev"
  region      = "nyc3"

  node_size      = "s-2vcpu-4gb"
  node_min       = 1
  node_max       = 1
  database_size  = "db-s-1vcpu-1gb"
  database_nodes = 1
}

output "cluster_id" {
  value = module.zenith.cluster_id
}

output "kubernetes_version" {
  value = module.zenith.kubernetes_version
}
