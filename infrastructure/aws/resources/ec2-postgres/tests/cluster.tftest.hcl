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

run "render_three_node_cluster" {
  command = plan

  assert {
    condition     = length(output.cloud_init) == 3 && alltrue([for name, config in output.cloud_init : jsondecode(one([for file in config.write_files : file.content if file.path == "/etc/signer-postgres/patroni.yml"])).name == name])
    error_message = "Render one distinct PostgreSQL configuration per host."
  }
  assert {
    condition = alltrue([for config in output.cloud_init : alltrue([
      one([for file in config.write_files : file.content if file.path == "/usr/local/libexec/install-signer-postgres-dependencies"]) == file("${path.module}/files/install-dependencies.sh"),
      one([for file in config.write_files : file.permissions if file.path == "/usr/local/libexec/install-signer-postgres-dependencies"]) == "0755",
      one([for file in config.write_files : file.content if file.path == "/etc/modules-load.d/signer-postgres.conf"]) == "softdog\n",
      one([for file in config.write_files : file.content if file.path == "/etc/modprobe.d/signer-postgres.conf"]) == "options softdog soft_noboot=0 soft_panic=0 nowayout=0\n",
      config.runcmd == [["/usr/local/libexec/start-signer-postgres"]],
      length(base64gzip("#cloud-config\n${yamlencode(config)}")) <= 21844
    ])])
    error_message = "Include the executable installer and persistent watchdog setup, and fit compressed EC2 user data within 16 KiB."
  }
  assert {
    condition = alltrue([for config in output.cloud_init : alltrue([
      jsondecode(config.write_files[1].content).bootstrap.dcs.synchronous_mode == "quorum",
      jsondecode(config.write_files[1].content).bootstrap.dcs.synchronous_mode_strict,
      jsondecode(config.write_files[1].content).bootstrap.dcs.synchronous_node_count == 1,
      jsondecode(config.write_files[1].content).bootstrap.dcs.postgresql.parameters.synchronous_commit == "on",
      jsondecode(config.write_files[1].content).watchdog.mode == "required",
      jsondecode(config.write_files[1].content).watchdog.safety_margin == -1
    ])])
    error_message = "The cluster must require replicated commits and fencing before promotion."
  }
  assert {
    condition = alltrue([for config in output.cloud_init : alltrue([
      length(split(",", jsondecode(config.write_files[0].content).initial-cluster)) == 3,
      jsondecode(config.write_files[0].content).client-transport-security.client-cert-auth,
      jsondecode(config.write_files[0].content).peer-transport-security.client-cert-auth,
      jsondecode(config.write_files[1].content).restapi.verify_client == "required",
      jsondecode(config.write_files[1].content).ctl.certfile == "/etc/signer-postgres/tls/node.crt",
      jsondecode(config.write_files[1].content).ctl.keyfile == "/etc/signer-postgres/tls/node.key",
      jsondecode(config.write_files[1].content).postgresql.parameters.ssl == "on"
    ])])
    error_message = "Both etcd transports, Patroni control traffic, and PostgreSQL must use TLS."
  }
  assert {
    condition     = length(aws_vpc_security_group_ingress_rule.cluster) == 4 && aws_vpc_security_group_ingress_rule.postgres.from_port == 5432 && aws_vpc_security_group_ingress_rule.postgres.to_port == 5432
    error_message = "Cluster ports must stay separate from application PostgreSQL ingress."
  }
  assert {
    condition = alltrue([for config in output.cloud_init : alltrue([
      jsondecode(config.write_files[1].content).postgresql.use_unix_socket,
      jsondecode(config.write_files[1].content).postgresql.authentication.superuser == { username = "postgres" },
      contains(jsondecode(config.write_files[1].content).postgresql.pg_hba, "local all postgres peer")
    ])])
    error_message = "Patroni must administer PostgreSQL over the local peer-authenticated socket without an administrator password."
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
