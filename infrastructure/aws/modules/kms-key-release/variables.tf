variable "name" {
  description = "Deployment name used to identify the bundle key."
  type        = string
}

variable "admin_arn" {
  description = "Independent same-account IAM role/user that manages this key and runs Terraform."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:(role|user)/[A-Za-z0-9_+=,.@/-]+$", var.admin_arn))
    error_message = "Supply an IAM role or user ARN, not an account root or role session."
  }
}

variable "parent_role_arns" {
  description = "Parent IAM role ARNs keyed by stable deployment host names."
  type        = map(string)
  validation {
    condition     = length(var.parent_role_arns) > 0 && alltrue([for arn in values(var.parent_role_arns) : can(regex("^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]+$", arn))])
    error_message = "Supply at least one parent IAM role ARN."
  }
}

variable "measurements" {
  description = "Measurements from the approved nitro-cli build-enclave or describe-eif output."
  type        = object({ PCR0 = string, PCR1 = string, PCR2 = string })
  validation {
    condition     = alltrue([for pcr in values(var.measurements) : can(regex("^[0-9a-fA-F]{96}$", pcr)) && pcr != join("", [for i in range(96) : "0"])])
    error_message = "PCR0, PCR1 and PCR2 must be nonzero SHA-384 hex digests; debug measurements are forbidden."
  }
}
