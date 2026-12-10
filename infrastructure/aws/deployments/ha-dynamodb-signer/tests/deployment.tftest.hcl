mock_provider "aws" {
  mock_resource "aws_iam_role" { defaults = { arn = "arn:aws:iam::123456789012:role/signer-host" } }
  mock_resource "aws_kms_key" { defaults = { arn = "arn:aws:kms:us-east-2:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab" } }
  mock_resource "aws_lb" { defaults = { arn = "arn:aws:elasticloadbalancing:us-east-2:123456789012:loadbalancer/net/test/0123456789abcdef", dns_name = "test.elb.us-east-2.amazonaws.com" } }
  mock_resource "aws_lb_target_group" { defaults = { arn = "arn:aws:elasticloadbalancing:us-east-2:123456789012:targetgroup/test/0123456789abcdef" } }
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
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:test-signer/postgres/admin-abcdef" }
  }
  mock_resource "aws_s3_bucket" {
    defaults = { arn = "arn:aws:s3:::test-signer-ansible-test", id = "test-signer-ansible-test" }
  }
}

variables {
  runtime_directory        = "/tmp/test-signer-runtime"
  tee                      = "nitro"
  enclave_measurements     = { PCR0 = join("", [for i in range(48) : "a1"]), PCR1 = join("", [for i in range(48) : "b2"]), PCR2 = join("", [for i in range(48) : "c3"]) }
  ami_id                   = "ami-0123456789abcdef0"
  bootstrap_admin_role_arn = "arn:aws:iam::123456789012:role/InfrastructureAdmin"
}
run "isolated_test_deployment" {
  command = apply
  assert {
    condition     = startswith(output.kms_key_arn, "arn:aws:kms:us-east-2:")
    error_message = "The deployment must provision the attested bundle-release key."
  }
  assert {
    condition     = length(output.instance_ids) == 3 && length(output.ansible_inventory.all.children.managed_hosts.children.signers.hosts) == 3
    error_message = "Export exactly the recipe's fixed host count."
  }
  assert {
    condition     = output.application_config.deployment_kind == "ha-dynamodb-signer" && output.application_config.tls_required && output.application_config.bearer_auth_required && output.application_config.api_port == 9000
    error_message = "Public tests must require application TLS and bearer authentication."
  }
  assert {
    condition     = aws_vpc_security_group_egress_rule.https.from_port == 443 && aws_vpc_security_group_egress_rule.https.to_port == 443 && length(aws_eip.host) == 3
    error_message = "Bootstrap uses HTTPS and an explicit public egress address for each host."
  }
  assert {
    condition     = output.application_config.tee == "nitro" && output.application_config.store.slashing_table != output.application_config.store.history_table && output.store_user_name == "${var.name}-store"
    error_message = "The Nitro signers share regional tables accessed by a separate bundle-only store user."
  }
  assert {
    condition     = toset(keys(output.instance_ids)) == toset(["us-east-2a", "us-east-2b", "us-east-2c"]) && aws_lb.signer.enable_cross_zone_load_balancing && !aws_lb.signer.internal && length(aws_lb_target_group_attachment.signer) == 3
    error_message = "Place all three targets across three AZs behind one public cross-zone NLB."
  }
  assert {
    condition     = aws_lb_listener.signer.protocol == "TCP" && aws_lb_listener.signer.port == 443 && aws_lb_listener.signer.certificate_arn == null && aws_lb_target_group.signer.protocol == "TCP" && !aws_lb_target_group.signer.proxy_protocol_v2 && aws_lb_target_group.signer.health_check[0].protocol == "HTTPS" && aws_lb_target_group.signer.health_check[0].path == "/upcheck"
    error_message = "Pass TLS unchanged to the enclave and check application readiness over HTTPS."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.load_balancer.referenced_security_group_id == aws_security_group.load_balancer.id && aws_vpc_security_group_ingress_rule.load_balancer.cidr_ipv4 == null && aws_vpc_security_group_ingress_rule.load_balancer.from_port == 9000
    error_message = "Signer hosts must accept application ingress only from the NLB."
  }
}
run "reject_production_name" {
  command = plan
  variables { name = "production" }
  expect_failures = [var.name]
}

run "host_trusted_dynamodb_test" {
  command = apply
  variables {
    tee                  = "none"
    enclave_measurements = null
  }
  assert {
    condition     = output.kms_key_arn == null && length(module.key_release) == 0 && length(aws_ecr_repository.signer) == 1 && length(aws_iam_role_policy.image_pull) == 3
    error_message = "Host-trusted tests use one image repository and no attestation key."
  }
  assert {
    condition     = alltrue([for host in values(module.host) : host.instance_type == "t4g.micro"]) && length(output.instance_ids) == 3
    error_message = "Use three small hosts when enclave resources are unnecessary."
  }
  assert {
    condition     = output.application_config.tee == "none" && output.ansible_inventory.all.vars.signer_tee == "none" && output.ansible_inventory.all.vars.signer_slashing_table == output.application_config.store.slashing_table && output.ansible_inventory.all.vars.signer_image_repository == output.image_repository_url
    error_message = "Ansible must receive the same TEE mode, tables and image repository as Terraform."
  }
}

run "reject_nitro_without_measurements" {
  command = plan
  variables {
    tee                  = "nitro"
    enclave_measurements = null
  }
  expect_failures = [var.enclave_measurements]
}
