variable "name" {
  description = "Regional history table name; uses the signer library pk/sk schema."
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
