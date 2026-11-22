variable "name" { type = string }
variable "vpc_id" { type = string }
variable "nodes" {
  description = "Stable member names mapped to private subnets in three distinct AZs."
  type        = map(object({ subnet_id = string, availability_zone = string }))
  validation {
    condition     = length(var.nodes) == 3 && length(distinct([for node in var.nodes : node.availability_zone])) == 3 && length(distinct([for node in var.nodes : node.subnet_id])) == 3
    error_message = "Provide exactly three members in distinct subnets and availability zones."
  }
}
variable "layout" {
  description = "New deployments only. Changing an active deployment requires a safe migration."
  type        = string
  default     = "split"
  validation {
    condition     = contains(["split", "shared"], var.layout)
    error_message = "Choose split or shared."
  }
}
variable "trust_shared_host_administrators" {
  description = "Shared hosts trust parent administrators for database integrity; they cannot meet the stronger HSE operator-compromise objective."
  type        = bool
  default     = false
  validation {
    condition     = var.layout != "shared" || var.trust_shared_host_administrators
    error_message = "Shared placement requires explicit trust in combined-host administrators for database integrity."
  }
}
variable "signer_ami_id" { type = string }
variable "database_ami_id" {
  description = "Pinned AMI with PostgreSQL, Patroni and etcd prerequisites; required only for split placement."
  type        = string
  default     = null
  validation {
    condition     = var.layout != "split" || can(regex("^ami-[0-9a-f]+$", var.database_ami_id))
    error_message = "Split placement requires a pinned database AMI."
  }
}
variable "signer_instance_type" {
  type    = string
  default = "m6i.xlarge"
}
variable "database_instance_type" {
  type    = string
  default = "m6i.large"
}
variable "signer_instance_profile_name" { type = string }
variable "database_instance_profile_name" {
  description = "Separate protected database identity, with no signer bundle-release permission."
  type        = string
  validation {
    condition     = var.database_instance_profile_name != var.signer_instance_profile_name
    error_message = "Keep database and signer instance profiles distinct."
  }
}
variable "signer_security_group_ids" { type = set(string) }
variable "database_service_security_group_ids" {
  description = "Optional protected egress for backup/time/bootstrap services; cluster traffic is provided here."
  type        = set(string)
  default     = []
}
variable "host_disk_kms_key_arn" { type = string }
variable "database_kms_key_arn" {
  type = string
  validation {
    condition     = var.database_kms_key_arn != var.host_disk_kms_key_arn
    error_message = "Database volumes must use a key separate from disposable signer host disks."
  }
}
variable "enclave_cpu_count" {
  type    = number
  default = 2
  validation {
    condition     = var.enclave_cpu_count >= 2 && var.enclave_cpu_count % 2 == 0
    error_message = "This deployment reserves an even number of at least two enclave vCPUs."
  }
}
variable "enclave_memory_mib" {
  type    = number
  default = 2048
  validation {
    condition     = var.enclave_memory_mib >= 2048 && var.enclave_memory_mib % 2 == 0
    error_message = "Reserve at least 2048 MiB in whole 2 MiB units."
  }
}
variable "database_volume_gib" {
  type    = number
  default = 100
  validation {
    condition     = var.database_volume_gib >= 100 && floor(var.database_volume_gib) == var.database_volume_gib
    error_message = "Provide at least 100 GiB per database member."
  }
}
variable "termination_protection" {
  type    = bool
  default = true
}
variable "tags" {
  type    = map(string)
  default = {}
}

variable "postgres_engine_version" {
  description = "Reviewed major.minor PostgreSQL version that must be installed in the approved AMI."
  type        = string
  validation {
    condition     = can(regex("^[0-9]+[.][0-9]+$", var.postgres_engine_version))
    error_message = "Pin a major.minor PostgreSQL version."
  }
}
