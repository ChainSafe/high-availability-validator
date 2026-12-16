mock_provider "aws" {
  mock_data "aws_caller_identity" { defaults = { account_id = "123456789012" } }
  mock_resource "aws_s3_bucket" { defaults = { arn = "arn:aws:s3:::test-network" } }
}
variables {
  name                     = "test-network"
  bootstrap_admin_role_arn = "arn:aws:iam::123456789012:role/InfrastructureAdmin"
  availability_zones       = ["us-east-2a", "us-east-2b", "us-east-2c"]
}
run "three_az_test_network" {
  command = apply
  assert {
    condition     = length(output.subnets) == 3 && output.subnets["us-east-2c"].private_ip == "10.78.2.10" && aws_s3_bucket_versioning.transfer.versioning_configuration[0].status == "Suspended" && aws_s3_bucket.transfer.force_destroy && aws_s3_bucket_public_access_block.transfer.block_public_policy
    error_message = "Create isolated public-route subnets with a private disposable transfer bucket."
  }
}
run "cross_account_bootstrap_rejected" {
  command = plan
  variables { bootstrap_admin_role_arn = "arn:aws:iam::999999999999:role/InfrastructureAdmin" }
  expect_failures = [aws_vpc.test]
}
run "unsupported_topology_rejected" {
  command = plan
  variables { availability_zones = ["us-east-1a", "us-east-1b"] }
  expect_failures = [var.availability_zones]
}

run "reject_oversized_transfer_bucket_prefix" {
  command = plan
  variables { name = "test-aaaaaaaaaaaaaaaaaaaaaaaa" }
  expect_failures = [var.name]
}

run "alternative_region" {
  command = apply
  variables { availability_zones = ["us-west-2a"] }
  assert {
    condition     = keys(output.subnets) == ["us-west-2a"]
    error_message = "The network must use the caller's selected AZ instead of a staging region."
  }
}
