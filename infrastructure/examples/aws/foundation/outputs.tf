output "deployment_tfvars" {
  description = "Non-secret handoff to the hosts root. Export this output, not the foundation state."
  value = var.postgres_hosting == "ec2" ? null : {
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
output "postgres_cluster_tfvars" {
  description = "Protected handoff to postgres-cluster, used instead of hosts for EC2 PostgreSQL. Contains no secret values."
  value = var.postgres_hosting != "ec2" ? null : {
    deployment = {
      name                 = var.name
      region               = var.region
      account_id           = var.account_id
      provisioner_role_arn = var.provisioner_role_arn
      vpc_id               = module.network.vpc_id
      nodes = { for name, subnet in var.subnets : name => {
        subnet_id         = module.network.private_subnet_ids[name]
        availability_zone = subnet.availability_zone
      } }
      signer_ami_id                  = sort(tolist(var.approved_ami_ids))[0]
      postgres_engine_version        = var.postgres_engine_version
      database_ami_id                = var.database_ami_id
      signer_security_group_ids      = [module.network.host_security_group_id]
      signer_instance_profile_name   = module.host_identity.instance_profile_name
      database_instance_profile_name = module.database_identity[0].instance_profile_name
      host_disk_kms_key_arn          = module.storage_keys["host-disk"].key_arn
      database_kms_key_arn           = module.storage_keys["postgres"].key_arn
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
    postgres_hosting       = local.uses_postgres ? var.postgres_hosting : null
    enclave_store_role_arn = try(module.store_identity[0].role_arn, null)
  }
}
output "postgres_admin_secret_arn" {
  value = try(module.postgres[0].admin_secret_arn, null)
}
