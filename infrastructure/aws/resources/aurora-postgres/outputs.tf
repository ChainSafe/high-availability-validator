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
  description = "AWS-managed administrator secret; not an application credential."
  value       = aws_rds_cluster.database.master_user_secret[0].secret_arn
}

output "security_group_id" {
  value = aws_security_group.database.id
}

output "cluster_arn" {
  value = aws_rds_cluster.database.arn
}
