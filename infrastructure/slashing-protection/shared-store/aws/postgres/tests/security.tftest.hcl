mock_provider "aws" {
  source          = "../../../../tests"
  override_during = plan
}
variables {
  name           = "test-postgres"
  vpc_id         = "vpc-0123456789abcdef0"
  subnet_ids     = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"]
  client_cidrs   = ["10.20.0.0/16"]
  engine_version = "17.6"
  kms_key_arn    = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "private_managed_database" {
  command = plan
  assert {
    condition     = aws_db_instance.this.manage_master_user_password && aws_db_instance.this.password == null && aws_db_instance.this.multi_az && !aws_db_instance.this.publicly_accessible && aws_db_instance.this.storage_encrypted && aws_db_instance.this.deletion_protection
    error_message = "Database must be private, encrypted, protected and use an RDS-managed admin password."
  }
  assert {
    condition     = aws_db_parameter_group.this.parameter == toset([{ name = "rds.force_ssl", value = "1", apply_method = "pending-reboot" }])
    error_message = "Database must require TLS."
  }
}
run "reject_world_ingress" {
  command = plan
  variables { client_cidrs = ["0.0.0.0/0"] }
  expect_failures = [var.client_cidrs]
}
