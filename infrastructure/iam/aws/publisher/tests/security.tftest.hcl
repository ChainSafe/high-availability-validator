mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                       = "test"
  role_name                  = "publisher"
  region                     = "us-east-1"
  release_key_arns           = ["arn:aws:kms:us-east-1:123456789012:key/22222222-2222-2222-2222-222222222222"]
  storage_kms_key_arn        = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
  secretsmanager_secret_arns = ["arn:aws:secretsmanager:us-east-1:123456789012:secret:test-abcdef"]
  ssm_parameter_arns         = ["arn:aws:ssm:us-east-1:123456789012:parameter/test/tls"]
}
run "publish_only" {
  command = plan
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "NoOtherCapabilities" && !contains(s.NotAction, "iam:PassRole") && !contains(s.NotAction, "kms:PutKeyPolicy") && !contains(s.NotAction, "kms:CreateGrant")]) == 1
    error_message = "Publishing must not confer deployment, identity, grant or policy authority."
  }
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "NoInnerKeyDecryption" && s.NotResource == var.storage_kms_key_arn]) == 1 && length([for s in local.policy.Statement : s if s.Sid == "NoDirectOuterDecryption"]) == 1
    error_message = "Only service-mediated outer encryption is permitted; inner decryption is forbidden."
  }
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "ReleaseApprovalAndPublicKeys" && s.Condition["ForAllValues:StringEquals"]["aws:TagKeys"] == ["ApprovedImageSha384"]]) == 1
    error_message = "Only the approval tag may change."
  }
}
run "no_ssm_objects" {
  command = plan
  variables { ssm_parameter_arns = [] }
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "CiphertextCRUDssm"]) == 0
    error_message = "No empty resource allow statements."
  }
}
