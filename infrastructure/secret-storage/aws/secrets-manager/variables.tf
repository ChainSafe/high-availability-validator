variable "name" {
  description = "Secret container name. Instantiate once per bundle (64 KiB maximum per value)."
  type        = string
}
variable "storage_kms_key_arn" {
  description = "Secrets Manager encryption key; separate from the attestation-gated bundle key."
  type        = string
}
variable "tags" {
  type    = map(string)
  default = {}
}
