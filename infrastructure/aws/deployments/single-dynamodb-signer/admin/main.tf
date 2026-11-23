locals {
  deployment_kind    = "single-dynamodb-signer"
  availability_zones = ["us-east-2a"]
}
module "network" {
  source                   = "../../../resources/test-network"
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
  source             = "../../../resources/ec2"
  name               = "${var.name}-${substr(each.key, -1, 1)}"
  ami_id             = var.ami_id
  subnet_id          = each.value.id
  private_ip         = each.value.private_ip
  security_group_ids = [aws_security_group.signer.id]
  enclave_enabled    = true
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
module "database" {
  source = "../../../resources/dynamodb"
  name   = var.name
}
resource "aws_iam_role_policy" "database" {
  for_each = module.host
  name     = "signer-dynamodb"
  role     = each.value.instance_role_name
  policy   = module.database.runtime_policy
}
# NTS key exchange uses TCP 4460; authenticated NTP packets use UDP 123.
resource "aws_vpc_security_group_egress_rule" "nts_ke" {
  security_group_id = aws_security_group.signer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 4460
  to_port           = 4460
}
resource "aws_vpc_security_group_egress_rule" "ntp" {
  security_group_id = aws_security_group.signer.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "udp"
  from_port         = 123
  to_port           = 123
}
