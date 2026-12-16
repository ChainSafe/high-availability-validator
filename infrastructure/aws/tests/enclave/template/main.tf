terraform {
  required_version = ">= 1.9, < 2.0"
  required_providers {
    aws      = { source = "hashicorp/aws", version = "~> 6.73.0" }
    external = { source = "hashicorp/external", version = "~> 2.3" }
  }
}
provider "aws" {
  region              = var.region
  allowed_account_ids = [var.aws_account_id]
  default_tags { tags = { Deployment = var.name, Purpose = "nitro-kernel-qualification", ManagedBy = "terraform" } }
}
variable "region" {
  type    = string
  default = "us-east-2"
}
variable "availability_zone" {
  type    = string
  default = "us-east-2a"
  validation {
    condition     = startswith(var.availability_zone, var.region)
    error_message = "The availability zone must be in the selected region."
  }
}
variable "aws_account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.aws_account_id))
    error_message = "Pin the expected AWS account ID."
  }
}
variable "name" { type = string }
variable "ami_id" { type = string }
variable "instance_type" {
  type = string
  validation {
    condition     = contains(["c6i.xlarge", "c7g.xlarge", "c8g.xlarge"], var.instance_type)
    error_message = "Only reviewed four-vCPU qualification hosts are allowed."
  }
}
variable "admin_arn" { type = string }
variable "measurements" {
  type    = object({ PCR0 = string, PCR1 = string, PCR2 = string })
  default = null
}
data "aws_ami" "parent" {
  owners = ["amazon"]
  filter {
    name   = "image-id"
    values = [var.ami_id]
  }
}
module "network" {
  source                   = "../../../modules/test-network"
  name                     = var.name
  bootstrap_admin_role_arn = var.admin_arn
  availability_zones       = [var.availability_zone]
}
resource "aws_security_group" "parent" {
  name   = var.name
  vpc_id = module.network.vpc_id
  # No ingress. SSM, packages, attestation roots, KMS and NTS-KE are outbound only.
  dynamic "egress" {
    for_each = [80, 443, 4460]
    content {
      protocol    = "tcp"
      from_port   = egress.value
      to_port     = egress.value
      cidr_blocks = ["0.0.0.0/0"]
    }
  }
  egress {
    protocol    = "udp"
    from_port   = 123
    to_port     = 123
    cidr_blocks = ["0.0.0.0/0"]
  }
}
# The existing EC2 module fixes Arm64/m7g; keep this diagnostic matrix isolated.
# Its SSM-only role and IMDS/EBS settings are reproduced here without database resources.
resource "aws_iam_role" "parent" {
  name = "${var.name}-parent"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}
resource "aws_iam_role_policy" "ssm" {
  name = "ssm-transport"
  role = aws_iam_role.parent.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:UpdateInstanceInformation", "ssmmessages:CreateControlChannel", "ssmmessages:OpenControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenDataChannel"]
      Resource = "*"
    }]
  })
}
resource "aws_iam_instance_profile" "parent" {
  name = "${var.name}-parent"
  role = aws_iam_role.parent.name
}
resource "aws_instance" "parent" {
  ami                    = data.aws_ami.parent.id
  instance_type          = var.instance_type
  subnet_id              = module.network.subnets[var.availability_zone].id
  private_ip             = module.network.subnets[var.availability_zone].private_ip
  vpc_security_group_ids = [aws_security_group.parent.id]
  # The subnet disables automatic public IPs; aws_eip manages the public address.
  # Leave this computed flag unset: an attached EIP refreshes it to true.
  iam_instance_profile = aws_iam_instance_profile.parent.name
  enclave_options { enabled = true }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    volume_type           = "gp3"
    volume_size           = 32
    encrypted             = true
    delete_on_termination = true
  }
  tags       = { Name = var.name }
  depends_on = [aws_iam_role_policy.ssm]
  lifecycle {
    precondition {
      condition     = data.aws_ami.parent.architecture == (var.instance_type == "c6i.xlarge" ? "x86_64" : "arm64") && startswith(data.aws_ami.parent.name, "al2023-ami-2023.")
      error_message = "Supply a standard AL2023 AMI for the selected architecture."
    }
  }
}
resource "aws_eip" "parent" {
  domain   = "vpc"
  instance = aws_instance.parent.id
}
module "release" {
  count            = var.measurements == null ? 0 : 1
  source           = "../../../modules/kms-key-release"
  name             = var.name
  admin_arn        = var.admin_arn
  parent_role_arns = { parent = aws_iam_role.parent.arn }
  measurements     = var.measurements
}
output "instance_id" { value = aws_instance.parent.id }
output "parent_role_arn" { value = aws_iam_role.parent.arn }
output "transfer_bucket" { value = module.network.transfer_bucket }
output "key" { value = module.release }
