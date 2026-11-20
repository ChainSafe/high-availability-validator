mock_provider "aws" {
  source          = "../../../tests"
  override_during = plan
}
variables {
  name                  = "test-signer"
  region                = "us-east-1"
  account_id            = "123456789012"
  devops_role_name      = "devops"
  approved_ami_ids      = ["ami-0123456789abcdef0"]
  approved_snapshot_ids = ["snap-0123456789abcdef0"]
  subnet_ids            = ["subnet-0123456789abcdef0"]
  security_group_ids    = ["sg-0123456789abcdef0"]
  host_role_arn         = "arn:aws:iam::123456789012:role/host"
  instance_profile_arn  = "arn:aws:iam::123456789012:instance-profile/host"
  ebs_kms_key_arn       = "arn:aws:kms:us-east-1:123456789012:key/11111111-1111-1111-1111-111111111111"
}
run "devops_cannot_author_secrets_or_change_identities" {
  command = plan
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Effect == "Deny" && try(contains(s.Action, "secretsmanager:*"), false) && try(contains(s.Action, "ssm:*"), false) && try(contains(s.Action, "iam:Put*"), false) && try(contains(s.Action, "sts:AssumeRole"), false)]) == 1
    error_message = "DevOps must be denied secret operations, identity policy changes and role chaining."
  }
  assert {
    condition     = length([for s in local.policy.Statement : s if try(s.Effect == "Allow" && s.Action == "iam:PassRole" && s.Resource == var.host_role_arn && s.Condition.StringEquals["iam:PassedToService"] == "ec2.amazonaws.com", false)]) == 1
    error_message = "DevOps may pass only the approved runtime role to EC2."
  }
  assert {
    condition     = !strcontains(output.policy_json, "snapshot/*") && !strcontains(output.policy_json, "image/*")
    error_message = "Launch must be scoped to approved AMIs and snapshots."
  }
}

run "maintenance_without_data_or_password_authority" {
  command = plan
  variables {
    dynamodb_table_arns    = ["arn:aws:dynamodb:us-east-1:123456789012:table/slashing"]
    postgres_instance_arns = ["arn:aws:rds:us-east-1:123456789012:db:stores"]
  }
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "NoDynamoDBDataOrRestoreAuthority" && !contains(s.NotAction, "dynamodb:PutItem") && !contains(s.NotAction, "dynamodb:DeleteItem") && !contains(s.NotAction, "dynamodb:RestoreTableToPointInTime")]) == 1
    error_message = "Backup maintenance must not permit data changes or restoration."
  }
  assert {
    condition     = length([for s in local.policy.Statement : s if s.Sid == "NoPostgresPasswordResetOrRestore" && !contains(s.NotAction, "rds:ModifyDBInstance") && contains(s.NotAction, "rds:RebootDBInstance")]) == 1
    error_message = "DevOps may maintain availability but never reset the master password."
  }
}
