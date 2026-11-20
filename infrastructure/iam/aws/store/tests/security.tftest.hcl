mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                        = "enclave-store"
  credential_issuer_role_arns = []
  access_policies             = {}
}
run "disabled_without_broker" {
  command = plan
  assert {
    condition     = jsondecode(aws_iam_role.this.assume_role_policy).Statement[0].Effect == "Deny" && jsondecode(aws_iam_role.this.assume_role_policy).Statement[0].Principal == "*"
    error_message = "No configured broker must mean nobody can assume the store role."
  }
}
run "explicit_broker_only" {
  command = plan
  variables { credential_issuer_role_arns = ["arn:aws:iam::123456789012:role/broker"] }
  assert {
    condition     = jsondecode(aws_iam_role.this.assume_role_policy).Statement[0].Principal.AWS == ["arn:aws:iam::123456789012:role/broker"]
    error_message = "Trust must contain only the configured broker identity."
  }
}
