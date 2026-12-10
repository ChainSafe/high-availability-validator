output "ansible_vars" {
  description = "Non-secret PostgreSQL group variables for the manual Ansible bootstrap."
  value       = { postgres_cluster_name = var.name }
}

output "security_group_id" {
  description = "Attach to all three hosts in addition to any deployment bootstrap access group."
  value       = aws_security_group.database.id
}

output "data_mount" {
  description = "Caller-owned encrypted persistent volume must be mounted here before startup."
  value       = "/var/lib/signer-postgres"
}

output "port" {
  value = 5432
}

output "database_name" {
  value = "signer"
}

output "admin_secret_arn" {
  description = "Only account root may publish, retrieve, or manage this emergency administrator secret."
  value       = aws_secretsmanager_secret.admin.arn
  depends_on  = [aws_secretsmanager_secret_policy.admin]
}
