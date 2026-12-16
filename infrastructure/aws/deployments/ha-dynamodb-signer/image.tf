resource "aws_ecr_repository" "signer" {
  count                = var.tee == "none" ? 1 : 0
  name                 = "${var.name}-signer"
  image_tag_mutability = "IMMUTABLE"
  # This recipe owns disposable test artifacts, removed with the rest of the installation.
  force_delete = true
  encryption_configuration { encryption_type = "AES256" }
}

resource "aws_iam_role_policy" "image_pull" {
  for_each = var.tee == "none" ? module.host : {}
  name     = "pull-test-signer-image"
  role     = each.value.instance_role_name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["ecr:GetAuthorizationToken"], Resource = "*" },
      {
        Effect   = "Allow"
        Action   = ["ecr:BatchCheckLayerAvailability", "ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
        Resource = aws_ecr_repository.signer[0].arn
      }
    ]
  })
}
