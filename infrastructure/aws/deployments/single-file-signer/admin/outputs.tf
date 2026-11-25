output "instance_ids" { value = { for az, host in module.host : az => host.instance_id } }
output "endpoint" { value = "https://${aws_eip.host["us-east-2a"].public_ip}:9000" }
output "image_repository_url" { value = aws_ecr_repository.signer.repository_url }
output "application_config" {
  description = "Non-secret handoff to the separate application branch; never contains key material."
  value = {
    schema_version       = 1
    deployment_kind      = local.deployment_kind
    region               = "us-east-2"
    tee                  = "none"
    api_port             = 9000
    tls_required         = true
    bearer_auth_required = true
    store                = { type = "file", dir = "/data" }
  }
}
output "ansible_inventory" {
  value = {
    all = {
      vars = {
        deployment_kind                 = local.deployment_kind
        deployment_name                 = var.name
        bootstrap_admin_role_arn        = var.bootstrap_admin_role_arn
        ansible_aws_ssm_bucket_name     = module.network.transfer_bucket
        ansible_aws_ssm_bucket_sse_mode = "AES256"
        runtime_directory               = abspath("${path.module}/runtime")
        signer_image_repository         = aws_ecr_repository.signer.repository_url
      }
      children = {
        managed_hosts = {
          children = {
            signers = { hosts = {
              for az, host in module.host : "signer-${substr(az, -1, 1)}" => merge(host.ansible_host, {
                availability_zone = az
                data_volume_id    = aws_ebs_volume.data.id
              })
            } }
          }
        }
      }
    }
  }
  depends_on = [aws_eip.host, aws_volume_attachment.data, aws_vpc_security_group_ingress_rule.api]
}
