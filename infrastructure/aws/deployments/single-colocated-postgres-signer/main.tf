locals {
  node_name  = "test-signer"
  private_ip = "10.77.0.10"
}

resource "aws_vpc" "test" {
  cidr_block           = "10.77.0.0/24"
  enable_dns_support   = true
  enable_dns_hostnames = true
}

resource "aws_subnet" "test" {
  vpc_id                  = aws_vpc.test.id
  cidr_block              = "10.77.0.0/24"
  availability_zone       = var.availability_zones[0]
  map_public_ip_on_launch = false
}

resource "aws_internet_gateway" "test" { vpc_id = aws_vpc.test.id }

resource "aws_route_table" "test" { vpc_id = aws_vpc.test.id }

resource "aws_route" "internet" {
  route_table_id         = aws_route_table.test.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.test.id
}

resource "aws_route_table_association" "test" {
  subnet_id      = aws_subnet.test.id
  route_table_id = aws_route_table.test.id
}

resource "aws_security_group" "test" {
  name_prefix = "${var.name}-"
  description = "No inbound access; admin connects through outbound SSM"
  vpc_id      = aws_vpc.test.id
  ingress     = []
  egress {
    protocol    = "tcp"
    from_port   = 443
    to_port     = 443
    cidr_blocks = ["0.0.0.0/0"]
  }
}

module "host" {
  source             = "../../modules/ec2"
  name               = var.name
  ami_id             = var.ami_id
  subnet_id          = aws_subnet.test.id
  private_ip         = local.private_ip
  security_group_ids = [aws_security_group.test.id]
  # This deployment owns its disposable disk. The shared module's retained disk stays protected.
}

# Explicit public egress avoids a NAT gateway or a second EC2 host. There is no inbound SG rule.
resource "aws_eip" "test" {
  domain     = "vpc"
  instance   = module.host.instance_id
  depends_on = [aws_internet_gateway.test]
}

resource "aws_ebs_volume" "test" {
  availability_zone = aws_subnet.test.availability_zone
  type              = "gp3"
  size              = 100
  iops              = 3000
  throughput        = 125
  encrypted         = true
  tags              = { Name = "${var.name}-disposable-data" }
}

resource "aws_volume_attachment" "test" {
  device_name  = "/dev/sdf"
  volume_id    = aws_ebs_volume.test.id
  instance_id  = module.host.instance_id
  force_detach = false
}
