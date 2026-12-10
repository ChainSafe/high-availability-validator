locals {
  deployment_kind    = "single-file-signer"
  availability_zones = var.availability_zones
}
module "network" {
  source                   = "../../modules/test-network"
  name                     = var.name
  availability_zones       = local.availability_zones
  bootstrap_admin_role_arn = var.bootstrap_admin_role_arn
}
resource "aws_security_group" "signer" {
  name_prefix = "${var.name}-signer-"
  description = "Signer TLS and outbound bootstrap/application traffic"
  vpc_id      = module.network.vpc_id
}
resource "aws_vpc_security_group_egress_rule" "https" {
  security_group_id = aws_security_group.signer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
module "host" {
  for_each           = module.network.subnets
  source             = "../../modules/ec2"
  name               = "${var.name}-${substr("abc", index(var.availability_zones, each.key), 1)}"
  ami_id             = var.ami_id
  subnet_id          = each.value.id
  private_ip         = each.value.private_ip
  security_group_ids = [aws_security_group.signer.id]
  enclave_enabled    = false
}
# Egress through an EIP avoids NAT gateways. HA hosts accept ingress only from the NLB SG.
resource "aws_eip" "host" {
  for_each = module.host
  domain   = "vpc"
  instance = each.value.instance_id
}
resource "aws_vpc_security_group_ingress_rule" "api" {
  security_group_id = aws_security_group.signer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 9000
  to_port           = 9000
}
resource "aws_ebs_volume" "data" {
  availability_zone = var.availability_zones[0]
  type              = "gp3"
  size              = 1
  iops              = 3000
  throughput        = 125
  encrypted         = true
  tags              = { Name = "${var.name}-disposable-data" }
}
resource "aws_volume_attachment" "data" {
  device_name  = "/dev/sdf"
  volume_id    = aws_ebs_volume.data.id
  instance_id  = module.host[var.availability_zones[0]].instance_id
  force_detach = false
}
