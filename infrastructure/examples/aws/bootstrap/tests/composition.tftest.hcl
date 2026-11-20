mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                           = "test-signer"
  region                         = "us-east-1"
  account_id                     = "123456789012"
  bootstrap_role_arn             = "arn:aws:iam::123456789012:role/bootstrap"
  publisher_federation_role_arns = ["arn:aws:iam::123456789012:role/publisher-sso"]
  devops_federation_role_arns    = ["arn:aws:iam::123456789012:role/devops-sso"]
}
run "bootstrap_handoff" {
  command = plan
  assert {
    condition     = output.operator_roles.devops_role_name == "test-signer-devops"
    error_message = "Bootstrap must export the separate DevOps role for protected policy attachment."
  }
}
