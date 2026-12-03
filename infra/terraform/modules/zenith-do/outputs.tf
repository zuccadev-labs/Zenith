output "cluster_id" {
  description = "DOKS cluster ID (doctl kubernetes cluster kubeconfig save <id>)."
  value       = digitalocean_kubernetes_cluster.this.id
}

output "kubernetes_version" {
  description = "DOKS version the cluster was created with."
  value       = digitalocean_kubernetes_cluster.this.version
}

output "vpc_id" {
  description = "VPC ID."
  value       = digitalocean_vpc.this.id
}

output "project_id" {
  description = "Project that groups every resource of this module."
  value       = digitalocean_project.this.id
}

output "mongodb_uri" {
  description = "Private URI of the MongoDB cluster for the zenith user and database (MONGODB_URI of the chart's Secret)."
  value = format(
    "mongodb+srv://%s:%s@%s/%s?tls=true&authSource=admin",
    digitalocean_database_user.zenith.name,
    digitalocean_database_user.zenith.password,
    digitalocean_database_cluster.mongodb.private_host,
    digitalocean_database_db.zenith.name,
  )
  sensitive = true
}

output "valkey_uri" {
  description = "Private URI of the Valkey cluster (rediss://, TLS)."
  value       = digitalocean_database_cluster.valkey.private_uri
  sensitive   = true
}
