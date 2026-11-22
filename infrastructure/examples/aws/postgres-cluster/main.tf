provider "aws" {
  region              = var.deployment.region
  allowed_account_ids = [var.deployment.account_id]
  assume_role {
    role_arn     = var.deployment.provisioner_role_arn
    session_name = "remote-signer-postgres"
  }
}
module "cluster" {
  source                              = "../../../host/aws/postgres-cluster"
  name                                = var.deployment.name
  vpc_id                              = var.deployment.vpc_id
  nodes                               = var.deployment.nodes
  layout                              = var.layout
  trust_shared_host_administrators    = var.trust_shared_host_administrators
  signer_ami_id                       = var.deployment.signer_ami_id
  postgres_engine_version             = var.deployment.postgres_engine_version
  database_ami_id                     = var.deployment.database_ami_id
  signer_instance_type                = var.signer_instance_type
  database_instance_type              = var.database_instance_type
  signer_security_group_ids           = var.deployment.signer_security_group_ids
  database_service_security_group_ids = var.database_service_security_group_ids
  signer_instance_profile_name        = var.deployment.signer_instance_profile_name
  database_instance_profile_name      = var.deployment.database_instance_profile_name
  host_disk_kms_key_arn               = var.deployment.host_disk_kms_key_arn
  database_kms_key_arn                = var.deployment.database_kms_key_arn
  database_volume_gib                 = var.database_volume_gib
  termination_protection              = var.termination_protection
}
output "signers" { value = module.cluster.signers }
output "database_members" { value = module.cluster.database_members }
output "runtime_contract" { value = module.cluster.runtime_contract }
