data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

locals {
  account_root_arn     = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root"
  rds_service_role_arn = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:role/aws-service-role/rds.amazonaws.com/AWSServiceRoleForRDS"
}

resource "aws_secretsmanager_secret_policy" "admin" {
  secret_arn          = aws_rds_cluster.database.master_user_secret[0].secret_arn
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
            "aws:PrincipalArn" = [local.account_root_arn, local.rds_service_role_arn]
          }
        }
      },
      {
        # Only AWS's RDS service-linked role can perform these maintenance operations.
        # Never exempt GetSecretValue, policy edits, deletion, or replication.
        Sid       = "LimitRdsServiceToManagedRotation"
        Effect    = "Deny"
        Principal = "*"
        NotAction = [
          "secretsmanager:DescribeSecret",
          "secretsmanager:ListSecretVersionIds",
          "secretsmanager:PutSecretValue",
          "secretsmanager:RotateSecret",
          "secretsmanager:UpdateSecret",
          "secretsmanager:UpdateSecretVersionStage",
          "secretsmanager:TagResource",
        ]
        Resource = "*"
        Condition = {
          ArnEquals = {
            "aws:PrincipalArn" = local.rds_service_role_arn
          }
        }
      }
    ]
  })

  lifecycle {
    precondition {
      condition     = data.aws_caller_identity.current.arn == local.account_root_arn
      error_message = "The administrator secret and its policy must be managed with the AWS account root identity."
    }
  }
}
