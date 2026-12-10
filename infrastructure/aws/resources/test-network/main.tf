data "aws_caller_identity" "current" {}
locals { account_root_arn = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
resource "aws_vpc" "test" {
  cidr_block           = "10.78.0.0/16"
  enable_dns_support   = true
  enable_dns_hostnames = true
  lifecycle {
    precondition {
      condition     = split(":", var.bootstrap_admin_role_arn)[4] == data.aws_caller_identity.current.account_id
      error_message = "The bootstrap role must belong to this AWS account."
    }
  }
}
resource "aws_subnet" "test" {
  for_each                = { for i, az in var.availability_zones : az => i }
  vpc_id                  = aws_vpc.test.id
  availability_zone       = each.key
  cidr_block              = cidrsubnet(aws_vpc.test.cidr_block, 8, each.value)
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
  for_each       = aws_subnet.test
  subnet_id      = each.value.id
  route_table_id = aws_route_table.test.id
}
