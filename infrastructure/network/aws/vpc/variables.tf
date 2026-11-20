variable "name" {
  type = string
}
variable "region" {
  description = "Must match the AWS provider region."
  type        = string
}
variable "cidr" {
  type = string
}
variable "subnets" {
  description = "At least two distinct AZs. Public CIDRs are used only when NAT is enabled."
  type = map(object({
    availability_zone = string
    private_cidr      = string
    public_cidr       = string
  }))
  validation {
    condition     = length(distinct([for subnet in var.subnets : subnet.availability_zone])) >= 2
    error_message = "Provide subnets in at least two distinct availability zones."
  }
}
variable "client_cidrs" {
  description = "Private/routed validator client networks for TCP 9000. TLS terminates at the signer."
  type        = set(string)
  validation {
    condition     = alltrue([for cidr in var.client_cidrs : can(cidrnetmask(cidr)) && cidr != "0.0.0.0/0"])
    error_message = "Use explicit IPv4 client networks, never 0.0.0.0/0."
  }
}
variable "enable_nat" {
  description = "Create per-AZ NAT for external services. Also configure extra_egress; default is endpoint-only access."
  type        = bool
  default     = false
}
variable "extra_egress" {
  description = "Explicit external destinations, e.g. cross-cloud database TLS or authenticated time sources."
  type = map(object({
    cidr     = string
    protocol = string
    port     = number
  }))
  default = {}
}
variable "tags" {
  type    = map(string)
  default = {}
}
