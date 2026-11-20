variable "name" {
  type = string
}
variable "credential_issuer_role_arns" {
  description = "Protected attestation-aware broker roles only. Empty disables assumption. Never use human or parent identities."
  type        = set(string)
  validation {
    condition     = alltrue([for arn in var.credential_issuer_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))])
    error_message = "Explicit credential issuer IAM role ARNs are required; no account-wide trust."
  }
}
variable "access_policies" {
  description = "Named, resource-scoped policy JSON documents produced by store modules and the composition root."
  type        = map(string)
}
variable "external_id" {
  description = "Optional confused-deputy protection for an external broker; not a secret."
  type        = string
  default     = null
}
variable "permissions_boundary_arn" {
  type    = string
  default = null
}
variable "tags" {
  type    = map(string)
  default = {}
}
