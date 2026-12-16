variable "name" {
  description = "Unique cluster name, also used for its supporting resources and final snapshot."
  type        = string

  validation {
    condition     = length(var.name) <= 40 && can(regex("^[a-z][a-z0-9]*(-[a-z0-9]+)*$", var.name))
    error_message = "Use at most 40 lowercase letters, digits, and single hyphens, starting with a letter."
  }
}

variable "vpc_id" {
  description = "VPC containing the database subnets and client security group."
  type        = string
}

variable "subnet_ids" {
  description = "Exactly three private subnets, one in each of three AZs in the provider's region."
  type        = list(string)

  validation {
    condition     = length(var.subnet_ids) == 3 && length(distinct(var.subnet_ids)) == 3
    error_message = "Supply exactly three distinct subnet IDs."
  }
}

variable "client_security_group_id" {
  description = "Security group attached to the clients allowed to connect on TCP 5432."
  type        = string
}

variable "instance_class" {
  description = "Instance class for all three RDS Multi-AZ cluster members."
  type        = string
  default     = "db.m6gd.xlarge"
}

variable "allocated_storage" {
  description = "Storage in GiB; io2 with 3,000 provisioned IOPS is fixed for this initial module."
  type        = number
  default     = 100

  validation {
    condition     = var.allocated_storage >= 100 && var.allocated_storage <= 6000 && floor(var.allocated_storage) == var.allocated_storage
    error_message = "Storage must be a whole number from 100 to 6000 GiB (compatible with 3000 io2 IOPS)."
  }
}
