mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012", arn = "arn:aws:iam::123456789012:root" }
  }
  mock_data "aws_partition" { defaults = { partition = "aws" } }
  mock_data "aws_region" { defaults = { region = "us-east-2" } }
  mock_data "aws_ami" {
    defaults = {
      id                  = "ami-0123456789abcdef0", architecture = "arm64", root_device_type = "ebs"
      virtualization_type = "hvm", name = "al2023-ami-2023.12.20261120.0-kernel-6.1-arm64"
    }
  }
  mock_data "aws_subnet" {
    defaults = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a", cidr_block = "10.77.0.0/24" }
  }
  mock_data "aws_security_group" { defaults = { vpc_id = "vpc-12345678" } }
  mock_resource "aws_vpc" { defaults = { id = "vpc-12345678" } }
  mock_resource "aws_subnet" { defaults = { id = "subnet-12345678" } }
  mock_resource "aws_security_group" { defaults = { id = "sg-12345678" } }
  mock_resource "aws_instance" { defaults = { id = "i-0123456789abcdef0" } }
  mock_resource "aws_ebs_volume" { defaults = { id = "vol-0123456789abcdef0" } }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:test-signer/postgres/admin-abcdef" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::test-signer-ansible-test", id = "test-signer-ansible-test" }
  }
}

variables {
  runtime_directory        = "/tmp/test-signer-runtime"
  ami_id                   = "ami-0123456789abcdef0"
  bootstrap_admin_role_arn = "arn:aws:iam::123456789012:role/InfrastructureAdmin"
}

run "self_contained_single_host" {
  command = apply
  assert {
    condition = (
      keys(output.ansible_inventory.all.children.managed_hosts.children.postgres.hosts) == ["test-signer"] &&
      keys(output.ansible_inventory.all.children.managed_hosts.children.signers.hosts) == ["test-signer"] &&
      output.ansible_inventory.all.children.managed_hosts.children.postgres.hosts["test-signer"].ansible_host == module.host.instance_id &&
      output.ansible_inventory.all.children.managed_hosts.children.postgres.hosts["test-signer"].data_volume_id == aws_ebs_volume.test.id
    )
    error_message = "Export one colocated host using the shared EC2 module and the disposable disk."
  }
  assert {
    condition = (
      length(aws_security_group.test.ingress) == 0 && one(aws_security_group.test.egress).from_port == 443 &&
      one(aws_security_group.test.egress).to_port == 443 && aws_eip.test.instance == module.host.instance_id
    )
    error_message = "Allow outbound HTTPS without public database, signer, or SSH ingress."
  }
  assert {
    condition = (
      aws_ebs_volume.test.encrypted && aws_ebs_volume.test.size == 100 && !aws_volume_attachment.test.force_detach &&
      aws_s3_bucket.transfer.force_destroy && aws_secretsmanager_secret.admin.recovery_window_in_days == 0
    )
    error_message = "Own disposable encrypted test storage and an explicit teardown lifecycle."
  }
  assert {
    condition = (
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Action == "secretsmanager:*" &&
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Condition.ArnNotEquals["aws:PrincipalArn"] == ["arn:aws:iam::123456789012:root"] &&
      aws_secretsmanager_secret_policy.admin.block_public_policy
    )
    error_message = "Preserve root-only administrator secret and policy management."
  }
  assert {
    condition = (
      aws_s3_bucket_public_access_block.transfer.block_public_policy &&
      aws_s3_bucket_versioning.transfer.versioning_configuration[0].status == "Suspended" &&
      jsondecode(aws_s3_bucket_policy.transfer.policy).Statement[1].Condition.ArnNotEquals["aws:PrincipalArn"] ==
      ["arn:aws:iam::123456789012:root", var.bootstrap_admin_role_arn]
    )
    error_message = "Keep temporary Ansible transfers private, unversioned, and administrator-only."
  }
}

run "reject_nonroot_secret_management" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = { account_id = "123456789012", arn = "arn:aws:sts::123456789012:assumed-role/InfrastructureAdmin/test" }
  }
  expect_failures = [aws_secretsmanager_secret_policy.admin]
}

run "reject_production_name" {
  command = plan
  variables { name = "production" }
  expect_failures = [var.name]
}

run "reject_cross_account_bootstrap_role" {
  command = plan
  variables { bootstrap_admin_role_arn = "arn:aws:iam::999999999999:role/InfrastructureAdmin" }
  expect_failures = [aws_secretsmanager_secret_policy.admin]
}
