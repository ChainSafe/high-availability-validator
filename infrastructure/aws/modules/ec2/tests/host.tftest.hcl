mock_provider "aws" {
  mock_data "aws_ami" {
    defaults = {
      id                  = "ami-0123456789abcdef0"
      architecture        = "arm64"
      root_device_type    = "ebs"
      virtualization_type = "hvm"
      name                = "al2023-ami-2023.12.20261120.0-kernel-6.1-arm64"
    }
  }
  mock_data "aws_subnet" {
    defaults = { vpc_id = "vpc-12345678", availability_zone = "us-east-2a", cidr_block = "10.0.1.0/24" }
  }
  mock_data "aws_security_group" { defaults = { vpc_id = "vpc-12345678" } }
  mock_data "aws_region" { defaults = { region = "us-east-2" } }
}
variables {
  name               = "signer-a"
  ami_id             = "ami-0123456789abcdef0"
  subnet_id          = "subnet-11111111"
  private_ip         = "10.0.1.10"
  security_group_ids = ["sg-12345678"]
}
run "private_enclave_host" {
  command = plan
  assert {
    condition     = aws_instance.host.instance_type == "m7g.xlarge" && aws_instance.host.enclave_options[0].enabled && !aws_instance.host.associate_public_ip_address
    error_message = "Create one private On-Demand enclave-capable host."
  }
  assert {
    condition     = aws_instance.host.metadata_options[0].http_tokens == "required" && aws_instance.host.metadata_options[0].http_put_response_hop_limit == 1 && aws_instance.host.root_block_device[0].encrypted
    error_message = "Require IMDSv2 and encrypted root storage."
  }
  assert {
    condition     = length(aws_ebs_volume.data) == 0 && aws_instance.host.user_data == null
    error_message = "Signer-only hosts need no database disk or startup payload."
  }
  assert {
    condition     = toset(jsondecode(aws_iam_role_policy.ssm.policy).Statement[0].Action) == toset(["ssm:UpdateInstanceInformation", "ssmmessages:CreateControlChannel", "ssmmessages:OpenControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenDataChannel"])
    error_message = "Host IAM grants only SSM transport, never secret reads or KMS decryption."
  }
}
run "persistent_database_disk" {
  command = plan
  variables { data_volume_size_gib = 100 }
  assert {
    condition     = aws_ebs_volume.data[0].encrypted && aws_ebs_volume.data[0].type == "gp3" && aws_ebs_volume.data[0].availability_zone == "us-east-2a" && aws_ebs_volume.data[0].iops == 3000 && !aws_volume_attachment.data[0].force_detach
    error_message = "Attach an encrypted, separately managed gp3 disk in the host AZ without forced detach."
  }
}
run "reject_wrong_architecture" {
  command = plan
  override_data {
    target = data.aws_ami.host
    values = { architecture = "x86_64" }
  }
  expect_failures = [aws_instance.host]
}
run "reject_cross_vpc" {
  command = plan
  override_data {
    target = data.aws_security_group.host["0"]
    values = { vpc_id = "vpc-87654321" }
  }
  expect_failures = [aws_instance.host]
}
run "reject_outside_subnet" {
  command = plan
  variables { private_ip = "10.0.2.10" }
  expect_failures = [aws_instance.host]
}

run "compose_with_new_security_group" {
  command = plan
  module {
    source = "./tests/composition"
  }
}

run "file_host_without_enclave" {
  command = plan
  variables { enclave_enabled = false }
  assert {
    condition = (
      !aws_instance.host.enclave_options[0].enabled &&
      aws_instance.host.instance_type == "t4g.micro" &&
      aws_instance.host.credit_specification[0].cpu_credits == "standard" &&
      aws_instance.host.root_block_device[0].volume_size == 8 && !aws_instance.host.monitoring
    )
    error_message = "Use a small non-TEE host with basic monitoring and no surplus CPU-credit charges."
  }
}
