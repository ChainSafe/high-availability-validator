variable "name" {
  description = "Alias suffix. This key is for service encryption, not bundle key release."
  type        = string
}
variable "description" {
  type    = string
  default = "Remote signer service encryption at rest"
}
variable "account_id" {
  description = "Account owning this key; must match the selected provider. Commercial AWS partition."
  type        = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "account_id must contain 12 digits."
  }
}
variable "tags" {
  type    = map(string)
  default = {}
}
