provider "aws" {
  region              = var.deployment.region
  allowed_account_ids = [var.deployment.account_id]
  assume_role {
    role_arn     = var.deployment.devops_role_arn
    session_name = "remote-signer-deploy"
  }
}
module "host" {
  for_each               = var.deployment.subnet_ids
  source                 = "../../../host/aws/ec2"
  name                   = "${var.deployment.name}-${each.key}"
  ami_id                 = var.deployment.ami_id
  instance_type          = var.instance_type
  termination_protection = var.termination_protection
  mode                   = var.deployment.mode
  subnet_id              = each.value
  security_group_ids     = var.deployment.security_group_ids
  instance_profile_name  = var.deployment.instance_profile_name
  ebs_kms_key_arn        = var.deployment.ebs_kms_key_arn
  tags                   = { Application = "remote-signer", Deployment = var.deployment.name }
}
output "hosts" {
  value = { for key, host in module.host : key => { instance_id = host.instance_id, private_ip = host.private_ip } }
}
