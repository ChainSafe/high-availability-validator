mock_provider "aws" {}

variables {
  name      = "test-signer"
  admin_arn = "arn:aws:iam::123456789012:role/InfrastructureAdmin"
  parent_role_arns = {
    a = "arn:aws:iam::123456789012:role/signer-a"
    b = "arn:aws:iam::123456789012:role/signer-b"
  }
  measurements = {
    PCR0 = join("", [for i in range(48) : "a1"])
    PCR1 = join("", [for i in range(48) : "b2"])
    PCR2 = join("", [for i in range(48) : "c3"])
  }
}

run "attested_key" {
  command = apply
  assert {
    condition     = aws_kms_key.bundle.customer_master_key_spec == "RSA_4096" && aws_kms_key.bundle.key_usage == "ENCRYPT_DECRYPT" && !aws_kms_key.bundle.multi_region
    error_message = "Offline bundles require a regional RSA-4096 encryption key."
  }
  assert {
    condition     = data.external.pcr3.result.a == "84fc7c9764c6314b62be5c5bd5fdd6d4d02d1569809760cb706200c254683e07b5fd7f729f001e14ff6ddd172d276b81" && data.external.pcr3.result.b == "c78c4dfb75e3e18316fb1f7bed36866473c9b205c490bd490424e5f97be9786c17540c52754d1181eb4dc271a5781a01"
    error_message = "PCR3 must hash binary zero padding and each exact role ARN with SHA-384."
  }
  assert {
    condition = alltrue([for i, host in sort(keys(var.parent_role_arns)) :
      jsondecode(aws_kms_key.bundle.policy).Statement[i].Principal.AWS == var.parent_role_arns[host] &&
      jsondecode(aws_kms_key.bundle.policy).Statement[i].Action == "kms:Decrypt" &&
      jsondecode(aws_kms_key.bundle.policy).Statement[i].Condition.StringEqualsIgnoreCase == {
        "kms:RecipientAttestation:ImageSha384" = var.measurements.PCR0
        "kms:RecipientAttestation:PCR1"        = var.measurements.PCR1
        "kms:RecipientAttestation:PCR2"        = var.measurements.PCR2
        "kms:RecipientAttestation:PCR3"        = data.external.pcr3.result[host]
      }
    ])
    error_message = "Every Decrypt grant must bind the image and the caller's own parent role."
  }
  assert {
    condition     = length(jsondecode(aws_kms_key.bundle.policy).Statement) == 3 && jsondecode(aws_kms_key.bundle.policy).Statement[2].Principal.AWS == var.admin_arn && !contains(jsondecode(aws_kms_key.bundle.policy).Statement[2].Action, "kms:Decrypt") && !strcontains(aws_kms_key.bundle.policy, ":root")
    error_message = "Only the independent administrator may manage the key; no other grants may bypass attestation."
  }
}

run "image_upgrade_preserves_key" {
  command = apply
  variables {
    measurements = { PCR0 = join("", [for i in range(48) : "d4"]), PCR1 = join("", [for i in range(48) : "e5"]), PCR2 = join("", [for i in range(48) : "f6"]) }
  }
  assert {
    condition     = output.key_id == run.attested_key.key_id && jsondecode(aws_kms_key.bundle.policy).Statement[0].Condition.StringEqualsIgnoreCase["kms:RecipientAttestation:ImageSha384"] == var.measurements.PCR0
    error_message = "Changing image measurements must update the policy without replacing the bundle key."
  }
}

run "reject_parent_as_administrator" {
  command = plan
  variables { admin_arn = "arn:aws:iam::123456789012:role/signer-a" }
  expect_failures = [aws_kms_key.bundle]
}

run "reject_debug_measurements" {
  command = plan
  variables {
    measurements = { PCR0 = join("", [for i in range(96) : "0"]), PCR1 = join("", [for i in range(48) : "b2"]), PCR2 = join("", [for i in range(48) : "c3"]) }
  }
  expect_failures = [var.measurements]
}
