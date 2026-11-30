# Zenith AWS Infrastructure (Terraform)

**English** | [Español](./README.es.md)

> **Not deployed.** A design for an AWS deployment of a hosted Zenith service that does not exist (`zenith.io`
> domains, regions). Nothing here is running; the current deployment paths are the Helm chart (`k8s/helm/zenith`)
> and the lab (`lab-infra/`).

A Terraform module for deploying Zenith on AWS, as designed. It cannot be applied as it stands:

- Terraform only reads the `.tf` files at the root of a module directory, and `modules/zenith-aws/` has none:
  every file is in a subfolder (`main/`, `variables/`, `outputs/`, `iam/`), so the module declares no resources,
  variables or outputs.
- `envs/prod/main.tf` uses `source = "../modules/zenith-aws"`, which resolves to `infra/terraform/envs/modules/`,
  a path that does not exist. The module is at `infra/terraform/modules/zenith-aws`, i.e. `../../modules/zenith-aws`
  from `envs/prod/`.

Using it would need the `.tf` files moved to the module root and the `source` fixed. The sections below describe
the design as written.

## Architecture

```
                     ┌──────────────────┐
                     │  Route53 + ACM   │
                     └────────┬─────────┘
                              │
                     ┌────────▼─────────┐
                     │  ALB (TLS 1.3)   │
                     └────────┬─────────┘
                              │
       ┌──────────────────────┼──────────────────────┐
       │                      │                      │
┌──────▼──────┐       ┌───────▼───────┐       ┌──────▼──────┐
│  EKS        │       │  EKS          │       │  EKS        │
│  us-east-1a │       │  us-east-1b   │       │  us-east-1c │
└──────┬──────┘       └───────┬───────┘       └──────┬──────┘
       │                      │                      │
       └──────────────────────┼──────────────────────┘
                              │
       ┌──────────────┬───────┴───────┬──────────────┐
       │              │               │              │
┌──────▼──────┐ ┌─────▼─────┐ ┌───────▼────┐ ┌───────▼────┐
│  DocumentDB │ │  Redis    │ │  S3 (uploads) │  S3 (logs)│
│  (3 nodes)  │ │  (3 nodes)│ │  KMS-encrypted│ KMS-encrypted│
└─────────────┘ └───────────┘ └──────────────┘ └───────────┘
```

## What this module creates

| Resource           | Type               | Notes                                |
| ------------------ | ------------------ | ------------------------------------ |
| VPC                | 3 AZs              | Public + private subnets, NAT GW     |
| EKS cluster        | Kubernetes 1.29    | 1 managed node group                 |
| DocumentDB         | MongoDB-compatible | 3 instances, encryption at rest      |
| ElastiCache Redis  | Cluster mode       | TLS + auth token                     |
| S3 buckets         | uploads, logs      | KMS-encrypted, lifecycle, CRR (prod) |
| ALB                | Application LB     | TLS 1.3, ACM cert, WAF ready         |
| Route53 + ACM      | DNS + TLS          | Auto-validated via DNS               |
| IAM roles          | IRSA, replication  | Least privilege                      |
| KMS keys           | uploads, mongo, redis, logs | Customer-managed, rotation enabled |

## Module structure

This is the layout on disk; as explained above, Terraform reads none of these files as part of the module.

```
zenith-aws/
├── main/
│   ├── versions.tf
│   ├── vpc.tf
│   ├── eks.tf
│   ├── mongodb.tf
│   ├── redis.tf
│   ├── s3.tf
│   └── dns-alb.tf
├── variables/
│   └── variables.tf
├── outputs/
│   └── outputs.tf
└── iam/
    └── iam.tf
```

## Usage

What `envs/prod/main.tf` declares (the `source` path is wrong, see above):

```hcl
# envs/prod/main.tf
module "zenith" {
  source = "../modules/zenith-aws"

  environment = "prod"
  aws_region  = "us-east-1"

  cluster_name       = "zenith-prod"
  kubernetes_version = "1.29"

  mongodb_instance_class = "db.r6g.2xlarge"
  redis_node_type        = "cache.r6g.xlarge"

  domain_name = "api.zenith.io"
}
```

## Deploy

```bash
cd infra/terraform/envs/prod
terraform init
terraform plan -out=tfplan
terraform apply tfplan
```

## Cost estimate (us-east-1, prod)

| Resource              | Monthly cost (USD) |
| --------------------- | ------------------ |
| EKS cluster           | $73                |
| EKS nodes (12 × c6i.2xlarge) | $3 500        |
| DocumentDB (3 × db.r6g.2xlarge) | $4 200      |
| ElastiCache (3 × cache.r6g.xlarge) | $1 100   |
| ALB                   | $25 + LCU          |
| S3 (1 TB + Glacier)  | $40                |
| KMS                   | $5                 |
| Data transfer         | ~$300              |
| **Total**             | **~$9 200 / month**|

Estimate for 10 K RPS sustained at 70 % utilization, from the hosted-service design; never measured. The cost
analysis it came from is archived in `docs/users/archivo/02-coste-total.md`.
