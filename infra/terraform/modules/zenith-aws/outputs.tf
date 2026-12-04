output "cluster_name" {
  description = "EKS cluster name."
  value       = module.eks.cluster_name
}

output "cluster_endpoint" {
  description = "EKS API endpoint."
  value       = module.eks.cluster_endpoint
  sensitive   = true
}

output "cluster_security_group_id" {
  description = "Security group ID attached to the EKS cluster."
  value       = module.eks.cluster_security_group_id
}

output "zenith_role_arn" {
  description = "IAM role of the zenith service account (IRSA): annotate the chart's ServiceAccount with it."
  value       = aws_iam_role.zenith.arn
}

output "vpc_id" {
  description = "VPC ID."
  value       = module.vpc.vpc_id
}

output "private_subnet_ids" {
  description = "Private subnet IDs."
  value       = module.vpc.private_subnets
}

output "mongodb_endpoint" {
  description = "DocumentDB cluster endpoint (without credentials)."
  value       = aws_docdb_cluster.mongodb.endpoint
  sensitive   = true
}

output "redis_endpoint" {
  description = "ElastiCache Redis primary endpoint."
  value       = aws_elasticache_replication_group.redis.primary_endpoint_address
  sensitive   = true
}

output "s3_bucket_uploads" {
  description = "S3 bucket for user uploads."
  value       = module.s3_uploads.s3_bucket_id
}

output "s3_bucket_logs" {
  description = "S3 bucket for logs (Loki cold storage)."
  value       = module.s3_logs.s3_bucket_id
}

output "route53_zone_id" {
  description = "Route53 hosted zone ID."
  value       = aws_route53_zone.main.zone_id
}

output "alb_target_group_arn" {
  description = "Target group of the ALB: bind the Zenith Service to it (TargetGroupBinding of the AWS Load Balancer Controller)."
  value       = module.alb.target_groups["zenith"].arn
}
