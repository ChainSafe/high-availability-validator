mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
  override_resource {
    target = module.bundle_keys["validator-keys"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/22222222-2222-2222-2222-222222222222" }
  }
  override_resource {
    target = module.storage_keys["host-disk"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/33333333-3333-3333-3333-333333333333" }
  }
  override_resource {
    target = module.bundle_keys["safety-config"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/44444444-4444-4444-4444-444444444444" }
  }
  override_resource {
    target = module.bundle_keys["store-credentials"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/55555555-5555-5555-5555-555555555555" }
  }
  override_resource {
    target = module.bundle_keys["api-tls"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/66666666-6666-6666-6666-666666666666" }
  }
  override_resource {
    target = module.bundle_keys["api-auth"].aws_kms_key.this
    values = { arn = "arn:aws:kms:us-east-1:123456789012:key/77777777-7777-7777-7777-777777777777" }
  }
}
variables {
  name                    = "test-signer"
  region                  = "us-east-1"
  account_id              = "123456789012"
  provisioner_role_arn    = "arn:aws:iam::123456789012:role/admin"
  devops_role_arn         = "arn:aws:iam::123456789012:role/devops"
  publisher_role_arn      = "arn:aws:iam::123456789012:role/publisher"
  publisher_role_name     = "publisher"
  devops_role_name        = "devops"
  approved_ami_ids        = ["ami-0123456789abcdef0"]
  approved_snapshot_ids   = ["snap-0123456789abcdef0"]
  postgres_engine_version = "17.6"
  subnets = {
    a = { availability_zone = "us-east-1a", private_cidr = "10.20.1.0/24", public_cidr = "10.20.101.0/24" }
    b = { availability_zone = "us-east-1b", private_cidr = "10.20.2.0/24", public_cidr = "10.20.102.0/24" }
  }
  client_cidrs = ["10.20.0.0/16"]
}
run "nitro_dynamodb_s3" {
  command = plan
  variables {
    mode             = "nitro"
    slashing_backend = "dynamodb"
    history_backend  = "s3"

  }
  assert {
    condition     = output.stores.slashing.type == "dynamodb" && output.stores.history.type == "s3"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 0
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == true
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 1
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}
run "trusted_host_s3_dynamodb" {
  command = plan
  variables {
    mode             = "trusted-host"
    slashing_backend = "s3"
    history_backend  = "dynamodb"
  }
  assert {
    condition     = output.stores.slashing.type == "s3" && output.stores.history.type == "dynamodb"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 0
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == false
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 0
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}
run "nitro_postgres_postgres" {
  command = plan
  variables {
    mode             = "nitro"
    slashing_backend = "postgres"
    history_backend  = "postgres"

  }
  assert {
    condition     = output.stores.slashing.type == "postgres" && output.stores.history.type == "postgres"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 1
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == true
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 0
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}
run "trusted_host_postgres_postgres" {
  command = plan
  variables {
    mode             = "trusted-host"
    slashing_backend = "postgres"
    history_backend  = "postgres"
  }
  assert {
    condition     = output.stores.slashing.type == "postgres" && output.stores.history.type == "postgres"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 1
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == true
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 0
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}
run "nitro_postgres_s3" {
  command = plan
  variables {
    mode             = "nitro"
    slashing_backend = "postgres"
    history_backend  = "s3"

  }
  assert {
    condition     = output.stores.slashing.type == "postgres" && output.stores.history.type == "s3"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 1
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == true
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 1
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}
run "trusted_host_dynamodb_postgres" {
  command = plan
  variables {
    mode             = "trusted-host"
    slashing_backend = "dynamodb"
    history_backend  = "postgres"
  }
  assert {
    condition     = output.stores.slashing.type == "dynamodb" && output.stores.history.type == "postgres"
    error_message = "Store selection must survive the composition."
  }
  assert {
    condition     = length(module.postgres) == 1
    error_message = "Both PostgreSQL stores must share a single database."
  }
  assert {
    condition     = alltrue([for statement in local.host_policy.Statement : !can(regex("dynamodb:|s3:", jsonencode(statement.Action)))]) == false
    error_message = "Only trusted-host mode may place cloud-store permissions on the parent."
  }
  assert {
    condition     = length(module.store_identity) == 0
    error_message = "Nitro cloud stores need a separate credential identity."
  }
  assert {
    condition     = length(module.bundle_keys) == 5 && length(module.secrets_manager) == 3 && length(module.ssm) == 2 && length(toset([for key in module.bundle_keys : key.key_arn])) == 5
    error_message = "Secret categories must be independently provisioned with a release key per object."
  }
  assert {
    condition     = length(output.deployment_tfvars.deployment.subnet_ids) == 2
    error_message = "Deployment must span both configured subnets."
  }
}

run "no_human_store_issuer" {
  command = plan
  variables { credential_issuer_role_arns = ["arn:aws:iam::123456789012:role/publisher"] }
  expect_failures = [var.credential_issuer_role_arns]
}
run "no_shared_operator_role" {
  command = plan
  variables {
    publisher_role_arn  = "arn:aws:iam::123456789012:role/devops"
    publisher_role_name = "devops"
  }
  expect_failures = [var.publisher_role_arn]
}

run "ec2_postgres_handoff_without_rds" {
  command = plan
  variables {
    slashing_backend = "postgres"
    history_backend  = "postgres"
    postgres_hosting = "ec2"
    database_ami_id  = "ami-0123456789abcdef1"
    subnets = {
      a = { availability_zone = "us-east-1a", private_cidr = "10.20.1.0/24", public_cidr = "10.20.101.0/24" }
      b = { availability_zone = "us-east-1b", private_cidr = "10.20.2.0/24", public_cidr = "10.20.102.0/24" }
      c = { availability_zone = "us-east-1c", private_cidr = "10.20.3.0/24", public_cidr = "10.20.103.0/24" }
    }
  }
  assert {
    condition     = length(module.postgres) == 0 && length(module.database_identity) == 1 && output.deployment_tfvars == null && length(output.postgres_cluster_tfvars.deployment.nodes) == 3
    error_message = "EC2 hosting must export the three-node protected handoff instead of RDS or disposable signer-only hosts."
  }
}
run "ec2_rejects_two_zones" {
  command = plan
  variables {
    slashing_backend = "postgres"
    postgres_hosting = "ec2"
    database_ami_id  = "ami-0123456789abcdef1"
  }
  expect_failures = [var.postgres_hosting]
}
