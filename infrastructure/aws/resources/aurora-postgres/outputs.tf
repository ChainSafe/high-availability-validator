output "writer_endpoint" {
  description = "Current writer hostname. Use this endpoint for all slashing-store operations."
  value       = aws_rds_cluster.database.endpoint
  depends_on  = [aws_rds_cluster_instance.database]
}

output "port" {
  value = aws_rds_cluster.database.port
}

output "database_name" {
  value = aws_rds_cluster.database.database_name
}

output "admin_secret_arn" {
  description = "Root-managed administrator secret; AWS retains only its managed rotation operations."
  value       = aws_rds_cluster.database.master_user_secret[0].secret_arn
  depends_on  = [aws_secretsmanager_secret_policy.admin]
}

output "security_group_id" {
  value = aws_security_group.database.id
}

output "cluster_arn" {
  value = aws_rds_cluster.database.arn
}
