output "deployment_tfvars" {
  description = "Non-secret handoff to the hosts root. Export this output, not the foundation state."
  value = {
    deployment = {
      name                  = var.name
      account_id            = var.account_id
      region                = var.region
      devops_role_arn       = var.devops_role_arn
      mode                  = var.mode
      ami_id                = sort(tolist(var.approved_ami_ids))[0]
      subnet_ids            = module.network.private_subnet_ids
      security_group_ids    = [module.network.host_security_group_id]
      instance_profile_name = module.host_identity.instance_profile_name
      ebs_kms_key_arn       = module.storage_keys["host-disk"].key_arn
    }
  }
}
output "secrets" {
  description = "Public wrapping-key identifiers and independently addressable ciphertext sources. No secret values."
  value = { for name, location in var.secret_locations : name => {
    key_arn      = module.bundle_keys[name].key_arn
    approval_tag = module.bundle_keys[name].approval_tag
    uri          = location == "ssm" ? "ssm://${var.region}${module.ssm[name].parameter_name}" : "awssm://${var.region}/${module.secrets_manager[name].secret_arn}"
  } }
}
output "stores" {
  description = "Application integration metadata, not a currently accepted CLI bundle payload."
  value = {
    slashing = {
      type   = var.slashing_backend
      table  = try(module.slashing_dynamodb[0].table_name, null)
      bucket = try(module.slashing_s3[0].bucket_name, null)
    }
    history = {
      type   = var.history_backend
      table  = try(module.history_dynamodb[0].table_name, null)
      bucket = try(module.history_s3[0].bucket_name, null)
    }
    postgres               = try(module.postgres[0].connection, null)
    enclave_store_role_arn = try(module.store_identity[0].role_arn, null)
  }
}
output "postgres_admin_secret_arn" {
  value = try(module.postgres[0].admin_secret_arn, null)
}
