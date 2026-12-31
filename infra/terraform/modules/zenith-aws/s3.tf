locals {
  # Cross-region replication of the uploads, only in prod.
  replicate_uploads = var.environment == "prod"
}

module "s3_uploads" {
  source  = "terraform-aws-modules/s3-bucket/aws"
  version = "~> 5.18"

  bucket = "zenith-${var.environment}-uploads"

  versioning = { enabled = true }
  lifecycle_rule = [{
    # Never an expiration: the database keeps pointing at these files.
    id      = "old-uploads-to-infrequent-access"
    enabled = true
    transition = [{
      days          = 90
      storage_class = "STANDARD_IA"
    }]
  }]

  server_side_encryption_configuration = {
    rule = {
      apply_server_side_encryption_by_default = {
        sse_algorithm     = "aws:kms"
        kms_master_key_id = aws_kms_key.uploads.arn
      }
      bucket_key_enabled = true
    }
  }

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

module "s3_uploads_replica" {
  source  = "terraform-aws-modules/s3-bucket/aws"
  version = "~> 5.18"
  count   = local.replicate_uploads ? 1 : 0
  providers = {
    aws = aws.replica
  }

  bucket = "zenith-${var.environment}-uploads-replica"

  # Replication needs versioning on both buckets.
  versioning = { enabled = true }

  server_side_encryption_configuration = {
    rule = {
      apply_server_side_encryption_by_default = {
        sse_algorithm     = "aws:kms"
        kms_master_key_id = aws_kms_key.uploads_replica[0].arn
      }
      bucket_key_enabled = true
    }
  }

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_kms_key" "uploads_replica" {
  count                   = local.replicate_uploads ? 1 : 0
  provider                = aws.replica
  description             = "KMS key for the upload bucket replica"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}

resource "aws_s3_bucket_replication_configuration" "uploads" {
  count  = local.replicate_uploads ? 1 : 0
  role   = aws_iam_role.s3_replication[0].arn
  bucket = module.s3_uploads.s3_bucket_id

  rule {
    id     = "all"
    status = "Enabled"

    filter {}

    delete_marker_replication {
      status = "Enabled"
    }

    source_selection_criteria {
      sse_kms_encrypted_objects {
        status = "Enabled"
      }
    }

    destination {
      bucket        = module.s3_uploads_replica[0].s3_bucket_arn
      storage_class = "STANDARD_IA"

      encryption_configuration {
        replica_kms_key_id = aws_kms_key.uploads_replica[0].arn
      }
    }
  }
}

module "s3_logs" {
  source  = "terraform-aws-modules/s3-bucket/aws"
  version = "~> 5.18"

  bucket = "zenith-${var.environment}-logs"

  versioning = { enabled = true }
  server_side_encryption_configuration = {
    rule = {
      apply_server_side_encryption_by_default = {
        sse_algorithm     = "aws:kms"
        kms_master_key_id = aws_kms_key.logs.arn
      }
      bucket_key_enabled = true
    }
  }
  lifecycle_rule = [{
    id      = "expire-old-logs"
    enabled = true
    expiration = {
      days = 2555 # 7 years for compliance
    }
    transition = [{
      days          = 90
      storage_class = "GLACIER"
    }]
  }]

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_kms_key" "uploads" {
  description             = "KMS key for upload bucket"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}

resource "aws_kms_key" "logs" {
  description             = "KMS key for the logs bucket"
  deletion_window_in_days = 30
  enable_key_rotation     = true
}
