variable "deployment" {
  description = "Non-secret deployment contract exported by the admin foundation root. IAM remains the authorization boundary."
  type = object({
    name                  = string
    region                = string
    account_id            = string
    devops_role_arn       = string
    mode                  = string
    ami_id                = string
    subnet_ids            = map(string)
    security_group_ids    = set(string)
    instance_profile_name = string
    ebs_kms_key_arn       = string
  })
}
variable "instance_type" {
  type    = string
  default = "m6i.xlarge"
}

variable "termination_protection" {
  type    = bool
  default = true
}
