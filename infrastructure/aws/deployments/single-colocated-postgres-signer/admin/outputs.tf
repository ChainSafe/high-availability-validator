output "instance_id" { value = module.host.instance_id }
output "admin_secret_arn" { value = aws_secretsmanager_secret.admin.arn }

output "ansible_inventory" {
  description = "Non-secret handoff to the separately invoked test bootstrap."
  value = {
    all = {
      vars = {
        deployment_kind                 = "single-colocated-postgres-signer"
        deployment_name                 = var.name
        postgres_cluster_name           = var.name
        bootstrap_admin_role_arn        = var.bootstrap_admin_role_arn
        admin_secret_arn                = aws_secretsmanager_secret.admin.arn
        ansible_aws_ssm_bucket_name     = aws_s3_bucket.transfer.id
        ansible_aws_ssm_bucket_sse_mode = "AES256"
        runtime_directory               = abspath("${path.module}/runtime")
      }
      children = {
        managed_hosts = {
          children = {
            postgres = { hosts = { (local.node_name) = merge(module.host.ansible_host, { data_volume_id = aws_ebs_volume.test.id }) } }
            signers  = { hosts = { (local.node_name) = {} } }
          }
        }
      }
    }
  }
  depends_on = [aws_volume_attachment.test, aws_eip.test, aws_route.internet, aws_route_table_association.test,
    aws_s3_bucket_policy.transfer, aws_s3_bucket_server_side_encryption_configuration.transfer,
    aws_s3_bucket_versioning.transfer, aws_s3_bucket_lifecycle_configuration.transfer,
  aws_secretsmanager_secret_policy.admin]
}
