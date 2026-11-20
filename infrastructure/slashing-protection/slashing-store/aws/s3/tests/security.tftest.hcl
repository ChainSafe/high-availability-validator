mock_provider "aws" {
  source          = "../../../../tests"
  override_during = plan
}
variables {
  bucket_name = "test-store"
  kms_key_arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "durable_private_store" {
  command = plan
  assert {
    condition     = aws_s3_bucket_versioning.this.versioning_configuration[0].status == "Enabled" && aws_s3_bucket_public_access_block.this.block_public_policy && aws_s3_bucket_public_access_block.this.restrict_public_buckets && !aws_s3_bucket.this.force_destroy && jsondecode(aws_s3_bucket_policy.this.policy).Statement[0].Effect == "Deny"
    error_message = "Store durability/schema/privacy contract changed."
  }
  assert {
    condition     = !can(regex("Delete|Scan", output.access_policy_json))
    error_message = "Slashing runtime identity must never receive delete/scan permissions."
  }
}
