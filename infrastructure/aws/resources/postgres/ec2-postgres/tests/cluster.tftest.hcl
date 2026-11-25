mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012", arn = "arn:aws:iam::123456789012:root" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_resource "aws_secretsmanager_secret" {
    defaults = { arn = "arn:aws:secretsmanager:us-east-2:123456789012:secret:test-postgres/admin-123456" }
  }
  mock_data "aws_security_group" {
    defaults = { vpc_id = "vpc-12345678" }
  }
}

override_data {
  target = data.aws_subnet.database["a"]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a", cidr_block = "10.0.1.0/24" }
}
override_data {
  target = data.aws_subnet.database["b"]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2b", cidr_block = "10.0.2.0/24" }
}
override_data {
  target = data.aws_subnet.database["c"]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2c", cidr_block = "10.0.3.0/24" }
}

variables {
  name                     = "test-postgres"
  vpc_id                   = "vpc-12345678"
  client_security_group_id = "sg-12345678"
  nodes = {
    a = { private_ip = "10.0.1.10", subnet_id = "subnet-11111111" }
    b = { private_ip = "10.0.2.10", subnet_id = "subnet-22222222" }
    c = { private_ip = "10.0.3.10", subnet_id = "subnet-33333333" }
  }
}

run "admin_secret_root_only" {
  command = apply

  assert {
    condition = alltrue([
      length(jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement) == 1,
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Effect == "Deny",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Principal == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Resource == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Action == "secretsmanager:*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Condition.ArnNotEquals["aws:PrincipalArn"] == ["arn:aws:iam::123456789012:root"]
    ])
    error_message = "Deny non-root IAM identities every operation on the administrator secret and its policy, including writes, deletion, and replication."
  }
  assert {
    condition     = aws_secretsmanager_secret_policy.admin.block_public_policy && aws_secretsmanager_secret_policy.admin.secret_arn == output.admin_secret_arn
    error_message = "Attach the root-only policy to the exported administrator secret and block public policies."
  }
}

run "cluster_network_and_inventory" {
  command = plan
  assert {
    condition     = length(aws_vpc_security_group_ingress_rule.cluster) == 4 && length(aws_vpc_security_group_egress_rule.cluster) == 4 && aws_vpc_security_group_ingress_rule.postgres.from_port == 5432 && aws_vpc_security_group_ingress_rule.postgres.to_port == 5432
    error_message = "Separate peer ports from application PostgreSQL ingress."
  }
  assert {
    condition     = output.ansible_vars.postgres_cluster_name == "test-postgres" && output.data_mount == "/var/lib/signer-postgres"
    error_message = "Export only the topology handoff; configuration belongs to Ansible."
  }
}

run "reject_repeated_az" {
  command = plan
  override_data {
    target = data.aws_subnet.database["c"]
    values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a", cidr_block = "10.0.3.0/24" }
  }
  expect_failures = [aws_security_group.database]
}

run "reject_cross_vpc" {
  command = plan
  override_data {
    target = data.aws_subnet.database["c"]
    values = { vpc_id = "vpc-87654321", availability_zone = "us-east-2c", cidr_block = "10.0.3.0/24" }
  }
  expect_failures = [aws_security_group.database]
}

run "reject_address_outside_subnet" {
  command = plan
  override_data {
    target = data.aws_subnet.database["c"]
    values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2c", cidr_block = "10.0.4.0/24" }
  }
  expect_failures = [aws_security_group.database]
}

run "reject_two_nodes" {
  command = plan
  variables {
    nodes = {
      a = { private_ip = "10.0.1.10", subnet_id = "subnet-11111111" }
      b = { private_ip = "10.0.2.10", subnet_id = "subnet-22222222" }
    }
  }
  expect_failures = [var.nodes]
}

run "reject_nonroot_secret_management" {
  command = plan
  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "123456789012"
      arn        = "arn:aws:iam::123456789012:role/Administrator"
    }
  }
  expect_failures = [aws_secretsmanager_secret_policy.admin]
}
