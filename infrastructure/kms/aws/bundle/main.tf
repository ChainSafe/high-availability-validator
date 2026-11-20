locals {
  approval_tag     = "ApprovedImageSha384"
  zero_measurement = join("", [for i in range(96) : "0"])
  runtime_accounts = distinct([for arn in var.parent_role_arns : "arn:aws:iam::${split(":", arn)[4]}:root"])
  key_policy = {
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid       = "ProvisioningMetadataAndLifecycle"
        Effect    = "Allow"
        Principal = { AWS = sort(tolist(var.provisioner_role_arns)) }
        Action    = concat(["kms:DescribeKey", "kms:GetKeyPolicy", "kms:ListResourceTags", "kms:GetKeyRotationStatus", "kms:CreateAlias", "kms:EnableKey", "kms:DisableKey", "kms:ScheduleKeyDeletion", "kms:CancelKeyDeletion"], var.mode == "trusted-host" ? ["kms:PutKeyPolicy"] : [])
        Resource  = "*"
      },
      {
        Sid       = "PublishersGetPublicWrappingKey"
        Effect    = "Allow"
        Principal = { AWS = sort(tolist(var.publisher_role_arns)) }
        Action    = ["kms:GetPublicKey", "kms:DescribeKey", "kms:ListResourceTags"]
        Resource  = "*"
      },
      {
        # Account delegation requires an IAM allow. A direct role grant here would bypass
        # a conditional IAM allow. The principal restriction remains fixed in the key policy.
        Sid       = "DelegateReleaseOnlyToRuntimeIAM"
        Effect    = "Allow"
        Principal = { AWS = local.runtime_accounts }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { ArnEquals = { "aws:PrincipalArn" = sort(tolist(var.parent_role_arns)) } }
      },
      {
        Sid       = "NoOtherDecryptPrincipal"
        Effect    = "Deny"
        Principal = "*"
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = sort(tolist(var.parent_role_arns)) } }
      },
      {
        Sid       = "PreventAlternateReleasePaths"
        Effect    = "Deny"
        Principal = "*"
        Action    = ["kms:CreateGrant", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DeriveSharedSecret", "kms:ImportKeyMaterial"]
        Resource  = "*"
      }
      ], [for statement in [
        {
          Sid       = "PublisherChangesOnlyApprovalTag"
          Effect    = "Allow"
          Principal = { AWS = sort(tolist(var.publisher_role_arns)) }
          Action    = ["kms:TagResource", "kms:UntagResource"]
          Resource  = "*"
          Condition = { "ForAllValues:StringEquals" = { "aws:TagKeys" = [local.approval_tag] } }
        },
        {
          Sid       = "NoOtherApprovalWriter"
          Effect    = "Deny"
          Principal = "*"
          Action    = ["kms:TagResource", "kms:UntagResource"]
          Resource  = "*"
          Condition = {
            ArnNotEquals                         = { "aws:PrincipalArn" = sort(tolist(var.publisher_role_arns)) }
            "ForAnyValue:StringEqualsIgnoreCase" = { "aws:TagKeys" = [local.approval_tag] }
          }
        },
        {
          Sid       = "DenyUnattestedRelease"
          Effect    = "Deny"
          Principal = "*"
          Action    = "kms:Decrypt"
          Resource  = "*"
          Condition = { Null = { "kms:RecipientAttestation:ImageSha384" = "true" } }
        },
        {
          Sid       = "DenyDebugEnclaves"
          Effect    = "Deny"
          Principal = "*"
          Action    = "kms:Decrypt"
          Resource  = "*"
          Condition = { StringEqualsIgnoreCase = { "kms:RecipientAttestation:ImageSha384" = local.zero_measurement } }
        },
        {
          # Deliberate HSE policy seal. A different principal set or policy requires a NEW
          # release key and offline resealing, not a maintenance exception for an operator.
          Sid       = "SealHSEKeyPolicy"
          Effect    = "Deny"
          Principal = "*"
          Action    = "kms:PutKeyPolicy"
          Resource  = "*"
        }
    ] : statement if var.mode == "nitro"])
  }
  runtime_policy = {
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid      = "ApprovedRuntimeRelease"
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = aws_kms_key.this.arn
        Condition = var.mode == "nitro" ? {
          StringEqualsIgnoreCase = { "kms:RecipientAttestation:ImageSha384" = "$${aws:ResourceTag/ApprovedImageSha384}" }
          Null                   = { "aws:ResourceTag/ApprovedImageSha384" = "false", "kms:RecipientAttestation:ImageSha384" = "false" }
        } : {}
      }
      ], [for statement in [
        {
          Sid       = "DenyMissingApproval"
          Effect    = "Deny"
          Action    = "kms:Decrypt"
          Resource  = aws_kms_key.this.arn
          Condition = { Null = { "aws:ResourceTag/ApprovedImageSha384" = "true" } }
        },
        {
          Sid       = "DenyOtherImage"
          Effect    = "Deny"
          Action    = "kms:Decrypt"
          Resource  = aws_kms_key.this.arn
          Condition = { StringNotEqualsIgnoreCase = { "kms:RecipientAttestation:ImageSha384" = "$${aws:ResourceTag/ApprovedImageSha384}" } }
        }
    ] : statement if var.mode == "nitro"])
  }
}

resource "aws_kms_key" "this" {
  description              = "Remote signer offline RSA bundle release (${var.mode})"
  key_usage                = "ENCRYPT_DECRYPT"
  customer_master_key_spec = "RSA_4096"
  enable_key_rotation      = false
  deletion_window_in_days  = 30
  # The Nitro key policy intentionally has no policy administrator after creation.
  bypass_policy_lockout_safety_check = var.mode == "nitro"
  policy                             = jsonencode(local.key_policy)
  tags                               = var.tags
  lifecycle {
    prevent_destroy = true
    # Approval starts absent (denies release). Only the publisher manages it after creation.
    ignore_changes = [tags["ApprovedImageSha384"]]
  }
}

resource "aws_kms_alias" "this" {
  name          = "alias/${var.name}"
  target_key_id = aws_kms_key.this.key_id
}
