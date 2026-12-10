variable "name" {
  description = "Unique name for this disposable test installation."
  type        = string
  default     = "test-signer"
  validation {
    condition     = can(regex("^test-[a-z0-9-]{1,30}$", var.name))
    error_message = "Use a test- prefixed lowercase deployment name, at most 35 characters."
  }
}

variable "ami_id" {
  description = "Reviewed standard AL2023 Arm64 AMI in us-east-2."
  type        = string
}

variable "bootstrap_admin_role_arn" {
  description = "Existing infrastructure administrator role for manual host bootstrap; root can also bootstrap."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]+$", var.bootstrap_admin_role_arn))
    error_message = "Supply the exact infrastructure administrator IAM role ARN."
  }
}
