variable "domain" {
  type = string
}

variable "ip" {
  type = string
}

variable "hosts" {
  type    = set(string)
  default = ["@", "api", "www"]
}

variable "tags" {
  type = map(string)
}

resource "aws_route53_zone" "this" {
  name = var.domain
  tags = var.tags
}

resource "aws_route53_record" "host" {
  for_each = var.hosts
  zone_id  = aws_route53_zone.this.zone_id
  name     = each.key == "@" ? var.domain : "${each.key}.${var.domain}"
  type     = "A"
  ttl      = 300
  records  = [var.ip]
}

output "zone_id" {
  value = aws_route53_zone.this.zone_id
}

output "record_names" {
  value = [for r in aws_route53_record.host : r.name]
}
