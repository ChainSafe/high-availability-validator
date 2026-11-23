variable "name" {
  description = "Prefix for this disposable installation's tables."
  type        = string
  validation {
    condition     = can(regex("^test-[a-z0-9-]{1,25}$", var.name))
    error_message = "Use a test- prefixed name of at most 30 characters."
  }
}
