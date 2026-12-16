variable "name" {
  description = "Unique, stable name for this PostgreSQL and etcd cluster."
  type        = string

  validation {
    condition     = length(var.name) <= 40 && can(regex("^[a-z][a-z0-9]*(-[a-z0-9]+)*$", var.name))
    error_message = "Use at most 40 lowercase letters, digits, and single hyphens, starting with a letter."
  }
}

variable "vpc_id" {
  description = "VPC containing the three database hosts and the client security group."
  type        = string
}

variable "nodes" {
  description = "Three stable node names mapped to caller-reserved private IPv4 addresses and subnets."
  type = map(object({
    private_ip = string
    subnet_id  = string
  }))

  validation {
    condition     = length(var.nodes) == 3 && length(distinct([for node in var.nodes : node.private_ip])) == 3 && length(distinct([for node in var.nodes : node.subnet_id])) == 3
    error_message = "Supply exactly three nodes with different private IP addresses and subnet IDs."
  }
  validation {
    condition     = alltrue([for name, node in var.nodes : can(regex("^[a-z][a-z0-9-]{0,39}$", name)) && can(cidrnetmask("${node.private_ip}/32"))])
    error_message = "Node names must be lowercase DNS labels of at most 40 characters, and private_ip must be IPv4."
  }
}

variable "client_security_group_id" {
  description = "Security group whose members may connect to PostgreSQL on TCP 5432."
  type        = string
}
