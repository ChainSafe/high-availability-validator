variable "name" {
  type = string
}
variable "ami_id" {
  description = "Admin-approved, pinned AMI with signer/runtime prerequisites. No dynamic latest lookup."
  type        = string
}
variable "instance_type" {
  description = "Choose an enclave-capable type with sufficient parent/enclave CPU and memory for Nitro."
  type        = string
  default     = "m6i.xlarge"
}
variable "subnet_id" {
  description = "Private subnet with routes/endpoints for the chosen backends."
  type        = string
}
variable "security_group_ids" {
  description = "Admin-managed groups; DevOps cannot change network exposure."
  type        = set(string)
}
variable "instance_profile_name" {
  description = "Admin-provisioned runtime profile."
  type        = string
}
variable "ebs_kms_key_arn" {
  description = "Dedicated host-disk key; never a store or bundle key."
  type        = string
}
variable "mode" {
  type    = string
  default = "nitro"
  validation {
    condition     = contains(["nitro", "trusted-host"], var.mode)
    error_message = "mode must be nitro or trusted-host."
  }
}
variable "tags" {
  type    = map(string)
  default = {}
}

variable "termination_protection" {
  description = "Default on; explicitly disable before planned replacement/decommissioning."
  type        = bool
  default     = true
}
