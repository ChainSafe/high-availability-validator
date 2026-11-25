variable "name" {
  description = "Prefix for this disposable installation's tables."
  type        = string
  validation {
    condition     = can(regex("^test-[a-z0-9-]{1,25}$", var.name))
    error_message = "Use a test- prefixed name of at most 30 characters."
  }
}

variable "deletion_protection_enabled" {
  description = "Protect both tables. Disable deliberately in a separate apply before test teardown."
  type        = bool
  default     = true
}

variable "prune_history" {
  description = "Allow the signer to delete expired history segments; never slashing records."
  type        = bool
  default     = true
}
