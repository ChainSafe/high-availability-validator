data "aws_subnet" "database" {
  count = length(var.subnet_ids)
  id    = var.subnet_ids[count.index]
}

data "aws_security_group" "client" {
  id = var.client_security_group_id
}

data "aws_rds_engine_version" "postgres" {
  engine                 = "postgres"
  parameter_group_family = "postgres17"
  latest                 = true
}

resource "aws_db_subnet_group" "database" {
  name       = var.name
  subnet_ids = var.subnet_ids

  lifecycle {
    precondition {
      condition     = length(toset(data.aws_subnet.database[*].availability_zone)) == 3
      error_message = "The database subnets must occupy three different Availability Zones."
    }
    precondition {
      condition     = alltrue([for subnet in data.aws_subnet.database : subnet.vpc_id == var.vpc_id]) && data.aws_security_group.client.vpc_id == var.vpc_id
      error_message = "All database subnets and the client security group must belong to vpc_id."
    }
  }
}

resource "aws_security_group" "database" {
  name_prefix = "${var.name}-postgres-"
  description = "PostgreSQL access from the deployment's client security group"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = var.client_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_rds_cluster_parameter_group" "database" {
  name   = var.name
  family = "postgres17"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }
  parameter {
    name  = "synchronous_commit"
    value = "on"
  }
  parameter {
    name  = "password_encryption"
    value = "scram-sha-256"
  }
}

# RDS creates one writer and two readers for a Multi-AZ DB cluster.
# Do not add aws_rds_cluster_instance resources: those are needed for Aurora instead.
resource "aws_rds_cluster" "database" {
  cluster_identifier              = var.name
  engine                          = "postgres"
  engine_version                  = data.aws_rds_engine_version.postgres.version_actual
  db_cluster_instance_class       = var.instance_class
  availability_zones              = data.aws_subnet.database[*].availability_zone
  db_subnet_group_name            = aws_db_subnet_group.database.name
  vpc_security_group_ids          = [aws_security_group.database.id]
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.database.name
  publicly_accessible             = false
  port                            = 5432
  database_name                   = "signer"
  master_username                 = "signer_admin"
  manage_master_user_password     = true
  storage_encrypted               = true
  storage_type                    = "io2"
  allocated_storage               = var.allocated_storage
  iops                            = 3000
  backup_retention_period         = 7
  copy_tags_to_snapshot           = true
  deletion_protection             = true
  skip_final_snapshot             = false
  final_snapshot_identifier       = "${var.name}-final"
  apply_immediately               = false
  allow_major_version_upgrade     = false
  auto_minor_version_upgrade      = true
  engine_lifecycle_support        = "open-source-rds-extended-support-disabled"
}
