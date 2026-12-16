terraform {
  required_version = ">= 1.10, < 2.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.73.0" }
  }
}

provider "aws" {
  region              = var.region
  allowed_account_ids = [split(":", var.bootstrap_admin_role_arn)[4]]
  default_tags {
    tags = { Deployment = var.name, Purpose = "disposable-test", ManagedBy = "terraform" }
  }
}
