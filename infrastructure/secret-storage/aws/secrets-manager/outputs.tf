output "secret_arn" {
  value = aws_secretsmanager_secret.this.arn
}
output "read_policy_json" {
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = aws_secretsmanager_secret.this.arn
    }]
  })
}
output "publish_policy_json" {
  description = "Ciphertext publication and deletion; no policy or encryption-key administration."
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:PutSecretValue", "secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret", "secretsmanager:ListSecretVersionIds", "secretsmanager:UpdateSecretVersionStage", "secretsmanager:DeleteSecret", "secretsmanager:RestoreSecret"]
      Resource = aws_secretsmanager_secret.this.arn
    }]
  })
}
