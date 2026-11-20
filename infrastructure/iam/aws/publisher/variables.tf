variable "name" { type = string }
variable "role_name" { type = string }
variable "region" { type = string }
variable "release_key_arns" {
  type = set(string)
  validation {
    condition     = length(var.release_key_arns) > 0 && !contains(var.release_key_arns, var.storage_kms_key_arn)
    error_message = "Provide release keys distinct from the outer storage key."
  }
}
variable "secretsmanager_secret_arns" { type = set(string) }
variable "ssm_parameter_arns" { type = set(string) }
variable "storage_kms_key_arn" { type = string }
