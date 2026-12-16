variable "aws_account_id" {
  description = "Expected AWS account; set in ignored terraform.tfvars.json."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "Supply the expected twelve-digit account ID."
  }
}

variable "state_bucket_name" {
  description = "Existing or deliberately bootstrapped state bucket; never rename a live bucket."
  type        = string
  validation {
    condition     = length(var.state_bucket_name) >= 3 && length(var.state_bucket_name) <= 63 && can(regex("^[a-z0-9][a-z0-9.-]*[a-z0-9]$", var.state_bucket_name))
    error_message = "Supply a valid S3 bucket name."
  }
}

variable "bootstrap_admin_role_arn" {
  description = "Exact same-account infrastructure administrator role; supplied locally."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::${var.aws_account_id}:role/[A-Za-z0-9_+=,.@/-]+$", var.bootstrap_admin_role_arn))
    error_message = "Supply an administrator role ARN in the expected account."
  }
}

variable "region" {
  description = "AWS region for the operator's state bucket."
  type        = string
  default     = "us-east-2"
}
