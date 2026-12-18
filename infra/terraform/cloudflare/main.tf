terraform {
  required_version = ">= 1.9"

  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.0"
    }
  }
}

variable "zone_id" {
  type = string
}

variable "origin_ip" {
  type        = string
  description = "Public IP of the k3s host, from the production environment's public_ip output."
}

variable "site_host" {
  type        = string
  description = "Public hostname that serves the Next.js site, for example openrole.example."
}

variable "proxied_hosts" {
  type    = set(string)
  default = ["@", "api", "www"]
}

provider "cloudflare" {}

resource "cloudflare_dns_record" "host" {
  for_each = var.proxied_hosts
  zone_id  = var.zone_id
  name     = each.key
  type     = "A"
  content  = var.origin_ip
  ttl      = 1
  proxied  = true
}

resource "cloudflare_zone_setting" "ssl" {
  zone_id    = var.zone_id
  setting_id = "ssl"
  value      = "strict"
}

resource "cloudflare_zone_setting" "always_https" {
  zone_id    = var.zone_id
  setting_id = "always_use_https"
  value      = "on"
}

resource "cloudflare_ruleset" "html_cache" {
  zone_id = var.zone_id
  name    = "openrole html cache"
  kind    = "zone"
  phase   = "http_request_cache_settings"

  rules = [
    {
      description = "Search with free text is never cached"
      expression  = "(http.host eq \"${var.site_host}\" and http.request.uri.query contains \"q=\")"
      action      = "set_cache_settings"
      action_parameters = {
        cache = false
      }
    },
    {
      description = "Cache HTML, sitemaps and robots; the origin's s-maxage sets the edge TTL"
      expression  = "(http.host eq \"${var.site_host}\")"
      action      = "set_cache_settings"
      action_parameters = {
        cache = true
        edge_ttl = {
          mode = "respect_origin"
        }
        browser_ttl = {
          mode = "respect_origin"
        }
      }
    },
  ]
}
