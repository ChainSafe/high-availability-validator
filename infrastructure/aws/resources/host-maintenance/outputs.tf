output "role_arn" { value = aws_iam_role.maintenance.arn }
output "status_document_name" { value = aws_ssm_document.status.name }
output "status_document_sha256" { value = aws_ssm_document.status.hash }
