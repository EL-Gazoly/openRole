variable "name" {
  type = string
}

variable "environment" {
  type = string
}

variable "domain" {
  type = string
}

variable "admin_cidrs" {
  type = list(string)
}

variable "ami_id" {
  type = string
}

variable "instance_type" {
  type = string
}

variable "backup_retention_days" {
  type = number
}

variable "images" {
  type = set(string)
}

locals {
  tags = {
    Project     = "openrole"
    Environment = var.environment
    ManagedBy   = "terraform"
  }
}

module "network" {
  source      = "../network"
  name        = var.name
  admin_cidrs = var.admin_cidrs
  tags        = local.tags
}

module "registry" {
  source       = "../registry"
  name         = var.name
  repositories = var.images
  tags         = local.tags
}

module "storage" {
  source                = "../storage"
  name                  = var.name
  backup_retention_days = var.backup_retention_days
  tags                  = local.tags
}

module "iam" {
  source        = "../iam"
  name          = var.name
  registry_arns = module.registry.repository_arns
  bucket_arns   = module.storage.bucket_arns
  tags          = local.tags
}

module "compute" {
  source            = "../compute"
  name              = var.name
  subnet_id         = module.network.subnet_id
  security_group_id = module.network.security_group_id
  instance_type     = var.instance_type
  ami_id            = var.ami_id
  tags              = local.tags
}

module "dns" {
  source = "../dns"
  domain = var.domain
  ip     = module.compute.public_ip
  tags   = local.tags
}

output "repository_urls" {
  value = module.registry.repository_urls
}

output "backup_bucket" {
  value = module.storage.backup_bucket
}

output "artifact_bucket" {
  value = module.storage.artifact_bucket
}

output "ci_user_name" {
  value = module.iam.ci_user_name
}

output "public_ip" {
  value = module.compute.public_ip
}

output "record_names" {
  value = module.dns.record_names
}
