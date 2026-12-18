terraform {
  required_version = ">= 1.11"

  backend "s3" {}

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

variable "aws_endpoint" {
  type        = string
  default     = null
  description = "Point every AWS service at a local mock such as Moto. Leave null for real AWS."
}

variable "ami_id" {
  type = string
}

variable "admin_cidrs" {
  type = list(string)
}

provider "aws" {
  region = "eu-central-1"

  access_key                  = var.aws_endpoint == null ? null : "test"
  secret_key                  = var.aws_endpoint == null ? null : "test"
  skip_credentials_validation = var.aws_endpoint != null
  skip_requesting_account_id  = var.aws_endpoint != null
  skip_metadata_api_check     = var.aws_endpoint != null
  s3_use_path_style           = var.aws_endpoint != null

  dynamic "endpoints" {
    for_each = var.aws_endpoint == null ? [] : [var.aws_endpoint]
    content {
      ec2     = endpoints.value
      ecr     = endpoints.value
      iam     = endpoints.value
      route53 = endpoints.value
      s3      = endpoints.value
      sts     = endpoints.value
    }
  }
}

module "stack" {
  source                = "../../modules/stack"
  name                  = "openrole-staging"
  environment           = "staging"
  domain                = "staging.openrole.example"
  admin_cidrs           = var.admin_cidrs
  ami_id                = var.ami_id
  instance_type         = "t3.small"
  backup_retention_days = 7
  images                = toset(["listings", "search", "matching", "ingestion", "applications", "notifications", "api", "web"])
}

output "repository_urls" {
  value = module.stack.repository_urls
}

output "backup_bucket" {
  value = module.stack.backup_bucket
}

output "artifact_bucket" {
  value = module.stack.artifact_bucket
}

output "public_ip" {
  value = module.stack.public_ip
}

output "record_names" {
  value = module.stack.record_names
}
