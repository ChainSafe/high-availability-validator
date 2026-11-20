locals {
  ec2 = "arn:aws:ec2:${var.region}:${var.account_id}"
  policy = {
    Version = "2012-10-17"
    Statement = concat([
      {
        Sid      = "InspectHosts"
        Effect   = "Allow"
        Action   = ["ec2:Describe*"]
        Resource = "*"
      },
      {
        Sid    = "LaunchWithApprovedInputs"
        Effect = "Allow"
        Action = "ec2:RunInstances"
        Resource = concat(
          [for id in var.approved_ami_ids : "arn:aws:ec2:${var.region}::image/${id}"],
          [for id in var.subnet_ids : "${local.ec2}:subnet/${id}"],
          [for id in var.security_group_ids : "${local.ec2}:security-group/${id}"],
          [for id in var.approved_snapshot_ids : "arn:aws:ec2:${var.region}::snapshot/${id}"]
        )
      },
      {
        Sid      = "CreateTaggedHosts"
        Effect   = "Allow"
        Action   = "ec2:RunInstances"
        Resource = "${local.ec2}:instance/*"
        Condition = { StringEquals = {
          "ec2:InstanceProfile"        = var.instance_profile_arn
          "ec2:MetadataHttpTokens"     = "required"
          "aws:RequestTag/Deployment"  = var.name
          "aws:RequestTag/Application" = "remote-signer"
        } }
      },
      {
        Sid      = "CreatePrivateInterfacesInApprovedSubnets"
        Effect   = "Allow"
        Action   = "ec2:RunInstances"
        Resource = "${local.ec2}:network-interface/*"
        Condition = {
          ArnEquals = { "ec2:Subnet" = [for id in var.subnet_ids : "${local.ec2}:subnet/${id}"] }
          Bool      = { "ec2:AssociatePublicIpAddress" = "false" }
        }
      },
      {
        Sid      = "CreateEncryptedTaggedDisks"
        Effect   = "Allow"
        Action   = "ec2:RunInstances"
        Resource = "${local.ec2}:volume/*"
        Condition = {
          Bool         = { "ec2:Encrypted" = "true" }
          StringEquals = { "aws:RequestTag/Deployment" = var.name, "aws:RequestTag/Application" = "remote-signer" }
        }
      },
      {
        Sid      = "MaintainOnlyApprovedInstanceAttributes"
        Effect   = "Allow"
        Action   = "ec2:ModifyInstanceAttribute"
        Resource = "${local.ec2}:instance/*"
        Condition = { StringEquals = {
          "aws:ResourceTag/Deployment"  = var.name
          "aws:ResourceTag/Application" = "remote-signer"
          "ec2:Attribute"               = ["instanceType", "disableApiTermination", "ebsOptimized"]
        } }
      },
      {
        Sid      = "TagAtLaunch"
        Effect   = "Allow"
        Action   = "ec2:CreateTags"
        Resource = ["${local.ec2}:instance/*", "${local.ec2}:volume/*"]
        Condition = { StringEquals = {
          "ec2:CreateAction"          = "RunInstances"
          "aws:RequestTag/Deployment" = var.name
        } }
      },
      {
        Sid      = "MaintainDisplayNames"
        Effect   = "Allow"
        Action   = ["ec2:CreateTags", "ec2:DeleteTags"]
        Resource = ["${local.ec2}:instance/*", "${local.ec2}:volume/*"]
        Condition = {
          StringEquals                = { "aws:ResourceTag/Deployment" = var.name }
          "ForAllValues:StringEquals" = { "aws:TagKeys" = ["Name"] }
        }
      },
      {
        Sid    = "MaintainDeploymentHosts"
        Effect = "Allow"
        Action = [
          "ec2:StartInstances", "ec2:StopInstances", "ec2:RebootInstances", "ec2:TerminateInstances",
          "ec2:MonitorInstances", "ec2:UnmonitorInstances"
        ]
        Resource = "${local.ec2}:instance/*"
        Condition = { StringEquals = {
          "aws:ResourceTag/Deployment"  = var.name
          "aws:ResourceTag/Application" = "remote-signer"
        } }
      },
      {
        Sid      = "PassOnlyTheRuntimeRole"
        Effect   = "Allow"
        Action   = "iam:PassRole"
        Resource = var.host_role_arn
        Condition = { StringEquals = {
          "iam:PassedToService" = "ec2.amazonaws.com"
        } }
      },
      {
        Sid      = "InspectRuntimeProfile"
        Effect   = "Allow"
        Action   = "iam:GetInstanceProfile"
        Resource = var.instance_profile_arn
      },
      {
        Sid      = "UseHostDiskEncryptionViaEC2"
        Effect   = "Allow"
        Action   = ["kms:Decrypt", "kms:Encrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey"]
        Resource = var.ebs_kms_key_arn
        Condition = { StringEquals = {
          "kms:ViaService"    = "ec2.${var.region}.amazonaws.com"
          "kms:CallerAccount" = var.account_id
        } }
      },
      {
        Sid      = "EC2DiskGrants"
        Effect   = "Allow"
        Action   = "kms:CreateGrant"
        Resource = var.ebs_kms_key_arn
        Condition = {
          Bool         = { "kms:GrantIsForAWSResource" = "true" }
          StringEquals = { "kms:ViaService" = "ec2.${var.region}.amazonaws.com" }
        }
      },
      {
        Sid    = "NoSecretStoreOrIdentityAdministration"
        Effect = "Deny"
        Action = [
          "ssm:*", "secretsmanager:*", "rds-db:*", "s3:*", "sts:AssumeRole",
          "iam:Create*", "iam:Delete*", "iam:Update*", "iam:Put*", "iam:Attach*", "iam:Detach*",
          "iam:Set*", "iam:Add*", "iam:Remove*", "iam:Tag*", "iam:Untag*"
        ]
        Resource = "*"
      },
      {
        Sid         = "NoOtherKMSKeys"
        Effect      = "Deny"
        Action      = "kms:*"
        NotResource = var.ebs_kms_key_arn
      }
      ], [for statement in [{
        Sid      = "MaintainDynamoDBBackups"
        Effect   = "Allow"
        Action   = ["dynamodb:DescribeTable", "dynamodb:DescribeContinuousBackups", "dynamodb:UpdateContinuousBackups", "dynamodb:CreateBackup"]
        Resource = sort(tolist(var.dynamodb_table_arns))
        }, {
        Sid       = "NoDynamoDBDataOrRestoreAuthority"
        Effect    = "Deny"
        NotAction = ["dynamodb:DescribeTable", "dynamodb:DescribeContinuousBackups", "dynamodb:UpdateContinuousBackups", "dynamodb:CreateBackup"]
        Resource  = sort(tolist(var.dynamodb_table_arns))
        }] : statement if length(var.dynamodb_table_arns) > 0], [for statement in [{
        Sid      = "MaintainPostgresAvailability"
        Effect   = "Allow"
        Action   = ["rds:DescribeDBInstances", "rds:RebootDBInstance", "rds:StartDBInstance", "rds:StopDBInstance"]
        Resource = sort(tolist(var.postgres_instance_arns))
        }, {
        Sid       = "NoPostgresPasswordResetOrRestore"
        Effect    = "Deny"
        NotAction = ["rds:DescribeDBInstances", "rds:RebootDBInstance", "rds:StartDBInstance", "rds:StopDBInstance"]
        Resource  = sort(tolist(var.postgres_instance_arns))
    }] : statement if length(var.postgres_instance_arns) > 0])
  }
}

resource "aws_iam_role_policy" "devops" {
  name   = "${var.name}-deploy-hosts"
  role   = var.devops_role_name
  policy = jsonencode(local.policy)
}
