resource "aws_iam_role" "publisher" {
  name                 = "${var.name}-publisher"
  max_session_duration = 3600
  permissions_boundary = var.publisher_permissions_boundary_arn
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = sort(tolist(var.publisher_federation_role_arns)) }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

resource "aws_iam_role" "devops" {
  name                 = "${var.name}-devops"
  max_session_duration = 3600
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = sort(tolist(var.devops_federation_role_arns)) }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}
# DevOps starts without deployment permissions. The protected provisioner attaches resource-scoped access after provisioning.
