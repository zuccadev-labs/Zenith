variable "name" {
  description = "Prefix for every resource name (cluster, VPC, databases, project)."
  type        = string
  default     = "zenith"
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,20}$", var.name))
    error_message = "name must be lowercase letters, digits and dashes, 2 to 21 characters, starting with a letter."
  }
}

variable "environment" {
  description = "Environment name (dev, staging, prod)."
  type        = string
  validation {
    condition     = contains(["dev", "staging", "prod"], var.environment)
    error_message = "environment must be one of dev, staging, prod."
  }
}

variable "region" {
  description = "DigitalOcean region slug."
  type        = string
  default     = "nyc3"
}

variable "vpc_cidr" {
  description = "IP range of the VPC. Must not overlap another VPC of the account in the same region."
  type        = string
  default     = "10.20.0.0/20"
}

variable "kubernetes_version_prefix" {
  description = "DOKS version prefix to pin a minor (\"1.34.\"); empty picks the newest release DOKS offers."
  type        = string
  default     = ""
}

variable "node_size" {
  description = "Droplet size of the worker nodes."
  type        = string
  default     = "s-2vcpu-4gb"
}

variable "node_min" {
  type    = number
  default = 1
}

variable "node_max" {
  type    = number
  default = 3
}

variable "database_size" {
  description = "Size slug of the managed MongoDB and Valkey nodes."
  type        = string
  default     = "db-s-1vcpu-2gb"
}

variable "database_nodes" {
  description = "Nodes per database cluster: 1 for tests, 3 for a replica set with failover."
  type        = number
  default     = 1
}

variable "mongodb_version" {
  description = "Managed MongoDB version (doctl databases options versions)."
  type        = string
  default     = "8.0"
}

variable "valkey_version" {
  description = "Managed Valkey version (doctl databases options versions)."
  type        = string
  default     = "8"
}

