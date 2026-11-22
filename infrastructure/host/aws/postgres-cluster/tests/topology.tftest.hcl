mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
  override_resource {
    target          = module.signer["a"].aws_instance.this
    values          = { id = "i-0123456789abc0000", private_ip = "10.20.1.10" }
    override_during = plan
  }
  override_resource {
    target          = module.signer["b"].aws_instance.this
    values          = { id = "i-0123456789abc0100", private_ip = "10.20.2.10" }
    override_during = plan
  }
  override_resource {
    target          = module.signer["c"].aws_instance.this
    values          = { id = "i-0123456789abc0200", private_ip = "10.20.3.10" }
    override_during = plan
  }
  override_resource {
    target          = module.database["a"].aws_instance.this
    values          = { id = "i-0123456789abc1000", private_ip = "10.20.1.20" }
    override_during = plan
  }
  override_resource {
    target          = module.database["b"].aws_instance.this
    values          = { id = "i-0123456789abc1100", private_ip = "10.20.2.20" }
    override_during = plan
  }
  override_resource {
    target          = module.database["c"].aws_instance.this
    values          = { id = "i-0123456789abc1200", private_ip = "10.20.3.20" }
    override_during = plan
  }
  mock_data "aws_ec2_instance_type" {
    defaults = { default_vcpus = 4, memory_size = 16384, nitro_enclaves_support = "supported", supported_architectures = ["x86_64"] }
  }
  mock_data "aws_ami" { defaults = { architecture = "x86_64" } }
  override_data {
    target = data.aws_subnet.member["a"]
    values = { availability_zone = "us-east-1a", vpc_id = "vpc-0123456789abcdef0" }
  }
  override_data {
    target = data.aws_subnet.member["b"]
    values = { availability_zone = "us-east-1b", vpc_id = "vpc-0123456789abcdef0" }
  }
  override_data {
    target = data.aws_subnet.member["c"]
    values = { availability_zone = "us-east-1c", vpc_id = "vpc-0123456789abcdef0" }
  }
}
variables {
  name   = "test-signer"
  vpc_id = "vpc-0123456789abcdef0"
  nodes = {
    a = { subnet_id = "subnet-0123456789abcdef0", availability_zone = "us-east-1a" }
    b = { subnet_id = "subnet-0123456789abcdef1", availability_zone = "us-east-1b" }
    c = { subnet_id = "subnet-0123456789abcdef2", availability_zone = "us-east-1c" }
  }
  signer_ami_id                  = "ami-0123456789abcdef0"
  postgres_engine_version        = "17.6"
  database_ami_id                = "ami-0123456789abcdef1"
  signer_instance_profile_name   = "signer"
  database_instance_profile_name = "database"
  signer_security_group_ids      = ["sg-0123456789abcdef0"]
  host_disk_kms_key_arn          = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
  database_kms_key_arn           = "arn:aws:kms:us-east-1:123456789012:key/22222222-2222-2222-2222-222222222222"
}
run "split_has_six_hosts_and_retained_database_storage" {
  command = plan
  assert {
    condition     = length(module.signer) == 3 && length(module.database) == 3 && length(aws_ebs_volume.database) == 3 && length(aws_ebs_volume.etcd) == 3
    error_message = "Split placement requires three signers, three database hosts and independent data/etcd volumes."
  }
  assert {
    condition     = alltrue([for name, volume in aws_ebs_volume.database : volume.encrypted && volume.kms_key_id == var.database_kms_key_arn && volume.size >= 100 && aws_volume_attachment.database[name].instance_id == module.database[name].instance_id && !aws_volume_attachment.database[name].force_detach])
    error_message = "Database volumes must be encrypted with the database key and attached to the database tier without forced detachment."
  }
  assert {
    condition     = output.runtime_contract.patroni.synchronous_mode_strict && output.runtime_contract.patroni.synchronous_node_count == 1 && output.runtime_contract.postgresql.huge_pages == "off"
    error_message = "Runtime handoff must preserve durable replication and enclave hugepage reservations."
  }
}
run "shared_has_three_hosts" {
  command = plan
  variables {
    database_ami_id                  = null
    layout                           = "shared"
    trust_shared_host_administrators = true
  }
  assert {
    condition     = length(module.signer) == 3 && length(module.database) == 0 && length(output.database_members) == 3 && alltrue([for name, member in output.database_members : member.instance_id == output.signers[name].instance_id])
    error_message = "Shared placement must attach all three database members to the signer parents."
  }
  assert {
    condition     = output.runtime_contract.allocator.cpu_count == 2 && output.runtime_contract.allocator.memory_mib == 2048 && output.runtime_contract.preserve_allocator_on_enclave_restart
    error_message = "Shared runtime must reserve 2 vCPUs and 2 GiB across enclave restarts."
  }
}
run "shared_requires_explicit_trust" {
  command = plan
  variables { layout = "shared" }
  expect_failures = [var.trust_shared_host_administrators]
}
run "three_distinct_zones_required" {
  command = plan
  variables {
    nodes = {
      a = { subnet_id = "subnet-0123456789abcdef0", availability_zone = "us-east-1a" }
      b = { subnet_id = "subnet-0123456789abcdef1", availability_zone = "us-east-1b" }
    }
  }
  expect_failures = [var.nodes]
}
run "parent_capacity_required" {
  command = plan
  override_data {
    target = data.aws_ec2_instance_type.signer
    values = { default_vcpus = 2, memory_size = 8192, nitro_enclaves_support = "supported", supported_architectures = ["x86_64"] }
  }
  expect_failures = [terraform_data.placement]
}
run "ami_architecture_must_match" {
  command = plan
  override_data {
    target = data.aws_ami.signer
    values = { architecture = "arm64" }
  }
  expect_failures = [terraform_data.placement]
}
run "database_identity_is_separate" {
  command = plan
  variables { database_instance_profile_name = "signer" }
  expect_failures = [var.database_instance_profile_name]
}
run "database_encryption_is_separate" {
  command = plan
  variables { database_kms_key_arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111" }
  expect_failures = [var.database_kms_key_arn]
}
run "subnet_metadata_must_be_real" {
  command = plan
  override_data {
    target = data.aws_subnet.member["c"]
    values = { availability_zone = "us-east-1b", vpc_id = "vpc-0123456789abcdef0" }
  }
  expect_failures = [terraform_data.placement]
}

run "split_requires_database_ami" {
  command = plan
  variables { database_ami_id = null }
  expect_failures = [var.database_ami_id]
}
