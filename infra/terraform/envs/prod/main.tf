terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.30"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }

  backend "s3" {
    bucket         = "zenith-tfstate-prod"
    key            = "zenith/prod/terraform.tfstate"
    region         = "us-east-1"
    dynamodb_table = "zenith-tfstate-lock"
    encrypt        = true
  }
}

provider "aws" {
  region = "us-east-1"

  default_tags {
    tags = {
      Project     = "zenith"
      Environment = "prod"
      ManagedBy   = "terraform"
    }
  }
}

# Region of the cross-region replica of the uploads bucket.
provider "aws" {
  alias  = "replica"
  region = "us-west-2"

  default_tags {
    tags = {
      Project     = "zenith"
      Environment = "prod"
      ManagedBy   = "terraform"
    }
  }
}

module "zenith" {
  source = "../../modules/zenith-aws"

  providers = {
    aws         = aws
    aws.replica = aws.replica
  }

  environment = "prod"

  cluster_name            = "zenith-prod"
  kubernetes_version      = "1.29"
  node_instance_types     = ["c6i.2xlarge", "c6i.4xlarge", "c7i.2xlarge"]
  node_group_min_size     = 12
  node_group_max_size     = 100
  node_group_desired_size = 12

  mongodb_instance_class = "db.r6g.2xlarge"
  redis_node_type        = "cache.r6g.xlarge"

  domain_name           = "api.zenith.io"
  backup_retention_days = 30
}

output "cluster_endpoint" {
  value     = module.zenith.cluster_endpoint
  sensitive = true
}
