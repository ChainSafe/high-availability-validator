variable "bucket_name" {
  description = "Globally unique general-purpose bucket name."
  type        = string
}
variable "prefix" {
  description = "Backend prefix before its built-in history/ path; empty or ending in /."
  type        = string
  default     = ""
  validation {
    condition     = var.prefix == "" || (endswith(var.prefix, "/") && !startswith(var.prefix, "/") && !strcontains(var.prefix, "*") && !strcontains(var.prefix, "?"))
    error_message = "Use an empty prefix or a relative prefix ending in /, without IAM wildcards."
  }
}
variable "kms_key_arn" {
  description = "Storage encryption key ARN in the bucket region."
  type        = string
}
variable "tags" {
  type    = map(string)
  default = {}
}
