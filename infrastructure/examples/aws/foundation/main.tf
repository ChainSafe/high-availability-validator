provider "aws" {
  region              = var.region
  allowed_account_ids = [var.account_id]
  assume_role {
    role_arn     = var.provisioner_role_arn
    session_name = "remote-signer-foundation"
  }
}
locals {
  tags          = { Application = "remote-signer", Deployment = var.name }
  uses_postgres = var.slashing_backend == "postgres" || var.history_backend == "postgres"
  store_policies = merge(
    var.slashing_backend == "dynamodb" ? { slashing = module.slashing_dynamodb[0].access_policy_json } : {},
    var.slashing_backend == "s3" ? { slashing = module.slashing_s3[0].access_policy_json } : {},
    var.history_backend == "dynamodb" ? { history = module.history_dynamodb[0].access_policy_json } : {},
    var.history_backend == "s3" ? { history = module.history_s3[0].access_policy_json } : {}
  )
  store_key_statements = concat(
    [for purpose in ["slashing", "history"] : {
      Effect   = "Allow"
      Action   = ["kms:Decrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
      Resource = module.storage_keys[purpose].key_arn
      Condition = { StringEquals = {
        "kms:ViaService"    = "${(purpose == "slashing" ? var.slashing_backend : var.history_backend) == "s3" ? "s3" : "dynamodb"}.${var.region}.amazonaws.com"
        "kms:CallerAccount" = var.account_id
      } }
    } if(purpose == "slashing" ? var.slashing_backend : var.history_backend) != "postgres"]
  )
  secret_arns    = [for secret in module.secrets_manager : secret.secret_arn]
  parameter_arns = [for parameter in module.ssm : parameter.parameter_arn]
  host_policy = {
    Version = "2012-10-17"
    Statement = concat(
      flatten([for key in module.bundle_keys : jsondecode(key.runtime_policy_json).Statement]),
      flatten([for secret in module.secrets_manager : jsondecode(secret.read_policy_json).Statement]),
      flatten([for parameter in module.ssm : jsondecode(parameter.read_policy_json).Statement]),
      [for service, config in {
        secretsmanager = { resources = local.secret_arns, context = "SecretARN" }
        ssm            = { resources = local.parameter_arns, context = "PARAMETER_ARN" }
        } : {
        Effect   = "Allow"
        Action   = "kms:Decrypt"
        Resource = module.storage_keys["bundle-source"].key_arn
        Condition = { StringEquals = {
          "kms:ViaService"                          = "${service}.${var.region}.amazonaws.com"
          "kms:EncryptionContext:${config.context}" = config.resources
        } }
      } if length(config.resources) > 0],
      [for statement in flatten([for policy in values(local.store_policies) : jsondecode(policy).Statement]) : statement if var.mode == "trusted-host"],
      [for statement in local.store_key_statements : statement if var.mode == "trusted-host"]
    )
  }
}

module "network" {
  source       = "../../../network/aws/vpc"
  name         = var.name
  region       = var.region
  cidr         = var.vpc_cidr
  subnets      = var.subnets
  client_cidrs = var.client_cidrs
  enable_nat   = var.enable_nat
  extra_egress = var.extra_egress
  tags         = local.tags
}
module "storage_keys" {
  for_each = toset(concat(["bundle-source", "host-disk"],
    var.slashing_backend != "postgres" ? ["slashing"] : [],
    var.history_backend != "postgres" ? ["history"] : [],
  local.uses_postgres ? ["postgres"] : []))
  source      = "../../../kms/aws/storage"
  name        = "${var.name}-${each.key}"
  account_id  = var.account_id
  description = "${var.name} ${each.key} encryption at rest"
  tags        = local.tags
}
module "host_identity" {
  source = "../../../iam/aws/host"
  name   = "${var.name}-host"
  tags   = local.tags
}
module "bundle_keys" {
  for_each              = var.secret_locations
  source                = "../../../kms/aws/bundle"
  name                  = "${var.name}-${each.key}"
  mode                  = var.mode
  provisioner_role_arns = [var.provisioner_role_arn]
  publisher_role_arns   = [var.publisher_role_arn]
  parent_role_arns      = [module.host_identity.role_arn]
  tags                  = local.tags
}
module "secrets_manager" {
  for_each            = { for name, location in var.secret_locations : name => location if location == "secrets-manager" }
  source              = "../../../secret-storage/aws/secrets-manager"
  name                = "${var.name}/${each.key}"
  storage_kms_key_arn = module.storage_keys["bundle-source"].key_arn
  tags                = local.tags
}
module "ssm" {
  for_each            = { for name, location in var.secret_locations : name => location if location == "ssm" }
  source              = "../../../secret-storage/aws/ssm"
  name                = "/${var.name}/secrets/${each.key}"
  storage_kms_key_arn = module.storage_keys["bundle-source"].key_arn
  tags                = local.tags
}
module "publisher_permissions" {
  source                     = "../../../iam/aws/publisher"
  name                       = var.name
  role_name                  = var.publisher_role_name
  region                     = var.region
  release_key_arns           = toset([for key in module.bundle_keys : key.key_arn])
  secretsmanager_secret_arns = toset(local.secret_arns)
  ssm_parameter_arns         = toset(local.parameter_arns)
  storage_kms_key_arn        = module.storage_keys["bundle-source"].key_arn
}
module "slashing_dynamodb" {
  count       = var.slashing_backend == "dynamodb" ? 1 : 0
  source      = "../../../slashing-protection/slashing-store/aws/dynamodb"
  name        = "${var.name}-slashing"
  kms_key_arn = module.storage_keys["slashing"].key_arn
  tags        = local.tags
}
module "slashing_s3" {
  count       = var.slashing_backend == "s3" ? 1 : 0
  source      = "../../../slashing-protection/slashing-store/aws/s3"
  bucket_name = "${var.name}-${var.account_id}-${var.region}-slashing"
  kms_key_arn = module.storage_keys["slashing"].key_arn
  tags        = local.tags
}
module "history_dynamodb" {
  count       = var.history_backend == "dynamodb" ? 1 : 0
  source      = "../../../slashing-protection/history-store/aws/dynamodb"
  name        = "${var.name}-history"
  kms_key_arn = module.storage_keys["history"].key_arn
  tags        = local.tags
}
module "history_s3" {
  count       = var.history_backend == "s3" ? 1 : 0
  source      = "../../../slashing-protection/history-store/aws/s3"
  bucket_name = "${var.name}-${var.account_id}-${var.region}-history"
  kms_key_arn = module.storage_keys["history"].key_arn
  tags        = local.tags
}
module "postgres" {
  count          = local.uses_postgres && var.postgres_hosting == "rds" ? 1 : 0
  source         = "../../../slashing-protection/shared-store/aws/postgres"
  name           = "${var.name}-stores"
  vpc_id         = module.network.vpc_id
  subnet_ids     = toset(values(module.network.private_subnet_ids))
  client_cidrs   = toset([for subnet in var.subnets : subnet.private_cidr])
  engine_version = var.postgres_engine_version
  kms_key_arn    = module.storage_keys["postgres"].key_arn
  tags           = local.tags
}
module "database_identity" {
  count  = var.postgres_hosting == "ec2" ? 1 : 0
  source = "../../../iam/aws/host"
  name   = "${var.name}-database"
  tags   = local.tags
}
module "store_identity" {
  count                       = var.mode == "nitro" && length(local.store_policies) > 0 ? 1 : 0
  source                      = "../../../iam/aws/store"
  name                        = "${var.name}-enclave-store"
  credential_issuer_role_arns = var.credential_issuer_role_arns
  access_policies = merge(local.store_policies, {
    encryption = jsonencode({ Version = "2012-10-17", Statement = local.store_key_statements })
  })
  tags = local.tags
}
resource "aws_iam_role_policy" "host" {
  name   = "${var.name}-runtime"
  role   = module.host_identity.role_name
  policy = jsonencode(local.host_policy)
}
module "devops_permissions" {
  dynamodb_table_arns    = toset(concat([for m in module.slashing_dynamodb : m.table_arn], [for m in module.history_dynamodb : m.table_arn]))
  postgres_instance_arns = toset([for m in module.postgres : m.instance_arn])

  source                = "../../../iam/aws/deployment"
  name                  = var.name
  region                = var.region
  account_id            = var.account_id
  devops_role_name      = var.devops_role_name
  approved_ami_ids      = var.approved_ami_ids
  approved_snapshot_ids = var.approved_snapshot_ids
  subnet_ids            = toset(values(module.network.private_subnet_ids))
  security_group_ids    = [module.network.host_security_group_id]
  host_role_arn         = module.host_identity.role_arn
  instance_profile_arn  = module.host_identity.instance_profile_arn
  ebs_kms_key_arn       = module.storage_keys["host-disk"].key_arn
}
