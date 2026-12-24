# Zenith AWS Infrastructure (Terraform)

**English** | [Español](./README.es.md)

> **Not deployed.** A design for an AWS deployment of a hosted Zenith service that does not exist (`zenith.io`
> domains, regions). Nothing here is running; the current deployment paths are the Helm chart (`k8s/helm/zenith`)
> and the lab (`lab-infra/`).

A Terraform module for deploying Zenith on AWS, and the root module that applies it in production
(`envs/prod`). It is formatted and valid: the CI runs `terraform fmt -check` and `terraform validate` on it (job
`terraform`, pinned `hashicorp/terraform` image, no AWS credentials). It has never been planned against a real
AWS account.

`validate` runs on `envs/prod`, not on the module alone: the module asks for a second AWS provider
(`aws.replica`, the region of the uploads replica) that only a root module configures.

## Versions

Provider `hashicorp/aws` `~> 6.74` and `random` `~> 3.9` (the lock pins 6.74.0 and 3.9.1, with hashes for Linux and
macOS, amd64 and arm64). terraform-aws-modules: `vpc` 6.9, `acm` 6.3, `alb` 10.5, `s3-bucket` 5.18, `eks` 21.30 and
`iam` 6.12 (the VPC CNI IRSA role comes from the `iam-role-for-service-accounts` submodule). Since v21 of `eks`, nodes
default to AL2023 and an IMDS hop limit of 1, and the VPC CNI is installed before the node group. The move to
provider 6 has only been checked with `validate`, not with a `plan`.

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
| EKS cluster        | Kubernetes 1.37    | 1 managed node group                 |
| DocumentDB         | MongoDB-compatible | 3 instances, encryption at rest (provider resources: the RDS module has no DocumentDB) |
| ElastiCache Redis  | Replication group  | 1 primary + 2 replicas, failover, TLS + auth token |
| S3 buckets         | uploads, logs      | KMS-encrypted, lifecycle, CRR (prod) |
| ALB                | Application LB     | TLS 1.3, ACM cert, WAF ready         |
| Route53 + ACM      | DNS + TLS          | Auto-validated via DNS               |
| IAM roles          | IRSA, replication  | Least privilege                      |
| KMS keys           | uploads, mongo, redis, logs | Customer-managed, rotation enabled |

## Module structure

```
infra/terraform/
├── envs/prod/
│   ├── main.tf                # providers (us-east-1 and the replica in us-west-2), S3 backend, module call
│   └── .terraform.lock.hcl    # provider versions and hashes
└── modules/zenith-aws/
    ├── versions.tf            # required providers, aws.replica alias
    ├── variables.tf
    ├── outputs.tf
    ├── vpc.tf
    ├── eks.tf                 # EKS (access entries), VPC CNI IRSA, eks-admin role
    ├── mongodb.tf             # DocumentDB
    ├── redis.tf
    ├── s3.tf                  # uploads (+ replica and replication in prod), logs
    ├── dns-alb.tf             # Route53 zone, ACM, ALB
    └── iam.tf                 # Zenith's IRSA role, replication role
```

## Usage

`envs/prod/main.tf`, abridged:

```hcl
module "zenith" {
  source = "../../modules/zenith-aws"

  providers = {
    aws         = aws
    aws.replica = aws.replica
  }

  environment        = "prod"
  cluster_name       = "zenith-prod"
  kubernetes_version = "1.37"

  mongodb_instance_class = "db.r6g.2xlarge"
  redis_node_type        = "cache.r6g.xlarge"

  domain_name = "api.zenith.io"
}
```

The ALB's target group (output `alb_target_group_arn`) is bound to the Zenith Service with a `TargetGroupBinding` of the
AWS Load Balancer Controller, which this module does not install. With the `eks` 21 module the nodes limit IMDS to one
hop, so the controller cannot read the VPC or the region from instance metadata: install it with `--set vpcId=<vpc_id>
--set region=us-east-1`. The DocumentDB and Redis passwords are generated by Terraform and stay in its state (encrypted
S3 backend); Zenith reads its URIs from the `zenith-secrets` Secret of the chart.

## Deploy

```bash
cd infra/terraform/envs/prod
terraform init
terraform plan -out=tfplan
terraform apply tfplan
```

Checking it without AWS credentials, as the CI does:

```bash
cd infra/terraform
terraform fmt -check -recursive
cd envs/prod && terraform init -backend=false -lockfile=readonly && terraform validate
```

## DigitalOcean (`modules/zenith-do`)

A second, smaller module that runs Zenith on DigitalOcean: a DOKS cluster, managed MongoDB and Valkey in the same
VPC, and a project that groups everything so the control panel shows what to delete. It does not replace the AWS
one; it is a deployment that can be brought up and torn down in an afternoon for a few cents.

| Resource | Notes                                                                                    |
| -------- | ---------------------------------------------------------------------------------------- |
| VPC      | `10.20.0.0/20` by default; must not overlap another VPC of the account in the region       |
| DOKS     | The newest version DOKS offers, or the minor pinned by `kubernetes_version_prefix`        |
| MongoDB  | Private network; only the cluster's nodes pass its firewall; `zenith` database and user  |
| Valkey   | Private network, TLS; same firewall. Zenith uses it where it used Redis                  |
| Project  | Groups the cluster and both databases                                                    |

Sensitive outputs: `mongodb_uri` and `valkey_uri` (private, for the chart's `zenith-secrets` Secret). DigitalOcean
generates the passwords and they live in the Terraform state.

`envs/do-test` applies it with the smallest sizes (one `s-2vcpu-4gb` node, single-node `db-s-1vcpu-1gb` databases)
and local state, which `.gitignore` excludes because it holds the passwords. It is meant to try and destroy:

```bash
export DIGITALOCEAN_TOKEN=...   # a read-write token; never in a file of the repo
cd infra/terraform/envs/do-test
terraform init
terraform plan -out=tfplan
terraform apply tfplan
terraform destroy
```

CI runs `fmt -check` and `validate` on it like on the AWS one. The defaults are MongoDB `8` and Valkey
`8`. Write the major only: DigitalOcean also accepts `8.0`, but reports `8`, and every later plan shows a change.

Applied and destroyed against a real account on 2026-12-24 (region `nyc3`), with the chart on top. What to know:

- **MongoDB answers with its public name.** The private URI connects, and then the replica set tells the driver the
  public host name, so the pods also need port 27017 open to that public address. With the chart's NetworkPolicy, add
  it to `networkPolicy.egress.mongodb.hosts` next to the VPC range. The database firewall still lets in only the
  cluster's nodes.
- **Delete the `LoadBalancer` Services before `terraform destroy`.** Kubernetes creates those load balancers, so
  Terraform does not know them and they keep costing money.
- **Recreating a database under the same name** fails for a few minutes with `cluster with that name already exists`.
- **The first VPC of a region becomes its default one**, and DigitalOcean does not delete a default VPC. It costs
  nothing.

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
