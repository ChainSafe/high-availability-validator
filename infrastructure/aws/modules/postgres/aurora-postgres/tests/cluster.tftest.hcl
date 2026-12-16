mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012", arn = "arn:aws:iam::123456789012:root" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_resource "aws_rds_cluster" {
    defaults = {
      master_user_secret = [{
        secret_arn    = "arn:aws:secretsmanager:us-east-2:123456789012:secret:rds!cluster-test-123456"
        kms_key_id    = "test-key"
        secret_status = "active"
      }]
    }
  }
  mock_data "aws_security_group" {
    defaults = { vpc_id = "vpc-12345678" }
  }
  mock_data "aws_rds_engine_version" {
    defaults = { version_actual = "17.7" }
  }
}

override_data {
  target = data.aws_subnet.database[0]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a" }
}
override_data {
  target = data.aws_subnet.database[1]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2b" }
}
override_data {
  target = data.aws_subnet.database[2]
  values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2c" }
}

variables {
  name                     = "test-postgres"
  vpc_id                   = "vpc-12345678"
  subnet_ids               = ["subnet-11111111", "subnet-22222222", "subnet-33333333"]
  client_security_group_id = "sg-12345678"
}

run "admin_secret_root_only" {
  command = apply

  assert {
    condition = alltrue([
      length(jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement) == 2,
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Effect == "Deny",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Principal == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Resource == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Action == "secretsmanager:*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[0].Condition.ArnNotEquals["aws:PrincipalArn"] == ["arn:aws:iam::123456789012:root", "arn:aws:iam::123456789012:role/aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS"]
    ])
    error_message = "Deny non-root IAM identities every operation on the administrator secret and its policy, including writes, deletion, and replication."
  }
  assert {
    condition = alltrue([
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[1].Effect == "Deny",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[1].Principal == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[1].Resource == "*",
      jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[1].Condition.ArnEquals["aws:PrincipalArn"] == "arn:aws:iam::123456789012:role/aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS",
      toset(jsondecode(aws_secretsmanager_secret_policy.admin.policy).Statement[1].NotAction) == toset([
        "secretsmanager:DescribeSecret", "secretsmanager:ListSecretVersionIds",
        "secretsmanager:PutSecretValue", "secretsmanager:RotateSecret",
        "secretsmanager:UpdateSecret", "secretsmanager:UpdateSecretVersionStage",
        "secretsmanager:TagResource"
      ])
    ])
    error_message = "RDS may maintain the managed secret but must not retrieve it, change its policy, delete it, or replicate it."
  }
  assert {
    condition     = aws_secretsmanager_secret_policy.admin.block_public_policy && aws_secretsmanager_secret_policy.admin.secret_arn == output.admin_secret_arn
    error_message = "Attach the root-only policy to the exported administrator secret and block public policies."
  }
}

run "three_az_private_durable_cluster" {
  command = plan

  assert {
    condition     = aws_rds_cluster.database.engine == "aurora-postgresql" && length(aws_rds_cluster_instance.database) == 3 && length(toset([for instance in aws_rds_cluster_instance.database : instance.availability_zone])) == 3
    error_message = "Aurora must place three compute instances in three different AZs."
  }
  assert {
    condition     = alltrue([for instance in aws_rds_cluster_instance.database : !instance.publicly_accessible]) && aws_rds_cluster.database.storage_encrypted && aws_rds_cluster.database.manage_master_user_password && aws_rds_cluster.database.master_password == null
    error_message = "The cluster must be private, encrypted, and use an AWS-managed password."
  }
  assert {
    condition     = aws_rds_cluster.database.deletion_protection && !aws_rds_cluster.database.skip_final_snapshot && aws_rds_cluster.database.backup_retention_period == 7
    error_message = "Deletion and backup protections must remain enabled."
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.postgres.referenced_security_group_id == var.client_security_group_id && aws_vpc_security_group_ingress_rule.postgres.from_port == 5432 && aws_vpc_security_group_ingress_rule.postgres.to_port == 5432
    error_message = "Only the supplied client security group should be allowed PostgreSQL ingress."
  }
  assert {
    condition     = anytrue([for p in aws_rds_cluster_parameter_group.database.parameter : p.name == "synchronous_commit" && p.value == "on"]) && anytrue([for p in aws_rds_cluster_parameter_group.database.parameter : p.name == "rds.force_ssl" && p.value == "1"])
    error_message = "TLS and synchronous commits must remain enabled."
  }
}

run "reject_two_subnets" {
  command = plan
  variables {
    subnet_ids = ["subnet-11111111", "subnet-22222222"]
  }
  expect_failures = [var.subnet_ids]
}

run "reject_repeated_az" {
  command = plan
  override_data {
    target = data.aws_subnet.database[2]
    values = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a" }
  }
  expect_failures = [aws_db_subnet_group.database]
}

run "reject_cross_vpc_subnet" {
  command = plan
  override_data {
    target = data.aws_subnet.database[2]
    values = { vpc_id = "vpc-87654321", availability_zone = "us-east-2c" }
  }
  expect_failures = [aws_db_subnet_group.database]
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
