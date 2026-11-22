variable "name" {
  description = "Short deployment identifier used in names and IAM ownership tags."
  type        = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,19}$", var.name)) && !strcontains(var.name, "--") && !endswith(var.name, "-")
    error_message = "Use 2-20 lowercase letters, digits or single hyphens; start with a letter and do not end with a hyphen."
  }
}
variable "region" { type = string }
variable "account_id" { type = string }
variable "provisioner_role_arn" { type = string }
variable "devops_role_arn" { type = string }
variable "devops_role_name" { type = string }
variable "approved_ami_ids" { type = set(string) }
variable "mode" {
  type    = string
  default = "nitro"
  validation {
    condition     = contains(["nitro", "trusted-host"], var.mode)
    error_message = "Choose nitro or trusted-host."
  }
}
variable "slashing_backend" {
  type    = string
  default = "dynamodb"
  validation {
    condition     = contains(["dynamodb", "s3", "postgres"], var.slashing_backend)
    error_message = "Choose dynamodb, s3 or postgres."
  }
}
variable "history_backend" {
  type    = string
  default = "s3"
  validation {
    condition     = contains(["dynamodb", "s3", "postgres"], var.history_backend)
    error_message = "Choose dynamodb, s3 or postgres."
  }
}
variable "postgres_engine_version" {
  description = "Explicit major.minor release available in the region; required when either store uses PostgreSQL."
  type        = string
  default     = null
  validation {
    condition     = (var.slashing_backend == "postgres" || var.history_backend == "postgres") ? can(regex("^[0-9]+[.][0-9]+$", var.postgres_engine_version)) : true
    error_message = "Set postgres_engine_version to an explicit major.minor version."
  }
}
variable "postgres_hosting" {
  description = "Retain managed RDS or provision a handoff for a separate EC2 PostgreSQL cluster root. Never use this to migrate live keys."
  type        = string
  default     = "rds"
  validation {
    condition     = contains(["rds", "ec2"], var.postgres_hosting)
    error_message = "Choose rds or ec2 PostgreSQL hosting."
  }
  validation {
    condition     = var.postgres_hosting != "ec2" || ((var.slashing_backend == "postgres" || var.history_backend == "postgres") && var.mode == "nitro" && length(var.subnets) == 3 && length(distinct([for subnet in var.subnets : subnet.availability_zone])) == 3)
    error_message = "EC2 PostgreSQL requires a PostgreSQL store, Nitro mode, and exactly three distinct availability zones."
  }
}
variable "database_ami_id" {
  description = "Pinned PostgreSQL/Patroni/etcd AMI for split EC2 hosts; shared mode uses the approved signer AMI with those prerequisites."
  type        = string
  default     = null
  validation {
    condition     = var.database_ami_id == null || can(regex("^ami-[0-9a-f]+$", var.database_ami_id))
    error_message = "A supplied database AMI must be a pinned AMI ID; split placement requires it."
  }
}
variable "vpc_cidr" {
  type    = string
  default = "10.20.0.0/16"
}
variable "subnets" {
  type = map(object({ availability_zone = string, private_cidr = string, public_cidr = string }))
}
variable "client_cidrs" { type = set(string) }
variable "enable_nat" {
  type    = bool
  default = false
}
variable "extra_egress" {
  type    = map(object({ cidr = string, protocol = string, port = number }))
  default = {}
}

variable "approved_snapshot_ids" { type = set(string) }

variable "publisher_role_arn" {
  type = string
  validation {
    condition     = length(distinct([var.publisher_role_arn, var.devops_role_arn, var.provisioner_role_arn])) == 3
    error_message = "Publisher, DevOps and external provisioner must be different roles."
  }
}
variable "publisher_role_name" {
  type = string
  validation {
    condition     = var.publisher_role_name == reverse(split("/", var.publisher_role_arn))[0]
    error_message = "Publisher name must match the publisher ARN."
  }
}
variable "credential_issuer_role_arns" {
  description = "Optional protected attestation-aware broker identities. Never a human, parent host or deployment role. Empty disables store-role assumption. No broker is deployed here."
  type        = set(string)
  default     = []
  validation {
    condition     = length(setintersection(var.credential_issuer_role_arns, toset([var.publisher_role_arn, var.devops_role_arn, var.provisioner_role_arn]))) == 0
    error_message = "Human operators and provisioning roles cannot issue enclave store sessions."
  }
}
variable "secret_locations" {
  description = "Independent ciphertext objects and independent inner release keys. Add key-group names as needed."
  type        = map(string)
  default = {
    validator-keys    = "secrets-manager"
    safety-config     = "secrets-manager"
    store-credentials = "secrets-manager"
    api-tls           = "ssm"
    api-auth          = "ssm"
  }
  validation {
    condition     = length(var.secret_locations) > 0 && alltrue([for name, location in var.secret_locations : can(regex("^[a-z][a-z0-9-]+$", name)) && contains(["ssm", "secrets-manager"], location)])
    error_message = "Provide named secret objects with location ssm or secrets-manager."
  }
}
