variable "name" { type = string }
variable "region" { type = string }
variable "account_id" { type = string }
variable "bootstrap_role_arn" {
  description = "Pre-existing privileged role used only by identity administrators to bootstrap these operator roles."
  type        = string
}
variable "publisher_federation_role_arns" { type = set(string) }
variable "devops_federation_role_arns" { type = set(string) }
variable "publisher_permissions_boundary_arn" {
  type    = string
  default = null
}
