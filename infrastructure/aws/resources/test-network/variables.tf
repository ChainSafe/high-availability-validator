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
    condition     = var.availability_zones == tolist(["us-east-2a"]) || var.availability_zones == tolist(["us-east-2a", "us-east-2b", "us-east-2c"])
    error_message = "Test networks use us-east-2a or all three us-east-2 AZs."
  }
}
