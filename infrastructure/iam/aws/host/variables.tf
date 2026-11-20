variable "name" {
  type = string
}
variable "permissions_boundary_arn" {
  description = "Optional organization-managed IAM permissions boundary."
  type        = string
  default     = null
}
variable "tags" {
  type    = map(string)
  default = {}
}
