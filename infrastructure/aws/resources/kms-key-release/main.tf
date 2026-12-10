# Terraform has no SHA-384 function. Hash public role ARNs locally using Python's standard library.
# PCR3 = SHA-384(48 zero bytes || UTF-8 parent role ARN), as specified by Nitro.
data "external" "pcr3" {
  program = ["python3", "-c", "import hashlib,json,sys; print(json.dumps({k:hashlib.sha384(bytes(48)+v.encode('utf-8')).hexdigest() for k,v in json.load(sys.stdin).items()}))"]
  query   = var.parent_role_arns
}

resource "aws_kms_key" "bundle" {
  description              = "${var.name}: offline signer bundles released to the approved Nitro image"
  customer_master_key_spec = "RSA_4096"
  key_usage                = "ENCRYPT_DECRYPT"
  multi_region             = false
  enable_key_rotation      = false
  deletion_window_in_days  = 7
  tags                     = { Name = "${var.name}-bundle", ManagedBy = "terraform" }

  # No account-root delegation and no unconditional Decrypt grant.
  # A separate statement binds each caller role to the PCR3 of that same parent role.
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([
      for host, arn in var.parent_role_arns : {
        Effect    = "Allow"
        Principal = { AWS = arn }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = {
          StringEqualsIgnoreCase = {
            "kms:RecipientAttestation:ImageSha384" = lower(var.measurements.PCR0)
            "kms:RecipientAttestation:PCR1"        = lower(var.measurements.PCR1)
            "kms:RecipientAttestation:PCR2"        = lower(var.measurements.PCR2)
            "kms:RecipientAttestation:PCR3"        = data.external.pcr3.result[host]
          }
        }
      }
      ], [{
        Sid       = "AdministerTheKey"
        Effect    = "Allow"
        Principal = { AWS = var.admin_arn }
        Action = [
          "kms:DescribeKey", "kms:GetPublicKey", "kms:GetKeyPolicy", "kms:PutKeyPolicy",
          "kms:GetKeyRotationStatus", "kms:ListResourceTags", "kms:TagResource", "kms:UntagResource",
          "kms:UpdateKeyDescription", "kms:ScheduleKeyDeletion", "kms:CancelKeyDeletion"
        ]
        Resource = "*"
    }])
  })

  lifecycle {
    precondition {
      condition     = !contains(values(var.parent_role_arns), var.admin_arn)
      error_message = "The untrusted parent must not administer the KMS key or change its attestation policy."
    }
    precondition {
      condition     = alltrue([for arn in values(var.parent_role_arns) : split(":", arn)[4] == split(":", var.admin_arn)[4]])
      error_message = "The deployment administrator and parent roles must be in the same AWS account."
    }
  }
}
