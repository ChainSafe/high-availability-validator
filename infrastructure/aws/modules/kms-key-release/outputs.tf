output "key_arn" {
  description = "Export its public half with aws kms get-public-key for offline bundle creation."
  value       = aws_kms_key.bundle.arn
}
output "key_id" { value = aws_kms_key.bundle.key_id }
