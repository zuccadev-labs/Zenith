# Infraestructura de Zenith en AWS (Terraform)

[English](./README.md) | **Español**

> **Sin desplegar.** Un diseño de despliegue en AWS para un servicio alojado de Zenith que no existe (dominios
> `zenith.io`, regiones). Nada de esto está en marcha; los caminos de despliegue actuales son el chart de Helm
> (`k8s/helm/zenith`) y el laboratorio (`lab-infra/`).

Un módulo de Terraform para desplegar Zenith en AWS, y el módulo raíz que lo aplica en producción
(`envs/prod`). Tiene el formato correcto y es válido: el CI le pasa `terraform fmt -check` y `terraform validate`
(trabajo `terraform`, imagen `hashicorp/terraform` fijada, sin credenciales de AWS). Nunca se ha hecho un `plan`
contra una cuenta real de AWS.

`validate` se ejecuta sobre `envs/prod`, no sobre el módulo solo: el módulo pide un segundo proveedor de AWS
(`aws.replica`, la región de la réplica de los uploads) que solo configura un módulo raíz.

## Versiones

Proveedor `hashicorp/aws` `~> 6.74` y `random` `~> 3.9` (el lock fija 6.74.0 y 3.9.1, con hashes para Linux y
macOS, amd64 y arm64). Módulos de terraform-aws-modules: `vpc` 6.9, `acm` 6.3, `alb` 10.5, `s3-bucket` 5.18, `eks`
21.30 e `iam` 6.12 (el rol IRSA del VPC CNI sale del submódulo `iam-role-for-service-accounts`). Desde la v21 de
`eks`, los nodos usan AL2023 por defecto y el IMDS con un salto como máximo, y el VPC CNI se instala antes del grupo
de nodos. La subida al proveedor 6 solo la he comprobado con `validate`, no con un `plan`.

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
| Clúster EKS        | Kubernetes 1.37    | 1 grupo de nodos gestionado          |
| DocumentDB         | Compatible con MongoDB | 3 instancias, cifrado en reposo (recursos del proveedor: el módulo de RDS no admite DocumentDB) |
| ElastiCache Redis  | Grupo de replicación | 1 primario + 2 réplicas, failover, TLS + token de autenticación |
| Buckets S3         | uploads, logs      | Cifrados con KMS, ciclo de vida, CRR (prod) |
| ALB                | Application LB     | TLS 1.3, certificado ACM, preparado para WAF |
| Route53 + ACM      | DNS + TLS          | Validación automática por DNS        |
| Roles IAM          | IRSA, replicación  | Mínimo privilegio                    |
| Claves KMS         | uploads, mongo, redis, logs | Gestionadas por el cliente, con rotación activada |

## Estructura del módulo

```
infra/terraform/
├── envs/prod/
│   ├── main.tf                # proveedores (us-east-1 y la réplica en us-west-2), backend S3, llamada al módulo
│   └── .terraform.lock.hcl    # versiones y hashes de los proveedores
└── modules/zenith-aws/
    ├── versions.tf            # proveedores requeridos, alias aws.replica
    ├── variables.tf
    ├── outputs.tf
    ├── vpc.tf
    ├── eks.tf                 # EKS (access entries), IRSA del VPC CNI, rol eks-admin
    ├── mongodb.tf             # DocumentDB
    ├── redis.tf
    ├── s3.tf                  # uploads (+ réplica y replicación en prod), logs
    ├── dns-alb.tf             # zona de Route53, ACM, ALB
    └── iam.tf                 # rol IRSA de Zenith, rol de replicación
```

## Uso

`envs/prod/main.tf`, resumido:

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

El target group del ALB (output `alb_target_group_arn`) se une al Service de Zenith con un `TargetGroupBinding` del AWS
Load Balancer Controller, que este módulo no instala. Con el módulo `eks` 21 los nodos limitan IMDS a un salto, así que
el controlador no puede leer la VPC ni la región de los metadatos: hay que instalarlo con `--set vpcId=<vpc_id> --set
region=us-east-1`. Las contraseñas de DocumentDB y Redis las genera Terraform y quedan en su estado (backend S3
cifrado); Zenith lee sus URI del Secret `zenith-secrets` del chart.

## Despliegue

```bash
cd infra/terraform/envs/prod
terraform init
terraform plan -out=tfplan
terraform apply tfplan
```

Para comprobarlo sin credenciales de AWS, como hace el CI:

```bash
cd infra/terraform
terraform fmt -check -recursive
cd envs/prod && terraform init -backend=false -lockfile=readonly && terraform validate
```

## DigitalOcean (`modules/zenith-do`)

Un segundo módulo, más pequeño, para correr Zenith en DigitalOcean: un clúster DOKS, MongoDB y Valkey gestionados
en la misma VPC, y un proyecto que agrupa todo para que en el panel se vea qué borrar. No sustituye al de AWS; lo
escribí para tener un despliegue que se pueda levantar y tirar en una tarde por unos céntimos.

| Recurso      | Notas                                                                                   |
| ------------ | --------------------------------------------------------------------------------------- |
| VPC          | `10.20.0.0/20` por defecto; no puede solaparse con otra VPC de la cuenta en la región     |
| DOKS         | La versión más nueva que ofrece DOKS, o la menor que fije `kubernetes_version_prefix`    |
| MongoDB      | Red privada; solo los nodos del clúster pasan su firewall; base y usuario `zenith`      |
| Valkey       | Red privada, TLS; mismo firewall. Zenith lo usa donde antes usaba Redis                 |
| Proyecto     | Agrupa el clúster y las dos bases                                                       |

Salidas sensibles: `mongodb_uri` y `valkey_uri` (privadas, para el Secret `zenith-secrets` del chart). Las
contraseñas las genera DigitalOcean y quedan en el estado de Terraform.

`envs/do-test` lo aplica con los tamaños mínimos (un nodo `s-2vcpu-4gb`, bases `db-s-1vcpu-1gb` de un nodo) y estado
local, que `.gitignore` excluye porque lleva las contraseñas. Es para probar y destruir:

```bash
export DIGITALOCEAN_TOKEN=...   # un token de lectura y escritura; nunca en un archivo del repo
cd infra/terraform/envs/do-test
terraform init
terraform plan -out=tfplan
terraform apply tfplan
terraform destroy
```

El CI le pasa `fmt -check` y `validate` igual que al de AWS. Las versiones por defecto, MongoDB `8.0` y
Valkey `8`, son de las que ofrecía la API de DigitalOcean el 2026-12-24; `doctl databases options versions` da las de hoy.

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
