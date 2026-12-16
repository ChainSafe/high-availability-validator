variable "name" {
  type = string
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{0,39}$", var.name))
    error_message = "Use a lowercase deployment name of at most 40 characters."
  }
}
variable "operator_role_arn" {
  description = "Existing DevOps IAM role allowed to assume this limited maintenance role."
  type        = string
  validation {
    condition     = can(regex("^arn:aws:iam::[0-9]{12}:role/[A-Za-z0-9_+=,.@/-]+$", var.operator_role_arn))
    error_message = "Supply an IAM role ARN, never an account-root or wildcard principal."
  }
}
variable "instance_arns" {
  description = "Exact EC2 instances on which this role may invoke the fixed status document."
  type        = set(string)
  validation {
    condition     = length(var.instance_arns) > 0 && alltrue([for arn in var.instance_arns : can(regex("^arn:aws:ec2:[a-z0-9-]+:[0-9]{12}:instance/i-[0-9a-f]+$", arn))])
    error_message = "Supply explicit EC2 instance ARNs without wildcards."
  }
}
