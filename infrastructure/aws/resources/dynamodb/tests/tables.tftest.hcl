mock_provider "aws" {}
variables { name = "test-dynamodb" }
run "regional_conditional_write_store" {
  command = apply
  assert {
    condition     = length(aws_dynamodb_table.store) == 2 && alltrue([for t in aws_dynamodb_table.store : t.hash_key == "pk" && t.range_key == "sk" && t.billing_mode == "PAY_PER_REQUEST" && t.server_side_encryption[0].enabled && !t.deletion_protection_enabled && length(t.ttl) == 0 && length(t.replica) == 0])
    error_message = "Create two encrypted regional tables with the SDK's key schema and no TTL or global replication."
  }
  assert {
    condition     = jsondecode(output.runtime_policy).Statement[0].Resource == aws_dynamodb_table.store["slashing"].arn && jsondecode(output.runtime_policy).Statement[1].Resource == aws_dynamodb_table.store["history"].arn && !contains(jsondecode(output.runtime_policy).Statement[0].Action, "dynamodb:DeleteItem") && contains(jsondecode(output.runtime_policy).Statement[1].Action, "dynamodb:DeleteItem")
    error_message = "History cleanup must not grant slashing deletion or access to other tables."
  }
}
