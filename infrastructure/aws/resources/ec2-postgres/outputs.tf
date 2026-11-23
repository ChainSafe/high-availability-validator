output "cloud_init" {
  description = "Cloud-init objects keyed by node name. Merge with caller bootstrap before YAML encoding."
  value       = local.cloud_init
  depends_on  = [aws_security_group.database]
}

output "security_group_id" {
  description = "Attach to all three hosts in addition to any deployment bootstrap access group."
  value       = aws_security_group.database.id
}

output "data_mount" {
  description = "Caller-owned encrypted persistent volume must be mounted here before startup."
  value       = local.data_dir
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
