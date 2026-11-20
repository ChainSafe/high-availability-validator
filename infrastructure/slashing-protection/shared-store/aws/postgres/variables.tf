variable "name" {
  type = string
}
variable "vpc_id" {
  type = string
}
variable "subnet_ids" {
  description = "Private subnets in at least two distinct availability zones."
  type        = set(string)
  validation {
    condition     = length(var.subnet_ids) >= 2
    error_message = "At least two private subnets are required for Multi-AZ RDS."
  }
}
variable "client_cidrs" {
  description = "IPv4 signer or routed operator network ranges; no public database ingress."
  type        = set(string)
  validation {
    condition     = alltrue([for cidr in var.client_cidrs : can(cidrnetmask(cidr)) && cidr != "0.0.0.0/0"])
    error_message = "Use explicit IPv4 client networks, never 0.0.0.0/0."
  }
}
variable "engine_version" {
  description = "Explicit RDS PostgreSQL major.minor version available in the target region."
  type        = string
  validation {
    condition     = can(regex("^[0-9]+\\.[0-9]+$", var.engine_version))
    error_message = "Pin a major.minor PostgreSQL version."
  }
}
variable "instance_class" {
  type    = string
  default = "db.m7g.large"
}
variable "max_allocated_storage" {
  type    = number
  default = 1000
  validation {
    condition     = var.max_allocated_storage >= 20
    error_message = "Maximum storage must be at least 20 GiB."
  }
}
variable "kms_key_arn" {
  description = "RDS storage and managed-admin-secret encryption key."
  type        = string
}
variable "iam_authentication_enabled" {
  description = "Optional future integration; requires rds_iam SQL grants and refreshing tokens on new connections."
  type        = bool
  default     = false
}
variable "tags" {
  type    = map(string)
  default = {}
}
