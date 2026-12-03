resource "aws_route53_zone" "main" {
  name = var.domain_name

  tags = {
    Environment = var.environment
  }
}

# The API answers at the zone apex (var.domain_name, e.g. api.zenith.io).
resource "aws_route53_record" "api" {
  zone_id = aws_route53_zone.main.zone_id
  name    = var.domain_name
  type    = "A"

  alias {
    name                   = module.alb.dns_name
    zone_id                = module.alb.zone_id
    evaluate_target_health = true
  }
}

module "acm" {
  source  = "terraform-aws-modules/acm/aws"
  version = "~> 6.3"

  domain_name = var.domain_name
  zone_id     = aws_route53_zone.main.zone_id

  validation_method = "DNS"

  wait_for_validation = true
}

# Public entry point: HTTPS (TLS 1.3 policy) and HTTP that only redirects to it. The targets are the Zenith pods
# (target type ip), registered by the AWS Load Balancer Controller through a TargetGroupBinding.
module "alb" {
  source  = "terraform-aws-modules/alb/aws"
  version = "~> 10.5"

  name               = "zenith-${var.environment}-alb"
  load_balancer_type = "application"
  vpc_id             = module.vpc.vpc_id
  subnets            = module.vpc.public_subnets

  enable_deletion_protection = var.environment == "prod"
  drop_invalid_header_fields = true

  security_group_ingress_rules = {
    http = {
      from_port   = 80
      to_port     = 80
      ip_protocol = "tcp"
      description = "HTTP, redirected to HTTPS"
      cidr_ipv4   = "0.0.0.0/0"
    }
    https = {
      from_port   = 443
      to_port     = 443
      ip_protocol = "tcp"
      description = "HTTPS"
      cidr_ipv4   = "0.0.0.0/0"
    }
  }
  security_group_egress_rules = {
    vpc = {
      ip_protocol = "-1"
      description = "To the targets, inside the VPC"
      cidr_ipv4   = var.vpc_cidr
    }
  }

  listeners = {
    http = {
      port     = 80
      protocol = "HTTP"
      redirect = {
        port        = "443"
        protocol    = "HTTPS"
        status_code = "HTTP_301"
      }
    }
    https = {
      port            = 443
      protocol        = "HTTPS"
      ssl_policy      = "ELBSecurityPolicy-TLS13-1-2-2021-06"
      certificate_arn = module.acm.acm_certificate_arn
      forward = {
        target_group_key = "zenith"
      }
    }
  }

  target_groups = {
    zenith = {
      name              = "zenith-${var.environment}"
      protocol          = "HTTP"
      port              = 8080
      target_type       = "ip"
      create_attachment = false
      health_check = {
        enabled  = true
        path     = "/health"
        port     = "traffic-port"
        protocol = "HTTP"
        matcher  = "200"
      }
    }
  }

  tags = {
    Environment = var.environment
  }
}
