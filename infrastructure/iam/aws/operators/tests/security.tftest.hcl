mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                           = "test-signer"
  publisher_federation_role_arns = ["arn:aws:iam::123456789012:role/publisher-sso"]
  devops_federation_role_arns    = ["arn:aws:iam::123456789012:role/devops-sso"]
}
run "separate_operator_trust" {
  command = plan
  assert {
    condition     = jsondecode(aws_iam_role.publisher.assume_role_policy).Statement[0].Principal.AWS == ["arn:aws:iam::123456789012:role/publisher-sso"] && aws_iam_role.publisher.max_session_duration == 3600
    error_message = "Publisher trust must use explicit federation roles and short sessions."
  }
  assert {
    condition     = jsondecode(aws_iam_role.devops.assume_role_policy).Statement[0].Principal.AWS == ["arn:aws:iam::123456789012:role/devops-sso"]
    error_message = "DevOps must have separate trust."
  }
}
run "reject_shared_operator_trust" {
  command = plan
  variables { devops_federation_role_arns = ["arn:aws:iam::123456789012:role/publisher-sso"] }
  expect_failures = [var.devops_federation_role_arns]
}
