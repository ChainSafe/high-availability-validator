output "table_name" {
  value = aws_dynamodb_table.this.name
}
output "table_arn" {
  value = aws_dynamodb_table.this.arn
}
output "access_policy_json" {
  description = "Attach to the store identity; in Nitro mode never attach to the parent. No delete or scan access."
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:GetItem", "dynamodb:PutItem"]
      Resource = aws_dynamodb_table.this.arn
    }]
  })
}
