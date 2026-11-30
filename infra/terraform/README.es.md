# Infraestructura de Zenith en AWS (Terraform)

[English](./README.md) | **Español**

> **Sin desplegar.** Un diseño de despliegue en AWS para un servicio alojado de Zenith que no existe (dominios
> `zenith.io`, regiones). Nada de esto está en marcha; los caminos de despliegue actuales son el chart de Helm
> (`k8s/helm/zenith`) y el laboratorio (`lab-infra/`).

Un módulo de Terraform para desplegar Zenith en AWS, tal como se diseñó. Tal como está no se puede aplicar:

- Terraform solo lee los archivos `.tf` de la raíz de la carpeta de un módulo, y `modules/zenith-aws/` no tiene
  ninguno: todos están en subcarpetas (`main/`, `variables/`, `outputs/`, `iam/`), así que el módulo no declara
  recursos, variables ni outputs.
- `envs/prod/main.tf` usa `source = "../modules/zenith-aws"`, que se resuelve a `infra/terraform/envs/modules/`,
  una ruta que no existe. El módulo está en `infra/terraform/modules/zenith-aws`, es decir,
  `../../modules/zenith-aws` desde `envs/prod/`.

Para usarlo habría que mover los archivos `.tf` a la raíz del módulo y corregir el `source`. Las secciones de
abajo describen el diseño tal como está escrito.

## Arquitectura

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

## Qué crea este módulo

| Recurso            | Tipo               | Notas                                |
| ------------------ | ------------------ | ------------------------------------ |
| VPC                | 3 AZ               | Subredes públicas + privadas, NAT GW |
| Clúster EKS        | Kubernetes 1.29    | 1 grupo de nodos gestionado          |
| DocumentDB         | Compatible con MongoDB | 3 instancias, cifrado en reposo  |
| ElastiCache Redis  | Modo clúster       | TLS + token de autenticación         |
| Buckets S3         | uploads, logs      | Cifrados con KMS, ciclo de vida, CRR (prod) |
| ALB                | Application LB     | TLS 1.3, certificado ACM, preparado para WAF |
| Route53 + ACM      | DNS + TLS          | Validación automática por DNS        |
| Roles IAM          | IRSA, replicación  | Mínimo privilegio                    |
| Claves KMS         | uploads, mongo, redis, logs | Gestionadas por el cliente, con rotación activada |

## Estructura del módulo

Esta es la disposición en disco; como se explica arriba, Terraform no lee ninguno de estos archivos como parte
del módulo.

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

## Uso

Lo que declara `envs/prod/main.tf` (la ruta de `source` está mal, ver arriba):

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

## Despliegue

```bash
cd infra/terraform/envs/prod
terraform init
terraform plan -out=tfplan
terraform apply tfplan
```

## Coste estimado (us-east-1, prod)

| Recurso               | Coste mensual (USD) |
| --------------------- | ------------------- |
| Clúster EKS           | $73                 |
| Nodos EKS (12 × c6i.2xlarge) | $3 500       |
| DocumentDB (3 × db.r6g.2xlarge) | $4 200     |
| ElastiCache (3 × cache.r6g.xlarge) | $1 100  |
| ALB                   | $25 + LCU           |
| S3 (1 TB + Glacier)   | $40                 |
| KMS                   | $5                  |
| Transferencia de datos | ~$300              |
| **Total**             | **~$9 200 / mes**   |

Estimación para 10 K RPS sostenidas al 70 % de utilización, sacada del diseño del servicio alojado; nunca se
midió. El análisis de costes del que sale está archivado en `docs/users/archivo/02-coste-total.md`.
