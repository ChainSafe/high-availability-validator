variable "name" {
  description = "Stable DNS-style name for one host."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,39}$", var.name))
    error_message = "Use a lowercase host name of at most 40 characters."
  }
}

variable "ami_id" {
  description = "Explicit, reviewed standard Amazon Linux 2023 Arm64 AMI ID. No moving latest-image lookup."
  type        = string
}

variable "subnet_id" {
  description = "Private subnet in the deployment VPC."
  type        = string
}

variable "private_ip" {
  description = "Reserved private IPv4 address; reuse this value when composing PostgreSQL topology."
  type        = string
  validation {
    condition     = can(cidrnetmask("${var.private_ip}/32"))
    error_message = "private_ip must be an IPv4 address."
  }
}

variable "security_group_ids" {
  description = "Deployment-owned workload and bootstrap egress groups. Do not permit SSH ingress."
  type        = list(string)
  validation {
    condition     = length(var.security_group_ids) > 0
    error_message = "Supply at least one explicit security group."
  }
}

variable "data_volume_size_gib" {
  description = "Optional persistent gp3 data volume; use 100 initially for PostgreSQL and null for signer-only hosts."
  type        = number
  default     = null
  validation {
    condition     = var.data_volume_size_gib == null ? true : var.data_volume_size_gib >= 100 && var.data_volume_size_gib <= 16384 && floor(var.data_volume_size_gib) == var.data_volume_size_gib
    error_message = "Use null or an integer data volume size between 100 and 16384 GiB."
  }
}

variable "enclave_enabled" {
  description = "Enable Nitro Enclaves capability; false only for the standalone file signer."
  type        = bool
  default     = true
}
