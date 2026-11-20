variable "name" { type = string }
variable "provisioner_role_arns" {
  description = "External bootstrap execution roles; metadata and decommissioning only on a sealed HSE release key after creation. Never the publisher or DevOps."
  type        = set(string)
  validation {
    condition     = length(var.provisioner_role_arns) > 0 && alltrue([for arn in var.provisioner_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))])
    error_message = "Provide explicit provisioning role ARNs."
  }
}
variable "publisher_role_arns" {
  description = "Ciphertext publishers and image approvers. No plaintext decryption or policy editing."
  type        = set(string)
  validation {
    condition     = length(var.publisher_role_arns) > 0 && alltrue([for arn in var.publisher_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))]) && length(setintersection(var.publisher_role_arns, var.provisioner_role_arns)) == 0
    error_message = "Publishers must be explicit roles distinct from provisioning authority."
  }
}
variable "parent_role_arns" {
  description = "Exact runtime roles, disjoint from human operators and provisioners."
  type        = set(string)
  validation {
    condition     = length(var.parent_role_arns) > 0 && alltrue([for arn in var.parent_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))]) && length(setintersection(var.parent_role_arns, setunion(var.publisher_role_arns, var.provisioner_role_arns))) == 0
    error_message = "Runtime roles must be explicit and disjoint from publisher/provisioner roles."
  }
}
variable "mode" {
  description = "nitro seals the key policy and requires publisher approval plus attestation. trusted-host permits ordinary IAM decryption."
  type        = string
  default     = "nitro"
  validation {
    condition     = contains(["nitro", "trusted-host"], var.mode)
    error_message = "Choose nitro or trusted-host."
  }
}
variable "tags" {
  type    = map(string)
  default = {}
  validation {
    condition     = alltrue([for k in keys(var.tags) : lower(k) != "approvedimagesha384"])
    error_message = "Approval tags are owned by the publisher, never Terraform or provider default_tags."
  }
}
