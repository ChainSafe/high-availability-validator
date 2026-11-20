provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.bootstrap_role_arn
    session_name = "remote-signer-bootstrap"
  }
}
module "operators" {
  source                             = "../../../iam/aws/operators"
  name                               = var.name
  publisher_federation_role_arns     = var.publisher_federation_role_arns
  devops_federation_role_arns        = var.devops_federation_role_arns
  publisher_permissions_boundary_arn = var.publisher_permissions_boundary_arn
}
output "operator_roles" {
  value = {
    publisher_role_name = module.operators.publisher_role_name
    publisher_role_arn  = module.operators.publisher_role_arn
    devops_role_arn     = module.operators.devops_role_arn
    devops_role_name    = module.operators.devops_role_name
  }
}
