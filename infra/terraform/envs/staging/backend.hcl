bucket                      = "openrole-tfstate"
key                         = "staging/terraform.tfstate"
region                      = "eu-central-1"
endpoints                   = { s3 = "http://localhost:4566" }
use_path_style              = true
use_lockfile                = true
skip_credentials_validation = true
skip_requesting_account_id  = true
skip_metadata_api_check     = true
skip_region_validation      = true
