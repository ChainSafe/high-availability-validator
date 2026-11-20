mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name         = "test-network"
  region       = "us-east-1"
  cidr         = "10.20.0.0/16"
  client_cidrs = ["10.20.0.0/16"]
  subnets = {
    a = { availability_zone = "us-east-1a", private_cidr = "10.20.1.0/24", public_cidr = "10.20.101.0/24" }
    b = { availability_zone = "us-east-1b", private_cidr = "10.20.2.0/24", public_cidr = "10.20.102.0/24" }
  }
}
run "private_by_default" {
  command = plan
  assert {
    condition     = length(aws_nat_gateway.this) == 0 && length(aws_subnet.public) == 0 && length(aws_vpc_endpoint.interface) == 4 && length(aws_vpc_endpoint.gateway) == 2 && alltrue([for subnet in aws_subnet.private : !subnet.map_public_ip_on_launch])
    error_message = "Default network must use private endpoints and no public addresses or NAT."
  }
}
run "optional_nat_per_az" {
  command = plan
  variables { enable_nat = true }
  assert {
    condition     = length(aws_nat_gateway.this) == 2 && length(aws_route.nat) == 2
    error_message = "Enabling NAT must preserve independent outbound routes in both AZs."
  }
}
run "reject_public_ingress" {
  command = plan
  variables { client_cidrs = ["0.0.0.0/0"] }
  expect_failures = [var.client_cidrs]
}
