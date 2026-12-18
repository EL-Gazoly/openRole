variable "name" {
  type = string
}

variable "backup_retention_days" {
  type    = number
  default = 14

  validation {
    condition     = var.backup_retention_days >= 7
    error_message = "Backups must be kept at least 7 days."
  }
}

variable "tags" {
  type = map(string)
}

locals {
  buckets = toset(["backups", "artifacts"])
}

resource "aws_s3_bucket" "this" {
  for_each = local.buckets
  bucket   = "${var.name}-${each.key}"
  tags     = var.tags
}

resource "aws_s3_bucket_versioning" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "this" {
  for_each                = aws_s3_bucket.this
  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  for_each = aws_s3_bucket.this
  bucket   = each.value.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "backups" {
  bucket = aws_s3_bucket.this["backups"].id

  rule {
    id     = "expire-old-backups"
    status = "Enabled"

    filter {}

    expiration {
      days = var.backup_retention_days
    }

    noncurrent_version_expiration {
      noncurrent_days = var.backup_retention_days
    }
  }
}

output "backup_bucket" {
  value = aws_s3_bucket.this["backups"].bucket
}

output "artifact_bucket" {
  value = aws_s3_bucket.this["artifacts"].bucket
}

output "bucket_arns" {
  value = [for b in aws_s3_bucket.this : b.arn]
}
