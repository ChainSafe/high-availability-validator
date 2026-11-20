variable "name" {
  type = string
  validation {
    condition     = startswith(var.name, "/")
    error_message = "Use an absolute Parameter Store path."
  }
}
variable "storage_kms_key_arn" { type = string }
variable "tags" {
  type    = map(string)
  default = {}
}
