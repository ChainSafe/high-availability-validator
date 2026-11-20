variable "name" {
  type = string
}
variable "publisher_federation_role_arns" {
  description = "Existing human-only federation roles. Enforce MFA, restricted membership and short sessions at the identity provider."
  type        = set(string)
  validation {
    condition     = length(var.publisher_federation_role_arns) > 0 && alltrue([for arn in var.publisher_federation_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))])
    error_message = "Explicit publisher federation role ARNs are required."
  }
}
variable "devops_federation_role_arns" {
  description = "Existing deployment SSO or tightly scoped CI federation roles; must be disjoint from publisher trust."
  type        = set(string)
  validation {
    condition     = length(var.devops_federation_role_arns) > 0 && alltrue([for arn in var.devops_federation_role_arns : can(regex("^arn:aws:iam::[0-9]{12}:role/.+$", arn))]) && length(setintersection(var.publisher_federation_role_arns, var.devops_federation_role_arns)) == 0
    error_message = "Use explicit DevOps federation roles distinct from the publisher federation roles."
  }
}
variable "publisher_permissions_boundary_arn" {
  description = "Optional organization-controlled boundary restricting the publisher role. "
  type        = string
  default     = null
}
variable "tags" {
  type    = map(string)
  default = {}
}
