variable "deployment" {
  description = "Non-secret protected-foundation handoff. This root runs as the trusted database provisioner, not the everyday signer DevOps role."
  type = object({
    name                           = string
    region                         = string
    account_id                     = string
    provisioner_role_arn           = string
    vpc_id                         = string
    nodes                          = map(object({ subnet_id = string, availability_zone = string }))
    signer_ami_id                  = string
    postgres_engine_version        = string
    database_ami_id                = optional(string)
    signer_security_group_ids      = set(string)
    signer_instance_profile_name   = string
    database_instance_profile_name = string
    host_disk_kms_key_arn          = string
    database_kms_key_arn           = string
  })
  nullable = false
}
variable "layout" {
  type    = string
  default = "split"
}
variable "trust_shared_host_administrators" {
  type    = bool
  default = false
}
variable "signer_instance_type" {
  type    = string
  default = "m6i.xlarge"
}
variable "database_instance_type" {
  type    = string
  default = "m6i.large"
}
variable "database_service_security_group_ids" {
  type    = set(string)
  default = []
}
variable "termination_protection" {
  type    = bool
  default = true
}
variable "database_volume_gib" {
  type    = number
  default = 100
}
