mock_provider "aws" {
  source          = "../../../../tests"
  override_during = plan
}
variables {
  name        = "test-store"
  kms_key_arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "durable_private_store" {
  command = plan
  assert {
    condition     = aws_dynamodb_table.this.hash_key == "pk" && aws_dynamodb_table.this.range_key == "sk" && aws_dynamodb_table.this.deletion_protection_enabled && aws_dynamodb_table.this.point_in_time_recovery[0].enabled && length(aws_dynamodb_table.this.replica) == 0 && length(aws_dynamodb_table.this.ttl) == 0
    error_message = "Store durability/schema/privacy contract changed."
  }
  assert {
    condition     = !can(regex("Delete|Scan", output.access_policy_json))
    error_message = "Slashing runtime identity must never receive delete/scan permissions."
  }
}
