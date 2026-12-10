locals {
  status_document = jsonencode({
    schemaVersion = "2.2"
    description   = "Read service state without reading database rows, configuration, credentials, or logs."
    mainSteps = [{
      action = "aws:runShellScript"
      name   = "status"
      inputs = {
        timeoutSeconds = "30"
        runCommand = [
          "set -eu",
          "/usr/bin/systemctl show --property=Id,LoadState,ActiveState,SubState signer-postgres.service signer-etcd.service nitro-enclaves-allocator.service"
        ]
      }
    }]
  })
}
resource "aws_ssm_document" "status" {
  name            = "${var.name}-host-status-${substr(sha256(local.status_document), 0, 12)}"
  document_type   = "Command"
  document_format = "JSON"
  content         = local.status_document
  lifecycle { create_before_destroy = true }
}
locals {
  # The same policy grants permissions and caps the role. Explicit denies also protect
  # against resource-policy grants directly to an assumed-role session.
  maintenance_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "RunOnlyReviewedStatus"
        Effect   = "Allow"
        Action   = "ssm:SendCommand"
        Resource = concat([aws_ssm_document.status.arn], sort(tolist(var.instance_arns)))
      },
      {
        Sid      = "ReadCommandResult"
        Effect   = "Allow"
        Action   = "ssm:GetCommandInvocation"
        Resource = "*"
      },
      {
        Sid       = "DenyOtherOperations"
        Effect    = "Deny"
        NotAction = ["ssm:SendCommand", "ssm:GetCommandInvocation"]
        Resource  = "*"
      },
      {
        Sid         = "DenyOtherDocumentsAndHosts"
        Effect      = "Deny"
        Action      = "ssm:SendCommand"
        NotResource = concat([aws_ssm_document.status.arn], sort(tolist(var.instance_arns)))
      }
    ]
  })
}
resource "aws_iam_policy" "maintenance" {
  name   = "${var.name}-host-maintenance"
  policy = local.maintenance_policy
}
resource "aws_iam_role" "maintenance" {
  name                 = "${var.name}-host-maintenance"
  max_session_duration = 3600
  permissions_boundary = aws_iam_policy.maintenance.arn
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { AWS = var.operator_role_arn }
      Action    = "sts:AssumeRole"
    }]
  })
}
resource "aws_iam_role_policy_attachment" "maintenance" {
  role       = aws_iam_role.maintenance.name
  policy_arn = aws_iam_policy.maintenance.arn
}
