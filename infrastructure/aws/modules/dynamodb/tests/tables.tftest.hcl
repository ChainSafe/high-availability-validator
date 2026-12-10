mock_provider "aws" {}
variables { name = "test-dynamodb" }
run "regional_conditional_write_store" {
  command = apply
  assert {
    condition     = length(aws_dynamodb_table.store) == 2 && alltrue([for t in aws_dynamodb_table.store : t.hash_key == "pk" && t.range_key == "sk" && t.billing_mode == "PAY_PER_REQUEST" && t.server_side_encryption[0].enabled && t.deletion_protection_enabled && length(t.ttl) == 0 && length(t.replica) == 0])
    error_message = "Create two encrypted regional tables with the SDK's key schema and no TTL or global replication."
  }
  assert {
    condition     = jsondecode(output.runtime_policy).Statement[0].Resource == aws_dynamodb_table.store["slashing"].arn && jsondecode(output.runtime_policy).Statement[1].Resource == aws_dynamodb_table.store["history"].arn && !contains(jsondecode(output.runtime_policy).Statement[0].Action, "dynamodb:DeleteItem") && contains(jsondecode(output.runtime_policy).Statement[1].Action, "dynamodb:DeleteItem")
    error_message = "History cleanup must not grant slashing deletion or access to other tables."
  }
  assert {
    condition     = aws_iam_user_policy.store.user == output.store_user_name && aws_iam_user_policy.store.policy == output.runtime_policy && alltrue([for s in jsondecode(output.runtime_policy).Statement : contains(s.Action, "dynamodb:DescribeTable")])
    error_message = "The bundle's store user needs the runtime policy and read-only startup table checks."
  }
}

run "history_without_pruning" {
  command = plan
  variables { prune_history = false }
  assert {
    condition     = !contains(jsondecode(output.runtime_policy).Statement[1].Action, "dynamodb:DeleteItem")
    error_message = "Disabling pruning must remove history deletion permission."
  }
}

run "deliberate_test_teardown" {
  command = plan
  variables { deletion_protection_enabled = false }
  assert {
    condition     = alltrue([for table in aws_dynamodb_table.store : !table.deletion_protection_enabled])
    error_message = "The operator must be able to disable protection before deliberately destroying a test store."
  }
}
