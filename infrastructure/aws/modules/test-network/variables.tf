variable "name" {
  type = string
  validation {
    condition     = can(regex("^test-[a-z0-9-]{1,23}$", var.name))
    error_message = "Use a test- prefixed name of at most 28 characters to fit the S3 bucket prefix."
  }
}
variable "bootstrap_admin_role_arn" { type = string }
variable "availability_zones" {
  type = list(string)
  validation {
    condition     = contains([1, 3], length(var.availability_zones)) && length(toset(var.availability_zones)) == length(var.availability_zones)
    error_message = "Test networks require one or three distinct availability zones."
  }
}
