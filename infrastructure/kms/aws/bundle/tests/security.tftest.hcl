mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                  = "test-bundle"
  provisioner_role_arns = ["arn:aws:iam::123456789012:role/provisioner"]
  publisher_role_arns   = ["arn:aws:iam::123456789012:role/publisher"]
  parent_role_arns      = ["arn:aws:iam::123456789012:role/host"]
}
run "sealed_attested_release" {
  command = plan
  assert {
    condition     = aws_kms_key.this.customer_master_key_spec == "RSA_4096" && aws_kms_key.this.bypass_policy_lockout_safety_check
    error_message = "HSE must support offline encryption and deliberately seal policy administration."
  }
  assert {
    condition     = !contains(keys(aws_kms_key.this.tags), "ApprovedImageSha384") && length([for s in local.runtime_policy.Statement : s if s.Sid == "DenyMissingApproval"]) == 1
    error_message = "No approval must fail closed, including when a policy variable is absent."
  }
  assert {
    condition     = length([for s in local.key_policy.Statement : s if s.Effect == "Deny" && contains(["SealHSEKeyPolicy", "DenyDebugEnclaves", "DenyUnattestedRelease", "NoOtherDecryptPrincipal"], s.Sid)]) == 4
    error_message = "Seal policies, exclude debug/missing attestation and reject non-runtime callers."
  }
  assert {
    condition     = local.runtime_policy.Statement[0].Condition.StringEqualsIgnoreCase["kms:RecipientAttestation:ImageSha384"] == "$${aws:ResourceTag/ApprovedImageSha384}" && length([for s in local.runtime_policy.Statement : s if s.Sid == "DenyOtherImage"]) == 1
    error_message = "The runtime IAM policy must compare the actual attestation against the publisher-owned tag and deny mismatches."
  }
  assert {
    condition     = length(local.key_policy.Statement[2].Principal.AWS) == 1 && local.key_policy.Statement[2].Principal.AWS[0] == "arn:aws:iam::123456789012:root" && length(local.key_policy.Statement[2].Condition.ArnEquals["aws:PrincipalArn"]) == 1 && local.key_policy.Statement[2].Condition.ArnEquals["aws:PrincipalArn"][0] == "arn:aws:iam::123456789012:role/host" && local.key_policy.Statement[2].Action == "kms:Decrypt"
    error_message = "Delegate only decrypt for the exact runtime role; direct key-policy grants must not bypass conditional IAM."
  }
  assert {
    condition     = length([for s in local.key_policy.Statement : s if s.Sid == "PublisherChangesOnlyApprovalTag" && s.Condition["ForAllValues:StringEquals"]["aws:TagKeys"] == ["ApprovedImageSha384"]]) == 1
    error_message = "The publisher must not change arbitrary tags or policies."
  }
}
run "trusted_host_is_explicit" {
  command = plan
  variables { mode = "trusted-host" }
  assert {
    condition     = !aws_kms_key.this.bypass_policy_lockout_safety_check && length(keys(local.runtime_policy.Statement[0].Condition)) == 0
    error_message = "Trusted-host uses ordinary IAM decrypt and does not claim HSE guarantees."
  }
}
run "reject_provisioner_as_publisher" {
  command = plan
  variables { publisher_role_arns = ["arn:aws:iam::123456789012:role/provisioner"] }
  expect_failures = [var.publisher_role_arns]
}
run "reject_operator_as_runtime" {
  command = plan
  variables { parent_role_arns = ["arn:aws:iam::123456789012:role/publisher"] }
  expect_failures = [var.parent_role_arns]
}
run "reject_terraform_approval" {
  command = plan
  variables { tags = { approvedimagesha384 = "fake" } }
  expect_failures = [var.tags]
}
