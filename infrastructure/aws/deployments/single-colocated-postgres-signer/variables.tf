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
  description = "Reviewed standard AL2023 Arm64 AMI in the selected region."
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

variable "region" {
  description = "AWS region for this installation."
  type        = string
  default     = "us-east-2"
}
variable "runtime_directory" {
  description = "Absolute private controller directory containing application runtime inputs."
  type        = string
  validation {
    condition     = startswith(var.runtime_directory, "/")
    error_message = "Use an absolute controller path outside public source files."
  }
}
variable "availability_zones" {
  description = "Explicit ordered AZ placement; changing this can replace hosts."
  type        = list(string)
  default     = ["us-east-2a"]
  validation {
    condition     = length(var.availability_zones) == 1 && length(toset(var.availability_zones)) == 1 && alltrue([for az in var.availability_zones : startswith(az, var.region)])
    error_message = "Provide 1 distinct availability zone(s) in the selected region."
  }
}
