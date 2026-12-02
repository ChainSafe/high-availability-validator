terraform {
  required_version = ">= 1.10, < 2.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.73.0" }
  }
}

provider "aws" {
  region              = "us-east-2"
  allowed_account_ids = [var.aws_account_id]
  default_tags {
    tags = { Deployment = "terraform-state", Purpose = "persistent-infrastructure", ManagedBy = "terraform" }
  }
}
