data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

# The secrets uploader publishes the password outside Terraform; hosts receive only its verifier.
resource "aws_secretsmanager_secret" "admin" {
  name                    = "${var.name}/postgres/admin"
  description             = "Emergency PostgreSQL administrator credential; account-root retrieval only"
  recovery_window_in_days = 30
}

resource "aws_secretsmanager_secret_policy" "admin" {
  secret_arn          = aws_secretsmanager_secret.admin.arn
  block_public_policy = true

  # A root ARN in Principal delegates to the account. Compare the actual caller instead.
  # GetSecretValue is also required per secret by BatchGetSecretValue.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyAdminPasswordRetrievalExceptAccountRoot"
      Effect    = "Deny"
      Principal = "*"
      Action    = "secretsmanager:GetSecretValue"
      Resource  = "*"
      Condition = {
        ArnNotEquals = {
          "aws:PrincipalArn" = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"
        }
      }
    }]
  })
}
