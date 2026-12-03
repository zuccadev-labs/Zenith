# A reusable module: it declares the providers it needs and leaves their configuration (region, credentials,
# backend) to the root module that calls it (envs/prod). aws.replica is the region of the uploads replica.
terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source                = "hashicorp/aws"
      version               = "~> 6.74"
      configuration_aliases = [aws.replica]
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}
