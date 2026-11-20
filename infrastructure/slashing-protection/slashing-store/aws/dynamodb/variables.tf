variable "name" {
  description = "Regional slashing table name; one authority per validator set and network."
  type        = string
}
variable "kms_key_arn" {
  description = "Regional storage encryption key ARN, never the bundle release key."
  type        = string
}
variable "tags" {
  type    = map(string)
  default = {}
}
