output "role_arn" {
  description = "Identity for bundle-provisioned store sessions; no credentials are created by Terraform."
  value       = aws_iam_role.this.arn
}
