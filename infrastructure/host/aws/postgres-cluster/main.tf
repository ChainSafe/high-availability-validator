locals {
  tags           = merge(var.tags, { Deployment = var.name })
  database_hosts = var.layout == "shared" ? module.signer : module.database
}

data "aws_ec2_instance_type" "signer" {
  instance_type = var.signer_instance_type
}
data "aws_ami" "signer" {
  filter {
    name   = "image-id"
    values = [var.signer_ami_id]
  }
}
data "aws_ec2_instance_type" "database" {
  count         = var.layout == "split" ? 1 : 0
  instance_type = var.database_instance_type
}
data "aws_ami" "database" {
  count = var.layout == "split" ? 1 : 0
  filter {
    name   = "image-id"
    values = [var.database_ami_id]
  }
}
data "aws_subnet" "member" {
  for_each = var.nodes
  id       = each.value.subnet_id
}

# Keep topology changes from silently redirecting existing keys to another set of hosts.
resource "terraform_data" "placement" {
  triggers_replace = [var.layout]
  lifecycle {
    prevent_destroy = true
    precondition {
      condition     = contains(data.aws_ec2_instance_type.signer.supported_architectures, data.aws_ami.signer.architecture)
      error_message = "The signer AMI architecture must match the selected instance type. Graviton requires an ARM AMI and EIF."
    }
    precondition {
      condition     = var.layout == "split" ? (contains(data.aws_ec2_instance_type.database[0].supported_architectures, data.aws_ami.database[0].architecture) && data.aws_ec2_instance_type.database[0].default_vcpus >= 2 && data.aws_ec2_instance_type.database[0].memory_size >= 8192) : true
      error_message = "Split database hosts need a matching AMI and at least 2 vCPUs and 8 GiB."
    }
    precondition {
      condition     = alltrue([for name, subnet in data.aws_subnet.member : subnet.vpc_id == var.vpc_id && subnet.availability_zone == var.nodes[name].availability_zone])
      error_message = "Actual subnet placement must match the specified VPC and availability zones."
    }
    precondition {
      condition     = data.aws_ec2_instance_type.signer.nitro_enclaves_support == "supported" && data.aws_ec2_instance_type.signer.default_vcpus >= var.enclave_cpu_count + 2 && data.aws_ec2_instance_type.signer.memory_size >= var.enclave_memory_mib + 12288
      error_message = "Signer parents must support Nitro and leave at least 2 vCPUs and 12 GiB outside the enclave."
    }
  }
}

resource "aws_security_group" "signer" {
  name_prefix = "${var.name}-signer-db-"
  description = "Signer access to the authoritative PostgreSQL cluster"
  vpc_id      = var.vpc_id
  tags        = local.tags
}
resource "aws_security_group" "database" {
  name_prefix = "${var.name}-database-"
  description = "PostgreSQL, Patroni and etcd cluster members"
  vpc_id      = var.vpc_id
  tags        = local.tags
}
resource "aws_vpc_security_group_ingress_rule" "clients" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.signer.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_egress_rule" "clients" {
  security_group_id            = aws_security_group.signer.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
resource "aws_vpc_security_group_ingress_rule" "members" {
  for_each                     = toset(["5432", "2379", "2380", "8008"])
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.value)
  to_port                      = tonumber(each.value)
}
resource "aws_vpc_security_group_egress_rule" "members" {
  for_each                     = toset(["5432", "2379", "2380", "8008"])
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.value)
  to_port                      = tonumber(each.value)
}

module "signer" {
  for_each               = var.nodes
  source                 = "../ec2"
  name                   = "${var.name}-signer-${each.key}"
  ami_id                 = var.signer_ami_id
  instance_type          = var.signer_instance_type
  mode                   = "nitro"
  subnet_id              = each.value.subnet_id
  security_group_ids     = setunion(var.signer_security_group_ids, [aws_security_group.signer.id], var.layout == "shared" ? setunion([aws_security_group.database.id], var.database_service_security_group_ids) : [])
  instance_profile_name  = var.signer_instance_profile_name
  ebs_kms_key_arn        = var.host_disk_kms_key_arn
  termination_protection = var.termination_protection
  tags                   = merge(local.tags, { Application = "remote-signer", DatabaseMember = tostring(var.layout == "shared") })
  depends_on             = [terraform_data.placement]
}

module "database" {
  for_each               = var.layout == "split" ? var.nodes : {}
  source                 = "../ec2"
  name                   = "${var.name}-postgres-${each.key}"
  ami_id                 = var.database_ami_id
  instance_type          = var.database_instance_type
  mode                   = "trusted-host"
  subnet_id              = each.value.subnet_id
  security_group_ids     = setunion([aws_security_group.database.id], var.database_service_security_group_ids)
  instance_profile_name  = var.database_instance_profile_name
  ebs_kms_key_arn        = var.database_kms_key_arn
  termination_protection = var.termination_protection
  tags                   = merge(local.tags, { Application = "remote-signer-postgres", DatabaseMember = "true" })
  depends_on             = [terraform_data.placement]
}

resource "aws_ebs_volume" "database" {
  for_each          = var.nodes
  availability_zone = each.value.availability_zone
  encrypted         = true
  kms_key_id        = var.database_kms_key_arn
  type              = "gp3"
  size              = var.database_volume_gib
  iops              = 3000
  throughput        = 125
  tags              = merge(local.tags, { Name = "${var.name}-postgres-${each.key}", Application = "remote-signer-postgres" })
  lifecycle { prevent_destroy = true }
}
resource "aws_ebs_volume" "etcd" {
  for_each          = var.nodes
  availability_zone = each.value.availability_zone
  encrypted         = true
  kms_key_id        = var.database_kms_key_arn
  type              = "gp3"
  size              = 10
  iops              = 3000
  throughput        = 125
  tags              = merge(local.tags, { Name = "${var.name}-etcd-${each.key}", Application = "remote-signer-postgres" })
  lifecycle { prevent_destroy = true }
}
resource "aws_volume_attachment" "database" {
  for_each                       = var.nodes
  device_name                    = "/dev/sdf"
  volume_id                      = aws_ebs_volume.database[each.key].id
  instance_id                    = local.database_hosts[each.key].instance_id
  force_detach                   = false
  stop_instance_before_detaching = true
}
resource "aws_volume_attachment" "etcd" {
  for_each                       = var.nodes
  device_name                    = "/dev/sdg"
  volume_id                      = aws_ebs_volume.etcd[each.key].id
  instance_id                    = local.database_hosts[each.key].instance_id
  force_detach                   = false
  stop_instance_before_detaching = true
}
