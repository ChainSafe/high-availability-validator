mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  deployment = {
    name                  = "test-signer"
    region                = "us-east-1"
    account_id            = "123456789012"
    devops_role_arn       = "arn:aws:iam::123456789012:role/devops"
    mode                  = "nitro"
    ami_id                = "ami-0123456789abcdef0"
    subnet_ids            = { a = "subnet-0123456789abcdef0", b = "subnet-0123456789abcdef1" }
    security_group_ids    = ["sg-0123456789abcdef0"]
    instance_profile_name = "test-host"
    ebs_kms_key_arn       = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
  }
}
run "one_host_per_subnet" {
  command = plan
  assert {
    condition     = length(output.hosts) == 2
    error_message = "Hosts composition must retain capacity in each supplied subnet."
  }
}
