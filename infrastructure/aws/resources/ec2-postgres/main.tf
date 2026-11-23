data "aws_subnet" "database" {
  for_each = var.nodes
  id       = each.value.subnet_id
}

data "aws_security_group" "client" {
  id = var.client_security_group_id
}

resource "aws_security_group" "database" {
  name_prefix = "${var.name}-postgres-"
  description = "Three-node PostgreSQL, Patroni, and etcd cluster"
  vpc_id      = var.vpc_id

  lifecycle {
    precondition {
      condition     = length(toset([for subnet in data.aws_subnet.database : subnet.availability_zone])) == 3
      error_message = "The database nodes must occupy three different Availability Zones."
    }
    precondition {
      condition     = alltrue([for subnet in data.aws_subnet.database : subnet.vpc_id == var.vpc_id]) && data.aws_security_group.client.vpc_id == var.vpc_id
      error_message = "All database subnets and the client security group must belong to vpc_id."
    }
    precondition {
      condition     = alltrue([for name, node in var.nodes : cidrhost("${node.private_ip}/${split("/", data.aws_subnet.database[name].cidr_block)[1]}", 0) == cidrhost(data.aws_subnet.database[name].cidr_block, 0)])
      error_message = "Every node address must be inside its assigned subnet."
    }
  }
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = var.client_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "cluster" {
  for_each = toset(["2379", "2380", "5432", "8008"])

  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.key)
  to_port                      = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "cluster" {
  for_each = toset(["2379", "2380", "5432", "8008"])

  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.key)
  to_port                      = tonumber(each.key)
}
