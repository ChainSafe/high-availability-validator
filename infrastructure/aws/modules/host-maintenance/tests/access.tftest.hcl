mock_provider "aws" {
  mock_resource "aws_ssm_document" {
    defaults = { arn = "arn:aws:ssm:us-east-2:123456789012:document/test-host-status-123456789012" }
  }
  mock_resource "aws_iam_policy" {
    defaults = { arn = "arn:aws:iam::123456789012:policy/test-host-maintenance" }
  }
}
variables {
  name              = "test"
  operator_role_arn = "arn:aws:iam::123456789012:role/DevOps"
  instance_arns     = ["arn:aws:ec2:us-east-2:123456789012:instance/i-1234567890abcdef0"]
}
run "restricted_maintenance" {
  command = apply
  assert {
    condition     = aws_iam_role.maintenance.permissions_boundary == aws_iam_policy.maintenance.arn && aws_iam_role_policy_attachment.maintenance.policy_arn == aws_iam_policy.maintenance.arn
    error_message = "The role must carry the same restricted policy as grant and permissions boundary."
  }
  assert {
    condition     = toset(jsondecode(aws_iam_policy.maintenance.policy).Statement[2].NotAction) == toset(["ssm:SendCommand", "ssm:GetCommandInvocation"]) && jsondecode(aws_iam_policy.maintenance.policy).Statement[2].Effect == "Deny"
    error_message = "Explicitly deny shell sessions, IAM edits, secrets, KMS, and document mutation."
  }
  assert {
    condition     = jsondecode(aws_iam_policy.maintenance.policy).Statement[3].NotResource == concat([aws_ssm_document.status.arn], sort(tolist(var.instance_arns))) && jsondecode(aws_iam_policy.maintenance.policy).Statement[3].Effect == "Deny"
    error_message = "Only the fixed status document and named instances may receive SendCommand."
  }
  assert {
    condition     = !contains(keys(jsondecode(aws_ssm_document.status.content)), "parameters") && endswith(aws_ssm_document.status.name, substr(sha256(aws_ssm_document.status.content), 0, 12))
    error_message = "Maintenance must not accept caller-supplied shell commands; the document name binds its content."
  }
}
run "reject_account_root_trust" {
  command = plan
  variables { operator_role_arn = "arn:aws:iam::123456789012:root" }
  expect_failures = [var.operator_role_arn]
}
run "reject_wildcard_targets" {
  command = plan
  variables { instance_arns = ["arn:aws:ec2:us-east-2:123456789012:instance/*"] }
  expect_failures = [var.instance_arns]
}
