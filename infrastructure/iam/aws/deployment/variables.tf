variable "name" {
  description = "Deployment tag used to scope host maintenance permissions."
  type        = string
}
variable "region" {
  type = string
}
variable "account_id" {
  type = string
}
variable "devops_role_name" {
  description = "Dedicated DevOps role created by the protected bootstrap."
  type        = string
}
variable "approved_ami_ids" {
  description = "AMI IDs reviewed for the host platform. New AMIs require a protected foundation update."
  type        = set(string)
  validation {
    condition     = length(var.approved_ami_ids) > 0
    error_message = "At least one approved AMI is required."
  }
}
variable "subnet_ids" {
  type = set(string)
}
variable "security_group_ids" {
  type = set(string)
}
variable "host_role_arn" {
  type = string
}
variable "instance_profile_arn" {
  type = string
}
variable "ebs_kms_key_arn" {
  type = string
}

variable "approved_snapshot_ids" {
  description = "EBS snapshots belonging to approved AMIs; do not authorize arbitrary account snapshots."
  type        = set(string)
  validation {
    condition     = length(var.approved_snapshot_ids) > 0
    error_message = "Provide snapshot IDs for approved AMIs."
  }
}

variable "dynamodb_table_arns" {
  type    = set(string)
  default = []
}
variable "postgres_instance_arns" {
  type    = set(string)
  default = []
}
