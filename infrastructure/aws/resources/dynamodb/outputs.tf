output "tables" {
  value = { for kind, table in aws_dynamodb_table.store : kind => { name = table.name, arn = table.arn } }
}

# Autopilot SDK baseline, narrowed to the two tables and their actual runtime operations.
# No replication or customer-managed KMS key operations are needed by these regional test tables.
output "runtime_policy" {
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "SlashingReadAndCAS"
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem"]
        Resource = aws_dynamodb_table.store["slashing"].arn
      },
      {
        Sid      = "HistoryReadWriteAndPrune"
        Effect   = "Allow"
        Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:Query", "dynamodb:DeleteItem"]
        Resource = aws_dynamodb_table.store["history"].arn
      }
    ]
  })
}
