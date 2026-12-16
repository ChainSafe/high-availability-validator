output "tables" {
  value = { for kind, table in aws_dynamodb_table.store : kind => { name = table.name, arn = table.arn } }
}

# Autopilot SDK baseline, narrowed to the two tables and their actual runtime operations.
# No replication or customer-managed KMS key operations are needed by these regional test tables.
locals {
  runtime_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "SlashingReadAndCAS"
        Effect   = "Allow"
        Action   = ["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem"]
        Resource = aws_dynamodb_table.store["slashing"].arn
      },
      {
        Sid      = "HistoryReadWriteAndPrune"
        Effect   = "Allow"
        Action   = concat(["dynamodb:DescribeTable", "dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query"], var.prune_history ? ["dynamodb:DeleteItem"] : [])
        Resource = aws_dynamodb_table.store["history"].arn
      }
    ]
  })
}

output "runtime_policy" { value = local.runtime_policy }
output "store_user_name" { value = aws_iam_user.store.name }
output "store_user_arn" { value = aws_iam_user.store.arn }
