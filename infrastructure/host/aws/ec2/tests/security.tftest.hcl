mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                  = "test-host"
  ami_id                = "ami-0123456789abcdef0"
  subnet_id             = "subnet-0123456789abcdef0"
  security_group_ids    = ["sg-0123456789abcdef0"]
  instance_profile_name = "test-host"
  ebs_kms_key_arn       = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "nitro_private_host" {
  command = plan
  assert {
    condition     = aws_instance.this.enclave_options[0].enabled && aws_instance.this.metadata_options[0].http_tokens == "required" && !aws_instance.this.associate_public_ip_address && aws_instance.this.root_block_device[0].encrypted && aws_instance.this.user_data == null
    error_message = "Nitro hosts must be private, use IMDSv2, encrypt disks and contain no user-data secrets."
  }
}
run "trusted_host" {
  command = plan
  variables { mode = "trusted-host" }
  assert {
    condition     = !aws_instance.this.enclave_options[0].enabled && aws_instance.this.metadata_options[0].http_tokens == "required"
    error_message = "Trusted-host mode disables enclaves but preserves metadata hardening."
  }
}
