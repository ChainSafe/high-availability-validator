# SSM has no empty container API. Bootstrap a non-secret invalid envelope, which the
# application refuses to load. The publisher owns all subsequent values.
resource "aws_ssm_parameter" "this" {
  name             = var.name
  description      = "Inner-encrypted signer secret; publisher owns the value"
  type             = "SecureString"
  tier             = "Advanced"
  key_id           = var.storage_kms_key_arn
  value_wo         = "UNPUBLISHED"
  value_wo_version = 1
  tags             = var.tags
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [value_wo_version]
  }
}
