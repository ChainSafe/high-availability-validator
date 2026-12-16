variable "name" {
  description = "Unique disposable test installation name."
  type        = string
  default     = "test-dynamodb"
  validation {
    condition     = can(regex("^test-[a-z0-9-]{1,23}$", var.name))
    error_message = "Use a test- prefixed lowercase name, at most 28 characters."
  }
}
variable "ami_id" {
  description = "Reviewed Amazon-owned standard AL2023 Arm64 AMI in the selected region."
  type        = string
}
variable "bootstrap_admin_role_arn" {
  description = "Existing same-account role used for initial manual bootstrap."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]+$", var.bootstrap_admin_role_arn))
    error_message = "Supply the exact infrastructure administrator role ARN."
  }
}

variable "deletion_protection_enabled" {
  description = "Protect the store tables; disable in a separate apply only for deliberate teardown."
  type        = bool
  default     = true
}

variable "prune_history" {
  description = "Grant history deletion to the bundle's store user."
  type        = bool
  default     = true
}

variable "enclave_measurements" {
  description = "Approved nitro-cli Measurements object (PCR0, PCR1, PCR2); never debug measurements."
  type        = object({ PCR0 = string, PCR1 = string, PCR2 = string })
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
