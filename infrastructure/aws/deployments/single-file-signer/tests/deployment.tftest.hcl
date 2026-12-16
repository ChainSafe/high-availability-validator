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
    defaults = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a", cidr_block = "10.78.0.0/16" }
  }
  mock_data "aws_security_group" { defaults = { vpc_id = "vpc-12345678" } }
  mock_resource "aws_vpc" { defaults = { id = "vpc-12345678" } }
  mock_resource "aws_subnet" { defaults = { id = "subnet-12345678" } }
  mock_resource "aws_security_group" { defaults = { id = "sg-12345678" } }
  mock_resource "aws_instance" { defaults = { id = "i-0123456789abcdef0" } }
  mock_resource "aws_ebs_volume" { defaults = { id = "vol-0123456789abcdef0" } }
  mock_resource "aws_ecr_repository" {
    defaults = {
      arn            = "arn:aws:ecr:us-east-2:123456789012:repository/test-file-signer"
      repository_url = "123456789012.dkr.ecr.us-east-2.amazonaws.com/test-file-signer"
    }
  }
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
run "isolated_test_deployment" {
  command = apply
  assert {
    condition = (
      aws_ecr_repository.signer.image_tag_mutability == "IMMUTABLE" &&
      aws_ecr_repository.signer.force_delete &&
      output.ansible_inventory.all.vars.signer_image_repository == output.image_repository_url &&
      jsondecode(aws_iam_role_policy.image_pull["us-east-2a"].policy).Statement[1].Resource == aws_ecr_repository.signer.arn &&
      jsondecode(aws_iam_role_policy.image_pull["us-east-2a"].policy).Statement[1].Action == ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
    )
    error_message = "Own a disposable immutable image repository and grant the instance pull-only access to it."
  }
  assert {
    condition     = length(output.instance_ids) == 1 && length(output.ansible_inventory.all.children.managed_hosts.children.signers.hosts) == 1
    error_message = "Export exactly the recipe's fixed host count."
  }
  assert {
    condition     = output.application_config.deployment_kind == "single-file-signer" && output.application_config.tls_required && output.application_config.bearer_auth_required && output.application_config.api_port == 9000
    error_message = "Public tests must require application TLS and bearer authentication."
  }
  assert {
    condition     = aws_vpc_security_group_egress_rule.https.from_port == 443 && aws_vpc_security_group_egress_rule.https.to_port == 443 && length(aws_eip.host) == 1
    error_message = "Bootstrap uses HTTPS and an explicit public egress address for each host."
  }
  assert {
    condition     = output.application_config.tee == "none" && output.application_config.store.type == "file" && aws_ebs_volume.data.encrypted && !aws_volume_attachment.data.force_detach && output.ansible_inventory.all.children.managed_hosts.children.signers.hosts["signer-a"].data_volume_id == aws_ebs_volume.data.id
    error_message = "Use a durable encrypted EBS file backend outside a TEE."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.api.from_port == 9000 && aws_vpc_security_group_ingress_rule.api.to_port == 9000 && aws_vpc_security_group_ingress_rule.api.cidr_ipv4 == "0.0.0.0/0"
    error_message = "Expose only the signer's TLS API, with no SSH or metrics ingress."
  }
}
run "reject_production_name" {
  command = plan
  variables { name = "production" }
  expect_failures = [var.name]
}
