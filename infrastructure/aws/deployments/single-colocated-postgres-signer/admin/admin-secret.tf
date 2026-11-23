data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

locals {
  account_root_arn = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"
}

# Root publishes the password outside Terraform; hosts receive only its verifier.
# Disposable test only: deletion is permanent and has no recovery window.
resource "aws_secretsmanager_secret" "admin" {
  name                    = "${var.name}/postgres/admin"
  description             = "Emergency PostgreSQL administrator credential; account-root access and management only"
  recovery_window_in_days = 0
}

resource "aws_secretsmanager_secret_policy" "admin" {
  secret_arn          = aws_secretsmanager_secret.admin.arn
  block_public_policy = true

  # Match the caller, not an account Principal that can delegate to IAM identities.
  # Deny all per-secret operations, including policy replacement and new secret versions.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyAdminSecretAccessExceptRoot"
        Effect    = "Deny"
        Principal = "*"
        Action    = "secretsmanager:*"
        Resource  = "*"
        Condition = {
          ArnNotEquals = {
            "aws:PrincipalArn" = [local.account_root_arn]
          }
        }
      }
    ]
  })

  lifecycle {
    precondition {
      condition     = split(":", var.bootstrap_admin_role_arn)[4] == data.aws_caller_identity.current.account_id
      error_message = "The bootstrap administrator role must belong to this AWS account."
    }
    precondition {
      condition     = data.aws_caller_identity.current.arn == local.account_root_arn
      error_message = "The administrator secret and its policy must be managed with the AWS account root identity."
    }
  }
}
