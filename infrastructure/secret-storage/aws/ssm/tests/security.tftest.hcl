mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                = "/signer/secrets/tls"
  storage_kms_key_arn = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "ciphertext_container" {
  command = plan
  assert {
    condition     = aws_ssm_parameter.this.type == "SecureString" && aws_ssm_parameter.this.tier == "Advanced" && aws_ssm_parameter.this.key_id == var.storage_kms_key_arn && aws_ssm_parameter.this.value_wo_version == 1
    error_message = "Use explicit outer encryption and a one-time write-only bootstrap marker."
  }
}
