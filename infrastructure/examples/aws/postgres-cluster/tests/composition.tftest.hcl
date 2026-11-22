mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
  override_resource {
    target          = module.cluster.module.signer["a"].aws_instance.this
    values          = { id = "i-0123456789abc0000", private_ip = "10.20.1.10" }
    override_during = plan
  }
  override_resource {
    target          = module.cluster.module.signer["b"].aws_instance.this
    values          = { id = "i-0123456789abc0100", private_ip = "10.20.2.10" }
    override_during = plan
  }
  override_resource {
    target          = module.cluster.module.signer["c"].aws_instance.this
    values          = { id = "i-0123456789abc0200", private_ip = "10.20.3.10" }
    override_during = plan
  }
  override_resource {
    target          = module.cluster.module.database["a"].aws_instance.this
    values          = { id = "i-0123456789abc1000", private_ip = "10.20.1.20" }
    override_during = plan
  }
  override_resource {
    target          = module.cluster.module.database["b"].aws_instance.this
    values          = { id = "i-0123456789abc1100", private_ip = "10.20.2.20" }
    override_during = plan
  }
  override_resource {
    target          = module.cluster.module.database["c"].aws_instance.this
    values          = { id = "i-0123456789abc1200", private_ip = "10.20.3.20" }
    override_during = plan
  }
  mock_data "aws_ec2_instance_type" {
    defaults = { default_vcpus = 4, memory_size = 16384, nitro_enclaves_support = "supported", supported_architectures = ["x86_64"] }
  }
  mock_data "aws_ami" { defaults = { architecture = "x86_64" } }
  override_data {
    target = module.cluster.data.aws_subnet.member["a"]
    values = { availability_zone = "us-east-1a", vpc_id = "vpc-0123456789abcdef0" }
  }
  override_data {
    target = module.cluster.data.aws_subnet.member["b"]
    values = { availability_zone = "us-east-1b", vpc_id = "vpc-0123456789abcdef0" }
  }
  override_data {
    target = module.cluster.data.aws_subnet.member["c"]
    values = { availability_zone = "us-east-1c", vpc_id = "vpc-0123456789abcdef0" }
  }
}
variables {
  deployment = {
    name                 = "test-signer"
    region               = "us-east-1"
    account_id           = "123456789012"
    provisioner_role_arn = "arn:aws:iam::123456789012:role/protected"
    vpc_id               = "vpc-0123456789abcdef0"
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
}
run "shared_contract" {
  command = plan
  variables {
    layout                           = "shared"
    trust_shared_host_administrators = true
  }
  assert {
    condition     = length(output.signers) == 3 && length(output.database_members) == 3 && output.runtime_contract.layout == "shared"
    error_message = "The test deployment must preserve shared three-host placement."
  }
}
run "split_contract" {
  command = plan
  variables { layout = "split" }
  assert {
    condition     = length(output.signers) == 3 && length(output.database_members) == 3 && output.runtime_contract.layout == "split"
    error_message = "Split placement must remain available."
  }
}
