# DocumentDB (MongoDB-compatible): a cluster of three instances across the private subnets. The RDS community
# module does not support DocumentDB, so these are the provider's own resources.
resource "aws_docdb_cluster" "mongodb" {
  cluster_identifier = "zenith-${var.environment}-mongo"
  engine             = "docdb"
  engine_version     = "5.0.0"

  master_username = "zenith"
  master_password = random_password.mongodb.result
  port            = 27017

  storage_encrypted = true
  kms_key_id        = aws_kms_key.mongodb.arn

  db_subnet_group_name   = aws_docdb_subnet_group.mongodb.name
  vpc_security_group_ids = [aws_security_group.mongodb.id]

  preferred_maintenance_window    = "mon:00:00-mon:03:00"
  preferred_backup_window         = "03:00-06:00"
  backup_retention_period         = var.backup_retention_days
  deletion_protection             = var.environment == "prod"
  skip_final_snapshot             = var.environment != "prod"
  final_snapshot_identifier       = "zenith-${var.environment}-mongo-final"
  enabled_cloudwatch_logs_exports = ["audit", "profiler"]

  tags = {
    Environment = var.environment
  }
}

resource "aws_docdb_cluster_instance" "mongodb" {
  count              = 3
  identifier         = "zenith-${var.environment}-mongo-${count.index}"
  cluster_identifier = aws_docdb_cluster.mongodb.id
  instance_class     = var.mongodb_instance_class

  tags = {
    Environment = var.environment
  }
}

# The master password lives in the Terraform state (encrypted S3 backend); Zenith reads its MONGO_URI from the
# zenith-secrets Secret of the cluster, not from here.
resource "random_password" "mongodb" {
  length  = 32
  special = false
}

resource "aws_docdb_subnet_group" "mongodb" {
  name       = "zenith-${var.environment}-mongo"
  subnet_ids = module.vpc.private_subnets
}

resource "aws_security_group" "mongodb" {
  name        = "zenith-${var.environment}-mongo"
  description = "Allow MongoDB access from EKS nodes"
  vpc_id      = module.vpc.vpc_id

  ingress {
    description     = "MongoDB from EKS"
    from_port       = 27017
    to_port         = 27017
    protocol        = "tcp"
    security_groups = [module.eks.node_security_group_id]
  }

  # A database starts no connections to the internet; replies are allowed by the stateful ingress rule.
  egress {
    description = "Within the VPC only"
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = [var.vpc_cidr]
  }
}

resource "aws_kms_key" "mongodb" {
  description             = "KMS key for MongoDB encryption at rest"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}
