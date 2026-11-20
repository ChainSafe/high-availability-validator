resource "aws_secretsmanager_secret" "this" {
  name                    = var.name
  description             = "Encrypted remote-signer bundle; versions published outside Terraform"
  kms_key_id              = var.storage_kms_key_arn
  recovery_window_in_days = 30
  tags                    = var.tags
  lifecycle {
    prevent_destroy = true
  }
}

# Deliberately no secret version or secret-value data source. Even ciphertext belongs outside state.
