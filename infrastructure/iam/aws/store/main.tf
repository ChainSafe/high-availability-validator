resource "aws_iam_role" "this" {
  name                 = var.name
  permissions_boundary = var.permissions_boundary_arn
  max_session_duration = 3600
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = concat([for statement in [{
      Effect = "Deny", Principal = "*", Action = "sts:AssumeRole"
      }] : statement if length(var.credential_issuer_role_arns) == 0], [for statement in [{
      Effect    = "Allow"
      Principal = { AWS = sort(tolist(var.credential_issuer_role_arns)) }
      Action    = "sts:AssumeRole"
      Condition = var.external_id == null ? {} : { StringEquals = { "sts:ExternalId" = var.external_id } }
    }] : statement if length(var.credential_issuer_role_arns) > 0])
  })
  tags = var.tags
}

resource "aws_iam_role_policy" "access" {
  for_each = var.access_policies
  name     = each.key
  role     = aws_iam_role.this.name
  policy   = each.value
}
