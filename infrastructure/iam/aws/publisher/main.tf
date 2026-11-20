locals {
  secret_actions    = ["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue", "secretsmanager:DescribeSecret", "secretsmanager:ListSecretVersionIds", "secretsmanager:UpdateSecretVersionStage", "secretsmanager:DeleteSecret", "secretsmanager:RestoreSecret"]
  parameter_actions = ["ssm:GetParameter", "ssm:PutParameter", "ssm:DeleteParameter"]
  key_actions       = ["kms:GetPublicKey", "kms:DescribeKey", "kms:ListResourceTags", "kms:TagResource", "kms:UntagResource"]
  policy = {
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid       = "NoOtherCapabilities"
        Effect    = "Deny"
        NotAction = concat(local.secret_actions, local.parameter_actions, local.key_actions, ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"])
        Resource  = "*"
      },
      {
        Sid         = "NoInnerKeyDecryption"
        Effect      = "Deny"
        Action      = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
        NotResource = var.storage_kms_key_arn
      },
      {
        Sid         = "OnlyNamedReleaseKeys"
        Effect      = "Deny"
        Action      = local.key_actions
        NotResource = sort(tolist(var.release_key_arns))
      },
      {
        Sid       = "NoOtherTagNames"
        Effect    = "Deny"
        Action    = ["kms:TagResource", "kms:UntagResource"]
        Resource  = "*"
        Condition = { "ForAnyValue:StringNotEquals" = { "aws:TagKeys" = ["ApprovedImageSha384"] } }
      },
      {
        Sid       = "ReleaseApprovalAndPublicKeys"
        Effect    = "Allow"
        Action    = local.key_actions
        Resource  = sort(tolist(var.release_key_arns))
        Condition = { "ForAllValues:StringEquals" = { "aws:TagKeys" = ["ApprovedImageSha384"] } }
      }
      ], [for service, config in {
        secretsmanager = { actions = local.secret_actions, resources = var.secretsmanager_secret_arns, context = "SecretARN" }
        ssm            = { actions = local.parameter_actions, resources = var.ssm_parameter_arns, context = "PARAMETER_ARN" }
        } : {
        Sid      = "CiphertextCRUD${service}"
        Effect   = "Allow"
        Action   = config.actions
        Resource = sort(tolist(config.resources))
        } if length(config.resources) > 0], [for service, resources in {
        secretsmanager = var.secretsmanager_secret_arns
        ssm            = var.ssm_parameter_arns
        } : {
        Sid         = "NoOtherSecrets${service}"
        Effect      = "Deny"
        Action      = "${service}:*"
        NotResource = length(resources) > 0 ? sort(tolist(resources)) : [var.storage_kms_key_arn]
        }], [for service, config in {
        secretsmanager = { resources = var.secretsmanager_secret_arns, context = "SecretARN" }
        ssm            = { resources = var.ssm_parameter_arns, context = "PARAMETER_ARN" }
        } : {
        Sid      = "OuterEncryption${service}"
        Effect   = "Allow"
        Action   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
        Resource = var.storage_kms_key_arn
        Condition = { StringEquals = {
          "kms:ViaService"                          = "${service}.${var.region}.amazonaws.com"
          "kms:EncryptionContext:${config.context}" = sort(tolist(config.resources))
        } }
      } if length(config.resources) > 0], [
      {
        Sid       = "NoDirectOuterDecryption"
        Effect    = "Deny"
        Action    = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"]
        Resource  = var.storage_kms_key_arn
        Condition = { StringNotEquals = { "kms:ViaService" = ["secretsmanager.${var.region}.amazonaws.com", "ssm.${var.region}.amazonaws.com"] } }
      }
    ])
  }
}
resource "aws_iam_role_policy" "publisher" {
  name   = "${var.name}-publish-secrets"
  role   = var.role_name
  policy = jsonencode(local.policy)
}
