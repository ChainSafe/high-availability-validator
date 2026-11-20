output "connection" {
  description = "Non-secret connection metadata for both stores. Use the primary endpoint and verify-full TLS."
  value = {
    host           = aws_db_instance.this.address
    port           = aws_db_instance.this.port
    database       = aws_db_instance.this.db_name
    slashing_table = "slashing_records"
    history_table  = "signing_history"
    sslmode        = "verify-full"
  }
}
output "admin_secret_arn" {
  description = "Admin-only recovery/bootstrap credential reference; never grant to the host or application."
  value       = aws_db_instance.this.master_user_secret[0].secret_arn
}
output "resource_id" {
  description = "RDS resource ID for a future rds-db:connect policy, not a database credential."
  value       = aws_db_instance.this.resource_id
}

output "instance_arn" { value = aws_db_instance.this.arn }
