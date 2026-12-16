variables {
  aws_account_id           = "123456789012"
  state_bucket_name        = "example-terraform-state"
  bootstrap_admin_role_arn = "arn:aws:iam::123456789012:role/InfrastructureAdmin"
}

mock_provider "aws" {
  mock_resource "aws_s3_bucket" {
    override_during = plan
    defaults = {
      id  = "example-terraform-state"
      arn = "arn:aws:s3:::example-terraform-state"
    }
  }
}

run "protected_state_bucket" {
  command = plan
  assert {
    condition     = !aws_s3_bucket.state.force_destroy && aws_s3_bucket_versioning.state.versioning_configuration[0].status == "Enabled"
    error_message = "Keep versioned state after test deployment cleanup."
  }
  assert {
    condition = (
      aws_s3_bucket_public_access_block.state.block_public_acls &&
      aws_s3_bucket_public_access_block.state.block_public_policy &&
      aws_s3_bucket_public_access_block.state.ignore_public_acls &&
      aws_s3_bucket_public_access_block.state.restrict_public_buckets &&
      aws_s3_bucket_ownership_controls.state.rule[0].object_ownership == "BucketOwnerEnforced"
    )
    error_message = "Disable ACLs and block every public-access path."
  }
  assert {
    condition     = one(aws_s3_bucket_server_side_encryption_configuration.state.rule).apply_server_side_encryption_by_default[0].sse_algorithm == "AES256"
    error_message = "Encrypt state without a separate customer-managed key."
  }
  assert {
    condition = (
      jsondecode(aws_s3_bucket_policy.state.policy).Statement[0].Condition.Bool["aws:SecureTransport"] == "false" &&
      toset(jsondecode(aws_s3_bucket_policy.state.policy).Statement[1].Condition.ArnNotEquals["aws:PrincipalArn"]) == toset(local.admin_arns) &&
      alltrue([for statement in jsondecode(aws_s3_bucket_policy.state.policy).Statement : statement.Effect == "Deny" && statement.Action == "s3:*" && length(statement.Resource) == 2])
    )
    error_message = "Enforce TLS and deny access outside the exact administrator role and account root."
  }
}

run "reject_wrong_account_administrator" {
  command = plan
  variables { bootstrap_admin_role_arn = "arn:aws:iam::210987654321:role/InfrastructureAdmin" }
  expect_failures = [var.bootstrap_admin_role_arn]
}
