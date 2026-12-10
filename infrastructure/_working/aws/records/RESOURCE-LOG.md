# Cloud resource lifecycle log

Append entries; never delete creation entries when resources are removed. Record every live
creation, update and deletion, including partial Terraform runs and artifacts published outside
Terraform. Commit this log after each provisioning or cleanup operation, before continuing.
Terraform state is not a substitute for this log. Never include credentials, bundles or tokens.

Account/operator details in this public log are redacted. Resource identities and all lifecycle
entries are retained; full originals are kept privately outside Git. See [publication notes](./PUBLICATION.md).
The test region is `us-east-2`; the account and credential profile are configured locally.
No cloud resources had been created when this log was introduced. Local Docker fixtures and
read-only AWS queries are not cloud resource creation.

Use `log-terraform.py` with a saved apply or destroy plan. It appends Terraform completion events
as they arrive, including before a later failure, and records implicit EC2/VPC companion resources
from state. Record image publication and any manual AWS changes here as well. A failed operation
requires reconciling its partial state before cleanup. Keep this file after every resource is gone.

| UTC time | Deployment | Action | Resource | AWS ID / details |
| --- | --- | --- | --- | --- |
| 2026-11-24T05:55:42+00:00 | single-file-signer | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=test.tfplan |
| 2026-11-24T05:55:47+00:00 | single-file-signer | create | aws_ecr_repository.signer | test-file-20261124-signer |
| 2026-11-24T05:55:49+00:00 | single-file-signer | create | module.network.aws_vpc.test | vpc-014bf0a34244b6a2d |
| 2026-11-24T05:55:50+00:00 | single-file-signer | create | module.network.aws_s3_bucket.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:51+00:00 | single-file-signer | create | module.network.aws_internet_gateway.test | igw-0a386663889ab25b0 |
| 2026-11-24T05:55:51+00:00 | single-file-signer | create | module.network.aws_subnet.test["us-east-2a"] | subnet-0535b4fbbf1d9e9d5 |
| 2026-11-24T05:55:51+00:00 | single-file-signer | create | module.network.aws_route_table.test | rtb-00da81c95acc81927 |
| 2026-11-24T05:55:51+00:00 | single-file-signer | create | module.network.aws_s3_bucket_public_access_block.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:51+00:00 | single-file-signer | create | module.network.aws_s3_bucket_ownership_controls.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-05598753589a7281e |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | module.network.aws_s3_bucket_policy.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | aws_security_group.signer | sg-06f66bda931c00958 |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | aws_vpc_security_group_ingress_rule.api | sgr-04a4971a695fb935c |
| 2026-11-24T05:55:52+00:00 | single-file-signer | create | aws_vpc_security_group_egress_rule.https | sgr-08c42f2ca07c76f94 |
| 2026-11-24T05:55:53+00:00 | single-file-signer | create | module.network.aws_s3_bucket_versioning.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:55:53+00:00 | single-file-signer | create | module.network.aws_route.internet | r-rtb-00da81c95acc819271080289494 |
| 2026-11-24T05:55:53+00:00 | single-file-signer | read | module.host["us-east-2a"].data.aws_security_group.host["0"] | sg-06f66bda931c00958 |
| 2026-11-24T05:55:53+00:00 | single-file-signer | read | module.host["us-east-2a"].data.aws_subnet.host | subnet-0535b4fbbf1d9e9d5 |
| 2026-11-24T05:55:54+00:00 | single-file-signer | create | module.host["us-east-2a"].aws_iam_role.host | test-file-20261124-a-host |
| 2026-11-24T05:55:55+00:00 | single-file-signer | create | module.host["us-east-2a"].aws_iam_role_policy.ssm | test-file-20261124-a-host:ssm-transport |
| 2026-11-24T05:55:57+00:00 | single-file-signer | create | aws_ebs_volume.data | vol-0d9172713d21bde74 |
| 2026-11-24T05:56:02+00:00 | single-file-signer | create | module.host["us-east-2a"].aws_iam_instance_profile.host | test-file-20261124-a-host |
| 2026-11-24T05:56:21+00:00 | single-file-signer | create | module.host["us-east-2a"].aws_instance.host | i-03645c3ec57b38ae0 |
| 2026-11-24T05:56:22+00:00 | single-file-signer | create | aws_iam_role_policy.image_pull["us-east-2a"] | test-file-20261124-a-host:pull-test-signer-image |
| 2026-11-24T05:56:25+00:00 | single-file-signer | create | aws_eip.host["us-east-2a"] | eipalloc-0701c9329ed97c8c8 |
| 2026-11-24T05:56:43+00:00 | single-file-signer | create | aws_volume_attachment.data | vai-4166493524 |
| 2026-11-24T05:56:50+00:00 | single-file-signer | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T05:56:52+00:00 | single-file-signer | create with parent | module.host["us-east-2a"].aws_instance.host: root EBS volume | vol-030a72de13269829c |
| 2026-11-24T05:56:52+00:00 | single-file-signer | create with parent | module.host["us-east-2a"].aws_instance.host: primary network interface | eni-092e8eda6f5566fd3 |
| 2026-11-24T05:56:52+00:00 | single-file-signer | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-04fb7d86dfc58a366 |
| 2026-11-24T05:56:52+00:00 | single-file-signer | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-003b03feefac429f1 |
| 2026-11-24T05:56:52+00:00 | single-file-signer | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-0bbbee7fae17ed119 |
| 2026-11-24T05:56:52+00:00 | single-file-signer | end | Terraform saved plan | exit=0; managed resources remaining=25 |
| 2026-11-24T06:10:42+00:00 | single-file-signer | publish | ECR image | ACCOUNT_ID_REDACTED.dkr.ecr.us-east-2.amazonaws.com/test-file-20261124-signer@sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c; source=70589d27ad9e396a071f50728af32c9f1cf6c0bb |
| 2026-11-24T06:29:51+00:00 | single-file-signer | implicit creation discovered | AWS-managed EBS KMS key | arn:aws:kms:us-east-2:ACCOUNT_ID_REDACTED:key/abed1eb2-0ea6-4692-b383-c5d7d30326bc; AWS CreationDate=2026-11-24T05:55:47.783Z; created automatically with encrypted EBS; not customer-deletable |
| 2026-11-24T06:29:51+00:00 | single-file-signer | implicit creation discovered | AWS-managed EBS KMS alias | arn:aws:kms:us-east-2:ACCOUNT_ID_REDACTED:alias/aws/ebs; AWS CreationDate=2026-11-24T05:55:47.875Z; retained with AWS-managed key |
| 2026-11-24T06:46:27+00:00 | single-file-signer | transient object uploads | Ansible SSM transfer objects (workflow group) | s3://test-file-20261124-ansible-8903b68faa9844a5b601f7ba37/i-03645c3ec57b38ae0/; bootstrap, deploy and lifecycle playbooks; plugin deletes completed transfers; final bucket cleanup pending; individual transient object keys not retained |
| 2026-11-24T06:54:40+00:00 | single-file-signer | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=destroy.tfplan |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_versioning.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | aws_iam_role_policy.image_pull["us-east-2a"] | test-file-20261124-a-host:pull-test-signer-image |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | aws_vpc_security_group_egress_rule.https | sgr-08c42f2ca07c76f94 |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:44+00:00 | single-file-signer | delete | aws_vpc_security_group_ingress_rule.api | sgr-04a4971a695fb935c |
| 2026-11-24T06:54:45+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_policy.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:45+00:00 | single-file-signer | delete | aws_ecr_repository.signer | test-file-20261124-signer |
| 2026-11-24T06:54:45+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:46+00:00 | single-file-signer | delete | aws_eip.host["us-east-2a"] | eipalloc-0701c9329ed97c8c8 |
| 2026-11-24T06:54:46+00:00 | single-file-signer | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:48+00:00 | single-file-signer | delete | module.network.aws_s3_bucket.transfer | test-file-20261124-ansible-8903b68faa9844a5b601f7ba37 |
| 2026-11-24T06:54:55+00:00 | single-file-signer | delete | aws_volume_attachment.data | vai-4166493524 |
| 2026-11-24T06:55:05+00:00 | single-file-signer | delete | aws_ebs_volume.data | vol-0d9172713d21bde74 |
| 2026-11-24T06:55:25+00:00 | single-file-signer | delete | module.host["us-east-2a"].aws_instance.host | i-03645c3ec57b38ae0 |
| 2026-11-24T06:55:25+00:00 | single-file-signer | delete with parent | module.host["us-east-2a"].aws_instance.host: root EBS volume | vol-030a72de13269829c |
| 2026-11-24T06:55:25+00:00 | single-file-signer | delete with parent | module.host["us-east-2a"].aws_instance.host: primary network interface | eni-092e8eda6f5566fd3 |
| 2026-11-24T06:55:26+00:00 | single-file-signer | delete | module.host["us-east-2a"].aws_iam_role_policy.ssm | test-file-20261124-a-host:ssm-transport |
| 2026-11-24T06:55:26+00:00 | single-file-signer | delete | module.host["us-east-2a"].aws_iam_instance_profile.host | test-file-20261124-a-host |
| 2026-11-24T06:55:26+00:00 | single-file-signer | delete | aws_security_group.signer | sg-06f66bda931c00958 |
| 2026-11-24T06:55:27+00:00 | single-file-signer | delete | module.host["us-east-2a"].aws_iam_role.host | test-file-20261124-a-host |
| 2026-11-24T06:55:27+00:00 | single-file-signer | delete | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-05598753589a7281e |
| 2026-11-24T06:55:28+00:00 | single-file-signer | delete | module.network.aws_route.internet | r-rtb-00da81c95acc819271080289494 |
| 2026-11-24T06:55:28+00:00 | single-file-signer | delete | module.network.aws_subnet.test["us-east-2a"] | subnet-0535b4fbbf1d9e9d5 |
| 2026-11-24T06:55:29+00:00 | single-file-signer | delete | module.network.aws_internet_gateway.test | igw-0a386663889ab25b0 |
| 2026-11-24T06:55:29+00:00 | single-file-signer | delete | module.network.aws_route_table.test | rtb-00da81c95acc81927 |
| 2026-11-24T06:55:30+00:00 | single-file-signer | delete | module.network.aws_vpc.test | vpc-014bf0a34244b6a2d |
| 2026-11-24T06:55:30+00:00 | single-file-signer | delete with parent | module.network.aws_vpc.test: default_network_acl_id | acl-04fb7d86dfc58a366 |
| 2026-11-24T06:55:30+00:00 | single-file-signer | delete with parent | module.network.aws_vpc.test: default_route_table_id | rtb-003b03feefac429f1 |
| 2026-11-24T06:55:30+00:00 | single-file-signer | delete with parent | module.network.aws_vpc.test: default_security_group_id | sg-0bbbee7fae17ed119 |
| 2026-11-24T06:55:31+00:00 | single-file-signer | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-24T06:57:12+00:00 | single-file-signer | delete with repository | ECR image | ACCOUNT_ID_REDACTED.dkr.ecr.us-east-2.amazonaws.com/test-file-20261124-signer@sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c; repository absence verified via ECR |
| 2026-11-24T06:57:12+00:00 | single-file-signer | all remaining objects removed with bucket | Ansible SSM transfer objects (workflow group) | s3://test-file-20261124-ansible-8903b68faa9844a5b601f7ba37/i-03645c3ec57b38ae0/; bucket absence verified via S3 |
| 2026-11-24T06:57:12+00:00 | single-file-signer | cleanup verified | AWS resources and Terraform state | instance terminated; disks, EIP, ENI, VPC, SGs, subnet, route tables, ACLs, IGW, ECR repository, S3 bucket, IAM role and profile absent; Terraform managed resources=0; evidence=packages/remote-signer/test/sim/results/2026-11-24-single-file-signer/cleanup.json |
| 2026-11-24T06:57:12+00:00 | single-file-signer | retained by AWS | AWS-managed EBS KMS key and alias | abed1eb2-0ea6-4692-b383-c5d7d30326bc; alias/aws/ebs; AWS-managed keys cannot be deleted by customers; original creation entries preserved |
| 2026-11-26T03:55:10+00:00 | terraform-state | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=bootstrap.tfplan |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket_ownership_controls.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket_public_access_block.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:17+00:00 | terraform-state | create | aws_s3_bucket_server_side_encryption_configuration.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:17+00:00 | terraform-state | create | aws_s3_bucket_policy.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:18+00:00 | terraform-state | create | aws_s3_bucket_versioning.state | STATE_BUCKET_REDACTED |
| 2026-11-26T03:55:19+00:00 | terraform-state | end | Terraform saved plan | exit=0; managed resources remaining=6 |
| 2026-11-26T03:57:57+00:00 | terraform-state | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate; version=2MasqN3p4QijFWTo4rKfU9LkzNB5tGda |
| 2026-11-26T03:57:57+00:00 | terraform-state | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=v_fnjESNTEWg9UZzHPoyeP4M7e1E1eGF |
| 2026-11-26T03:57:57+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=_v0jGwtiURfDV1BiypbjlZGgaTymjOV7 |
| 2026-11-26T03:58:21+00:00 | terraform-state | migration verified; retained | S3 remote state | bootstrap/terraform-state.tfstate; all 6 resource records and outputs match protected backup; backend assigned new lineage=9054d024-3318-7951-7aa8-b587c14b5cf5, serial=1; previous local lineage=2a8cf828-b919-7c9a-26ff-669dd34f6da2, serial=7; persistent foundation retained |
| 2026-11-26T04:00:32+00:00 | terraform-state | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=lsU_nqB_zwM5ErqthjnahEC7zw8fQ9DM |
| 2026-11-26T04:00:32+00:00 | terraform-state | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=1kd63h.Hw632fXGVnMgI6IbKlaFYAofW |
| 2026-11-26T04:00:32+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=GosPnvdY5Cerq9oAaGXu15s2767sM9mo |
| 2026-11-26T04:00:32+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/bootstrap/terraform-state.tfstate.tflock; version=mxjBOlr3JUFR1DjTpLNRiTmMXdHRxJTl |
| 2026-11-26T04:14:27+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=qCLCjWi23YldkdqJr.RFu_YUBFlJA_1R |
| 2026-11-26T04:14:27+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=vOT05PxVkYn9CVODyG5ShnxyYC9OmPbs |
| 2026-11-26T04:15:14+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=test.tfplan |
| 2026-11-26T04:15:18+00:00 | ha-dynamodb-signer | create | module.database.aws_iam_user.store | test-ha-20261126-store |
| 2026-11-26T04:15:19+00:00 | ha-dynamodb-signer | create | aws_ecr_repository.signer[0] | test-ha-20261126-signer |
| 2026-11-26T04:15:21+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:21+00:00 | ha-dynamodb-signer | create | module.network.aws_vpc.test | vpc-074e790fb73042391 |
| 2026-11-26T04:15:21+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_ownership_controls.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:21+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_public_access_block.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_internet_gateway.test | igw-0a9bfa72a5f5d72d0 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_subnet.test["us-east-2c"] | subnet-044bc7b2998705d1e |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_route_table.test | rtb-0527be450f09362a1 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_subnet.test["us-east-2b"] | subnet-0943e30a88e722195 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_subnet.test["us-east-2a"] | subnet-0dfec03d57dec4886 |
| 2026-11-26T04:15:22+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_policy.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:23+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_versioning.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:15:23+00:00 | ha-dynamodb-signer | create | module.network.aws_route_table_association.test["us-east-2c"] | rtbassoc-050676bb9dce7fdf5 |
| 2026-11-26T04:15:23+00:00 | ha-dynamodb-signer | create | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0918861f3a095a758 |
| 2026-11-26T04:15:23+00:00 | ha-dynamodb-signer | create | module.network.aws_route.internet | r-rtb-0527be450f09362a11080289494 |
| 2026-11-26T04:15:23+00:00 | ha-dynamodb-signer | create | module.network.aws_route_table_association.test["us-east-2b"] | rtbassoc-045fd6e8a344f8dc6 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | read | module.host["us-east-2c"].data.aws_subnet.host | subnet-044bc7b2998705d1e |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | read | module.host["us-east-2b"].data.aws_subnet.host | subnet-0943e30a88e722195 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | read | module.host["us-east-2a"].data.aws_subnet.host | subnet-0dfec03d57dec4886 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_lb_target_group.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_security_group.load_balancer | sg-0483ddb02748e050c |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_security_group.signer | sg-07ac5f2d1114198df |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_ingress_rule.tls | sgr-090e298619d0db244 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_iam_role.host | test-ha-20261126-a-host |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_iam_role.host | test-ha-20261126-b-host |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_egress_rule.ntp | sgr-0b63a4a94a7d079f5 |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_ingress_rule.load_balancer | sgr-09831d28c1598db4e |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_iam_role.host | test-ha-20261126-c-host |
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_egress_rule.nts_ke | sgr-0ac0559e869fa1a7d |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_egress_rule.targets | sgr-0b70460cc3f4ad2d7 |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | read | module.host["us-east-2b"].data.aws_security_group.host["0"] | sg-07ac5f2d1114198df |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | read | module.host["us-east-2c"].data.aws_security_group.host["0"] | sg-07ac5f2d1114198df |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | read | module.host["us-east-2a"].data.aws_security_group.host["0"] | sg-07ac5f2d1114198df |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | create | aws_vpc_security_group_egress_rule.https | sgr-0fa914658ed555135 |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_iam_role_policy.ssm | test-ha-20261126-a-host:ssm-transport |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_iam_role_policy.ssm | test-ha-20261126-b-host:ssm-transport |
| 2026-11-26T04:15:25+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_iam_role_policy.ssm | test-ha-20261126-c-host:ssm-transport |
| 2026-11-26T04:15:27+00:00 | ha-dynamodb-signer | create | module.database.aws_dynamodb_table.store["slashing"] | test-ha-20261126-slashing |
| 2026-11-26T04:15:29+00:00 | ha-dynamodb-signer | create implicitly by AWS | AWS-managed DynamoDB KMS key | arn:aws:kms:us-east-2:ACCOUNT_ID_REDACTED:key/b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; first alias lookup initialized key at 2026-11-26T04:15:06.334Z; retained, not customer-deletable |
| 2026-11-26T04:15:30+00:00 | ha-dynamodb-signer | create implicitly by AWS | AWS-managed DynamoDB KMS alias | arn:aws:kms:us-east-2:ACCOUNT_ID_REDACTED:alias/aws/dynamodb; retained with AWS-managed key |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_iam_instance_profile.host | test-ha-20261126-b-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_iam_instance_profile.host | test-ha-20261126-c-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_iam_instance_profile.host | test-ha-20261126-a-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.database.aws_iam_user_policy.store | test-ha-20261126-store:signer-dynamodb |
| 2026-11-26T04:15:46+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_instance.host | i-061ef5d463152affa |
| 2026-11-26T04:15:47+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_instance.host | i-04d727100929d49dc |
| 2026-11-26T04:15:47+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_instance.host | i-0fb728b54b179b167 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2b"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-061ef5d463152affa,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2b"] | test-ha-20261126-b-host:pull-test-signer-image |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2c"] | test-ha-20261126-c-host:pull-test-signer-image |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2c"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-04d727100929d49dc,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2a"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-0fb728b54b179b167,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2a"] | test-ha-20261126-a-host:pull-test-signer-image |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2a"] | eipalloc-0f50d6105e9201ecf |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2c"] | eipalloc-0479f1ab45db111de |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2b"] | eipalloc-062cfeadbbe22ceab |
| 2026-11-26T04:16:01+00:00 | ha-dynamodb-signer | create implicitly by AWS | ELB service-linked role | arn:aws:iam::ACCOUNT_ID_REDACTED:role/aws-service-role/elasticloadbalancing.amazonaws.com/AWSServiceRoleForElasticLoadBalancing; created=2026-11-26T04:15:25+00:00; account-level role retained after test cleanup |
| 2026-11-26T04:16:18+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-051d88c4d933a8fd2; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | ip-8872caf91687; interface=eni-051d88c4d933a8fd2 |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-0982b02c76840d73f; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | ip-319b5d04b5b0; interface=eni-0982b02c76840d73f |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-0895d98677e058b65; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | ip-45941574c6ad; interface=eni-0895d98677e058b65 |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 2dcd8fab427d7faab4b876a56d409d1c296ecc3da6064dfcffaee76fa700649d; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-history |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 45fccc39a2f3418207e1d55a65992664b1cf89fbc4c5ef9115516dcd5622de8e; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-history |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 9c8bfb2d8f051c28f637ad992761aa133a83e059fdf35b2af094d507d472b53f; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-slashing |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | a01fae0a44a307aec46679411c42116648f6ada636a20db4514947dedb9c13cb; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-slashing |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 5527eb36ba878361a48e13379235635313bb539256c8f0e4902f8ec3ec653509; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-00b6d1c132fee8b4a |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 838eb1dd355d7c028a1e29c34a6c8dc638d81b47f580c9a9b61ccb70fef18b9f; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-0a0cae94f88acde43 |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 86cb97cc19380a140001c80652d6a3b44c399f780fa5ad2dcca06543c5b93c95; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-07e5c60ff3522b2b2 |
| 2026-11-26T04:18:08+00:00 | ha-dynamodb-signer | create | aws_lb.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:loadbalancer/net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:18:10+00:00 | ha-dynamodb-signer | create | aws_lb_listener.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:listener/net/test-ha-20261126/f9eb13eec115fd4b/09ed182480050ca6 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2a"].aws_instance.host: root EBS volume | vol-0a0cae94f88acde43 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2a"].aws_instance.host: primary network interface | eni-0a844e0bb3fd149ac |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2b"].aws_instance.host: root EBS volume | vol-00b6d1c132fee8b4a |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2b"].aws_instance.host: primary network interface | eni-082137e395ff8f1bc |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2c"].aws_instance.host: root EBS volume | vol-07e5c60ff3522b2b2 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2c"].aws_instance.host: primary network interface | eni-0bf1a406f54c6edbb |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-0ec3f4af9c4d2ca32 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-02cbcabda747f0b19 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-0ab344604ce4d6635 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=TXE2U9hNfGh4dEP0j_kRd9WlwD9kvSwc |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=aC8viQfFBuvx5SxwGutM_ZubksshvfQg |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=SICdGQGAi4K0uMNRmZp4WX6sw2rAFGQ2 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=nCVnz8ce6UFCQIBsDx0gtqh5qol1i6f. |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=5vg5q8A0QjjF7mcHAhlFSmDnCjy7Bp6U |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=yY6n_JMxUh8m4mVUu.9N.2thEDyZ_EY7 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=54 |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | begin publication; layers uploading | ECR test image | ACCOUNT_ID_REDACTED.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer:86ceed4; local image sha256:366d4fb1b2d42cc5f019ed199b8597829243b742498627785846c84c33622d03; record final manifest digest after push |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-0fb728b54b179b167/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-061ef5d463152affa/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-04d727100929d49dc/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:25:00+00:00 | ha-dynamodb-signer | create | IAM store access key | access-key-66cedaf630b0; user=test-ha-20261126-store; secret outside Terraform and Git; delete after stopping all signers |
| 2026-11-26T04:25:03+00:00 | ha-dynamodb-signer | initialize conditionally | DynamoDB network binding | test-ha-20261126-slashing; pk=meta; network=hoodi; existing record cannot be overwritten |
| 2026-11-26T04:28:02+00:00 | ha-dynamodb-signer | partial publication; retry required | ECR test image | test-ha-20261126-signer:86ceed4; all six layers uploaded; registry HEAD returned EOF before manifest publication; describe-images reports no published image; retain layer history and retry same artifact |
| 2026-11-26T04:29:09+00:00 | ha-dynamodb-signer | publish | ECR test image | ACCOUNT_ID_REDACTED.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer@sha256:4cdb11469dc14c9e7cad6a404297ded193c1bd6648893c75d17ee18656772a0a; tag=86ceed4; linux/arm64; Node 26.13.1; source=86ceed4; pinned official base image |
| 2026-11-26T04:29:09+00:00 | ha-dynamodb-signer | bootstrap verified | Three AL2023 hosts | all three hosts: ok=12 changed=3 failed=0 unreachable=0; Docker installed and enabled; no enclave allocation |
| 2026-11-26T04:39:41+00:00 | ha-dynamodb-signer | deployment verified | Three signer services and NLB targets | all three hosts: deploy ok=29 changed=11 failed=0 unreachable=0; all targets healthy; 9 API tests passed over TLS on NLB port 443 |
| 2026-11-26T04:39:57.678Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-68ufenl7h6j5ofy9scucio9izu; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:39:59.968Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-c3qlri3ndi53esa9sdsjzbrsnq; instance=i-061ef5d463152affa; remote-port=9000 |
| 2026-11-26T04:40:03.239Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-5ng2p9kqc6s7blapzg69ial3be; instance=i-04d727100929d49dc; remote-port=9000 |
| 2026-11-26T04:48:37.064Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-68ufenl7h6j5ofy9scucio9izu; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:48:42.350Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-5ng2p9kqc6s7blapzg69ial3be; instance=i-04d727100929d49dc |
| 2026-11-26T04:48:42.362Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-c3qlri3ndi53esa9sdsjzbrsnq; instance=i-061ef5d463152affa |
| 2026-11-26T04:50:14.943Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-tcttie3lygf6okra6go4thnvo8; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:50:17.298Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-fujhsqdbl76hfotzn6cb4ff228; instance=i-061ef5d463152affa; remote-port=9000 |
| 2026-11-26T04:50:20.541Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-3gv8xcvt3hzirzo8obtxqenddq; instance=i-04d727100929d49dc; remote-port=9000 |
| 2026-11-26T04:51:02.964Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-tcttie3lygf6okra6go4thnvo8; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:51:03.997Z | ha-dynamodb-signer | reboot | EC2 simulation host | i-0fb728b54b179b167 |
| 2026-11-26T04:52:28.818Z | ha-dynamodb-signer | create | SSM test port-forward session | OPERATOR_REDACTED-thzxbd7n8zrzxrctvvn8qi7hlq; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:52:33.496Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-fujhsqdbl76hfotzn6cb4ff228; instance=i-061ef5d463152affa |
| 2026-11-26T04:52:33.504Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-thzxbd7n8zrzxrctvvn8qi7hlq; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:52:33.515Z | ha-dynamodb-signer | terminate | SSM test port-forward session | OPERATOR_REDACTED-3gv8xcvt3hzirzo8obtxqenddq; instance=i-04d727100929d49dc |
| 2026-11-26T04:54:25+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=_sKl.9IDJCOzVkC8D7jWQf1IuAGrv0Kx |
| 2026-11-26T04:54:25+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=83ZRlbfze6D_MKT5yA7vEo7zdb2vCMsT |
| 2026-11-26T04:55:08+00:00 | ha-dynamodb-signer | shutdown verified | Three signer services | Ansible shutdown.yml completed successfully before store credential revocation |
| 2026-11-26T04:55:09+00:00 | ha-dynamodb-signer | delete | IAM store access key | access-key-66cedaf630b0; user=test-ha-20261126-store |
| 2026-11-26T04:56:12+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=.lDsnXhQpVhnPfU8MTRmbN1BAlc.pnOC |
| 2026-11-26T04:56:12+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=sLLpf.z3YWFExNC7HI1Gj8yBWco0tiIF |
| 2026-11-26T04:56:40+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=unprotect.tfplan |
| 2026-11-26T04:56:52+00:00 | ha-dynamodb-signer | update | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:56:52+00:00 | ha-dynamodb-signer | update | module.database.aws_dynamodb_table.store["slashing"] | test-ha-20261126-slashing |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=yauflW6_hTMe81LffdfTNL9aBFczBwnn |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=s8tnTh26k2wAjD5SzKRPGxJ4HPQEkrqT |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=sSXiIPaRTEF5P0AjGN4HmnJy1dyHQ3nJ |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=54 |
| 2026-11-26T04:57:35+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=u8wGHo9j0QDgC5FEpd6eto43xgAFdBDh |
| 2026-11-26T04:57:35+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=rBdAk87OLdedhLvqVj0I7le3Pi6zalsl |
| 2026-11-26T04:58:03+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=ACCOUNT_ID_REDACTED; profile=AWS_PROFILE_REDACTED; plan=destroy.tfplan |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_iam_role_policy.image_pull["us-east-2a"] | test-ha-20261126-a-host:pull-test-signer-image |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_policy.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_egress_rule.targets | sgr-0b70460cc3f4ad2d7 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_ingress_rule.tls | sgr-090e298619d0db244 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_egress_rule.https | sgr-0fa914658ed555135 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_egress_rule.ntp | sgr-0b63a4a94a7d079f5 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_iam_role_policy.image_pull["us-east-2b"] | test-ha-20261126-b-host:pull-test-signer-image |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_iam_role_policy.image_pull["us-east-2c"] | test-ha-20261126-c-host:pull-test-signer-image |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_ingress_rule.load_balancer | sgr-09831d28c1598db4e |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_vpc_security_group_egress_rule.nts_ke | sgr-0ac0559e869fa1a7d |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_versioning.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | module.database.aws_iam_user_policy.store | test-ha-20261126-store:signer-dynamodb |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2c"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-04d727100929d49dc,9000 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2a"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-0fb728b54b179b167,9000 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_listener.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:listener/net/test-ha-20261126/f9eb13eec115fd4b/09ed182480050ca6 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2b"] | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566,i-061ef5d463152affa,9000 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.database.aws_iam_user.store | test-ha-20261126-store |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:targetgroup/test-ha-20261126/e19ce09bedf98566 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2c"] | eipalloc-0479f1ab45db111de |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_ecr_repository.signer[0] | test-ha-20261126-signer |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2b"] | eipalloc-062cfeadbbe22ceab |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2a"] | eipalloc-0f50d6105e9201ecf |
| 2026-11-26T04:58:13+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:14+00:00 | ha-dynamodb-signer | delete | module.database.aws_dynamodb_table.store["slashing"] | test-ha-20261126-slashing |
| 2026-11-26T04:58:17+00:00 | ha-dynamodb-signer | delete | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:58:27+00:00 | ha-dynamodb-signer | delete | aws_lb.signer | arn:aws:elasticloadbalancing:us-east-2:ACCOUNT_ID_REDACTED:loadbalancer/net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:58:28+00:00 | ha-dynamodb-signer | delete | aws_security_group.load_balancer | sg-0483ddb02748e050c |
| 2026-11-26T04:58:30+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2a"].aws_instance.host | i-0fb728b54b179b167 |
| 2026-11-26T04:58:30+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2a"].aws_instance.host: root EBS volume | vol-0a0cae94f88acde43 |
| 2026-11-26T04:58:30+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2a"].aws_instance.host: primary network interface | eni-0a844e0bb3fd149ac |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2b"].aws_instance.host | i-061ef5d463152affa |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2b"].aws_instance.host: root EBS volume | vol-00b6d1c132fee8b4a |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2b"].aws_instance.host: primary network interface | eni-082137e395ff8f1bc |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2a"].aws_iam_role_policy.ssm | test-ha-20261126-a-host:ssm-transport |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2b"].aws_iam_role_policy.ssm | test-ha-20261126-b-host:ssm-transport |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2b"].aws_iam_instance_profile.host | test-ha-20261126-b-host |
| 2026-11-26T04:58:31+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2a"].aws_iam_instance_profile.host | test-ha-20261126-a-host |
| 2026-11-26T04:58:32+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2a"].aws_iam_role.host | test-ha-20261126-a-host |
| 2026-11-26T04:58:32+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2b"].aws_iam_role.host | test-ha-20261126-b-host |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2c"].aws_instance.host | i-04d727100929d49dc |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2c"].aws_instance.host: root EBS volume | vol-07e5c60ff3522b2b2 |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete with parent | module.host["us-east-2c"].aws_instance.host: primary network interface | eni-0bf1a406f54c6edbb |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2c"].aws_iam_role_policy.ssm | test-ha-20261126-c-host:ssm-transport |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2c"].aws_iam_instance_profile.host | test-ha-20261126-c-host |
| 2026-11-26T04:58:41+00:00 | ha-dynamodb-signer | delete | module.host["us-east-2c"].aws_iam_role.host | test-ha-20261126-c-host |
| 2026-11-26T04:58:42+00:00 | ha-dynamodb-signer | delete | aws_security_group.signer | sg-07ac5f2d1114198df |
| 2026-11-26T04:58:42+00:00 | ha-dynamodb-signer | delete | module.network.aws_route_table_association.test["us-east-2c"] | rtbassoc-050676bb9dce7fdf5 |
| 2026-11-26T04:58:42+00:00 | ha-dynamodb-signer | delete | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0918861f3a095a758 |
| 2026-11-26T04:58:42+00:00 | ha-dynamodb-signer | delete | module.network.aws_route_table_association.test["us-east-2b"] | rtbassoc-045fd6e8a344f8dc6 |
| 2026-11-26T04:58:42+00:00 | ha-dynamodb-signer | delete | module.network.aws_route.internet | r-rtb-0527be450f09362a11080289494 |
| 2026-11-26T04:58:43+00:00 | ha-dynamodb-signer | delete | module.network.aws_subnet.test["us-east-2c"] | subnet-044bc7b2998705d1e |
| 2026-11-26T04:58:43+00:00 | ha-dynamodb-signer | delete | module.network.aws_subnet.test["us-east-2b"] | subnet-0943e30a88e722195 |
| 2026-11-26T04:58:43+00:00 | ha-dynamodb-signer | delete | module.network.aws_subnet.test["us-east-2a"] | subnet-0dfec03d57dec4886 |
| 2026-11-26T04:58:43+00:00 | ha-dynamodb-signer | delete | module.network.aws_internet_gateway.test | igw-0a9bfa72a5f5d72d0 |
| 2026-11-26T04:58:43+00:00 | ha-dynamodb-signer | delete | module.network.aws_route_table.test | rtb-0527be450f09362a1 |
| 2026-11-26T04:58:44+00:00 | ha-dynamodb-signer | delete | module.network.aws_vpc.test | vpc-074e790fb73042391 |
| 2026-11-26T04:58:44+00:00 | ha-dynamodb-signer | delete with parent | module.network.aws_vpc.test: default_network_acl_id | acl-0ec3f4af9c4d2ca32 |
| 2026-11-26T04:58:44+00:00 | ha-dynamodb-signer | delete with parent | module.network.aws_vpc.test: default_route_table_id | rtb-02cbcabda747f0b19 |
| 2026-11-26T04:58:44+00:00 | ha-dynamodb-signer | delete with parent | module.network.aws_vpc.test: default_security_group_id | sg-0ab344604ce4d6635 |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=vvILMqMv_Z4_8wYgspIN_tmVu6RzK.4b |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=DhHyEKQD7UvTplUeLPuLJrPeKSrCATgb |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=txJNxC4toYyH5IE3Lmp3SR_m5SiQNNi5 |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://STATE_BUCKET_REDACTED/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=4jBqi9AP_bgI4JNtwyexp7LoSYxJq2K3 |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-051d88c4d933a8fd2; public=ip-8872caf91687; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-0982b02c76840d73f; public=ip-319b5d04b5b0; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-0895d98677e058b65; public=ip-45941574c6ad; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with repository verified | ECR test image | ACCOUNT_ID_REDACTED.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer@sha256:4cdb11469dc14c9e7cad6a404297ded193c1bd6648893c75d17ee18656772a0a; tag=86ceed4; uploaded layers and failed publication staging removed with repository |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with bucket verified | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-0fb728b54b179b167/; bucket absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with bucket verified | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-061ef5d463152affa/; bucket absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with bucket verified | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-04d727100929d49dc/; bucket absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with table verified | DynamoDB test records | test-ha-20261126-slashing and test-ha-20261126-history; network binding, reservations, and signing history removed; disposable validator key must never be reused |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | retirement verified | AWS service KMS grant | abed1eb2-0ea6-4692-b383-c5d7d30326bc; grant=5527eb36ba878361a48e13379235635313bb539256c8f0e4902f8ec3ec653509; resources=['vol-00b6d1c132fee8b4a']; backing test resources deleted |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | retirement verified | AWS service KMS grant | abed1eb2-0ea6-4692-b383-c5d7d30326bc; grant=838eb1dd355d7c028a1e29c34a6c8dc638d81b47f580c9a9b61ccb70fef18b9f; resources=['vol-0a0cae94f88acde43']; backing test resources deleted |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | retirement verified | AWS service KMS grant | abed1eb2-0ea6-4692-b383-c5d7d30326bc; grant=86cb97cc19380a140001c80652d6a3b44c399f780fa5ad2dcca06543c5b93c95; resources=['vol-07e5c60ff3522b2b2']; backing test resources deleted |
| 2026-11-26T04:59:24+00:00 | ha-dynamodb-signer | retained pending AWS retirement | AWS service KMS grant | b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; grant=2dcd8fab427d7faab4b876a56d409d1c296ecc3da6064dfcffaee76fa700649d; resources=['test-ha-20261126-history']; backing test resources deleted |
| 2026-11-26T04:59:24+00:00 | ha-dynamodb-signer | retained pending AWS retirement | AWS service KMS grant | b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; grant=45fccc39a2f3418207e1d55a65992664b1cf89fbc4c5ef9115516dcd5622de8e; resources=['test-ha-20261126-history']; backing test resources deleted |
| 2026-11-26T04:59:24+00:00 | ha-dynamodb-signer | retained pending AWS retirement | AWS service KMS grant | b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; grant=9c8bfb2d8f051c28f637ad992761aa133a83e059fdf35b2af094d507d472b53f; resources=['test-ha-20261126-slashing']; backing test resources deleted |
| 2026-11-26T04:59:24+00:00 | ha-dynamodb-signer | retained pending AWS retirement | AWS service KMS grant | b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; grant=a01fae0a44a307aec46679411c42116648f6ada636a20db4514947dedb9c13cb; resources=['test-ha-20261126-slashing']; backing test resources deleted |
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | retained | ELB service-linked role | arn:aws:iam::ACCOUNT_ID_REDACTED:role/aws-service-role/elasticloadbalancing.amazonaws.com/AWSServiceRoleForElasticLoadBalancing; account-level role retained |
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | retained | AWS-managed DynamoDB key and alias | arn:aws:kms:us-east-2:ACCOUNT_ID_REDACTED:key/b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; alias/aws/dynamodb; AWS-managed keys are not customer-deletable |
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | cleanup verified | Disposable HA stack | 54 managed resources removed; 3 instances terminated; root volumes, EIPs, all 6 ENIs, VPC, load balancer, tables, repository, transfer bucket, store user, host roles and profiles verified absent; S3 state retained at version=vvILMqMv_Z4_8wYgspIN_tmVu6RzK.4b |
| 2026-11-25T10:11:13+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=create.tfplan |
| 2026-11-25T10:11:14+00:00 | nitro-hardware | end | Terraform saved plan | exit=1; managed resources remaining=0 |
| 2026-11-25T10:13:23+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=create.tfplan |
| 2026-11-25T10:13:49+00:00 | nitro-hardware | create | aws_iam_role.parent | test-nitro-1125-x86-parent |
| 2026-11-25T10:13:54+00:00 | nitro-hardware | create | aws_iam_role_policy.ssm | test-nitro-1125-x86-parent:ssm-transport |
| 2026-11-25T10:13:56+00:00 | nitro-hardware | create | module.network.aws_vpc.test | vpc-024c2dc90d9d97b36 |
| 2026-11-25T10:14:03+00:00 | nitro-hardware | create | module.network.aws_subnet.test["us-east-2a"] | subnet-0459e46653d5f791c |
| 2026-11-25T10:14:04+00:00 | nitro-hardware | create | module.network.aws_internet_gateway.test | igw-068e45a85e235c23b |
| 2026-11-25T10:14:04+00:00 | nitro-hardware | create | module.network.aws_route_table.test | rtb-0bf6f6a686db0f264 |
| 2026-11-25T10:14:05+00:00 | nitro-hardware | create | aws_iam_instance_profile.parent | test-nitro-1125-x86-parent |
| 2026-11-25T10:14:06+00:00 | nitro-hardware | create | module.network.aws_s3_bucket.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:08+00:00 | nitro-hardware | create | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0b4c0135b98b95efe |
| 2026-11-25T10:14:10+00:00 | nitro-hardware | create | module.network.aws_route.internet | r-rtb-0bf6f6a686db0f2641080289494 |
| 2026-11-25T10:14:11+00:00 | nitro-hardware | create | aws_security_group.parent | sg-0e7da02634692b928 |
| 2026-11-25T10:14:11+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:11+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:13+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:15+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:15+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:14:40+00:00 | nitro-hardware | create | aws_instance.parent | i-0bb6cdbaf9ea5ce1c |
| 2026-11-25T10:14:50+00:00 | nitro-hardware | create | aws_eip.parent | eipalloc-0a9e8334a678c3274 |
| 2026-11-25T10:15:21+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T10:15:23+00:00 | nitro-hardware | create with parent | aws_instance.parent: root EBS volume | vol-08c76508daaa50e83 |
| 2026-11-25T10:15:23+00:00 | nitro-hardware | create with parent | aws_instance.parent: primary network interface | eni-00b3425aa0e2ca3e9 |
| 2026-11-25T10:15:23+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-052f8d05dc12f712e |
| 2026-11-25T10:15:23+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-071fc2e2c8dcbd37b |
| 2026-11-25T10:15:23+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-02236267d6009a9a4 |
| 2026-11-25T10:15:32+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=19 |
| 2026-11-25T10:17:27+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | cca09d16-0f67-427b-8ba7-b20cea3467a5; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=4c3bce621083cced6fe013e732cb24996107335c19095f24261e7f604cf2f70b |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-0aae6c9af00aff201; group=sg-02236267d6009a9a4; egress=False; protocol=-1; port=-1 |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-0ec5c30c4f1fc748e; group=sg-0e7da02634692b928; egress=True; protocol=udp; port=123 |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-028cf96750ad90c18; group=sg-0e7da02634692b928; egress=True; protocol=tcp; port=80 |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-0301ae3d7b563df05; group=sg-02236267d6009a9a4; egress=True; protocol=-1; port=-1 |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-0382237aa9c96c86d; group=sg-0e7da02634692b928; egress=True; protocol=tcp; port=443 |
| 2026-11-25T10:18:21+00:00 | test-nitro-1125-x86 | create with group | Security group rule | sgr-05c9fce97d10655b9; group=sg-0e7da02634692b928; egress=True; protocol=tcp; port=4460 |
| 2026-11-25T10:18:22+00:00 | test-nitro-1125-x86 | create with EIP | Elastic IP association | eipassoc-033aef8081a2e6419 |
| 2026-11-25T10:19:27+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/53f43dcd757f480e98ae2d01e9dfff2f/source-483414d.tar.gz |
| 2026-11-25T10:19:30+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 36aaeb1f-19f8-4081-91b1-cdbd1b7e554b; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=638155e7b6e52f95706f99e4bea9cc589d449181c5a7c93ca4cdb892d6d3998c |
| 2026-11-25T10:19:40+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/53f43dcd757f480e98ae2d01e9dfff2f/source-483414d.tar.gz; bytes=1063175 |
| 2026-11-25T10:19:45+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | e58d3229-4062-41ae-9dfb-235d65e4031b; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=12c7258262a10725e468c145c62274c5fdbfc7d52af1af0b55952fe755cdf17e |
| 2026-11-25T10:19:48+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/53f43dcd757f480e98ae2d01e9dfff2f/source-483414d.tar.gz |
| 2026-11-25T10:21:42+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 94746317-aefb-4c91-bdc5-a87d389ffeab; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=db74e8a50c2dbdc791ea962d1c7af96fa3068558cdcaec84669ff20c1d8c419a |
| 2026-11-25T10:23:10+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | d27c6db5-de8b-48a9-b798-040345931406; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=06ea1e3fc063926c99209fb56c35376cb8ead3799c6cf8533a736a3c2e8e5a18 |
| 2026-11-25T10:27:30+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/5e72542998254c5ab653fcc130dd1de5/source-483414d.tar.gz |
| 2026-11-25T10:27:36+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/5e72542998254c5ab653fcc130dd1de5/source-483414d.tar.gz; bytes=1063175 |
| 2026-11-25T10:27:38+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 6d8f5107-80af-4f15-ab71-819d13f6a039; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=d577c2f6d5f8ac9e00068108cf3bba60a3ccd251ba9f0ad45fa8b98d23fac595 |
| 2026-11-25T10:27:39+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/5e72542998254c5ab653fcc130dd1de5/source-483414d.tar.gz |
| 2026-11-25T10:28:00+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/762c40f02a6e4d949d187e0e2b51f28e/source-current.tar.gz |
| 2026-11-25T10:28:01+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/63b1783916db4936bbec028e4966728a/kernels-ci.tar.gz |
| 2026-11-25T10:28:09+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/762c40f02a6e4d949d187e0e2b51f28e/source-current.tar.gz; bytes=1072096 |
| 2026-11-25T10:28:12+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 30ed8a6b-d413-40e4-a245-b59d378dab82; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=63c4099664171aa6c48ae3d7c5cf0b6360147aaba376c2d0967a51b31c1b82af |
| 2026-11-25T10:28:14+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/762c40f02a6e4d949d187e0e2b51f28e/source-current.tar.gz |
| 2026-11-25T10:28:49+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 5de584db-77aa-4f0c-8cab-c074f6ca4ca3; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=847af80a8336490effc78263dc3177aca66112d541fc70887ee2fdad18d7a8fb |
| 2026-11-25T10:29:12+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/63b1783916db4936bbec028e4966728a/kernels-ci.tar.gz; bytes=14088272 |
| 2026-11-25T10:29:12+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 4fe1d27b-b5a3-4913-ad73-5921f69522ac; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=5ac5299e9b6b24e8600d26697508cde1961ad167b6ab91c1cce6441b647ba827 |
| 2026-11-25T10:29:14+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | b9196298-bf14-47e5-a658-4a3fad81d4b9; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=bac06e86dc63781bc97f340049c702eddb1cb3015e5f9996f738ceeaa28af3e7 |
| 2026-11-25T10:29:15+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/63b1783916db4936bbec028e4966728a/kernels-ci.tar.gz |
| 2026-11-25T10:30:19+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=create.tfplan |
| 2026-11-25T10:30:23+00:00 | nitro-hardware | create | aws_iam_role.parent | test-nitro-1125-g3-parent |
| 2026-11-25T10:30:24+00:00 | nitro-hardware | create | aws_iam_role_policy.ssm | test-nitro-1125-g3-parent:ssm-transport |
| 2026-11-25T10:30:26+00:00 | nitro-hardware | create | module.network.aws_vpc.test | vpc-0ea471e378593dc77 |
| 2026-11-25T10:30:27+00:00 | nitro-hardware | create | module.network.aws_s3_bucket.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:27+00:00 | nitro-hardware | create | module.network.aws_route_table.test | rtb-07aab96c8fc5b3fc3 |
| 2026-11-25T10:30:27+00:00 | nitro-hardware | create | module.network.aws_subnet.test["us-east-2a"] | subnet-0c290c98492c222ac |
| 2026-11-25T10:30:27+00:00 | nitro-hardware | create | module.network.aws_internet_gateway.test | igw-0661bb56bf05043be |
| 2026-11-25T10:30:28+00:00 | nitro-hardware | create | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0d394fa6f3757f859 |
| 2026-11-25T10:30:28+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:28+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:28+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:28+00:00 | nitro-hardware | create | module.network.aws_route.internet | r-rtb-07aab96c8fc5b3fc31080289494 |
| 2026-11-25T10:30:29+00:00 | nitro-hardware | create | aws_security_group.parent | sg-053d0225aff77eddf |
| 2026-11-25T10:30:29+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:29+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:30:30+00:00 | nitro-hardware | create | aws_iam_instance_profile.parent | test-nitro-1125-g3-parent |
| 2026-11-25T10:30:47+00:00 | nitro-hardware | create | aws_instance.parent | i-04ed8a43b87df529c |
| 2026-11-25T10:30:51+00:00 | nitro-hardware | create | aws_eip.parent | eipalloc-0a645d54f01db1200 |
| 2026-11-25T10:31:07+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | e6b7f757-6274-4c74-b9e5-8697b395d752; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=bac06e86dc63781bc97f340049c702eddb1cb3015e5f9996f738ceeaa28af3e7 |
| 2026-11-25T10:31:24+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T10:31:26+00:00 | nitro-hardware | create with parent | aws_instance.parent: root EBS volume | vol-0556df2d7ab251edb |
| 2026-11-25T10:31:26+00:00 | nitro-hardware | create with parent | aws_instance.parent: primary network interface | eni-022f864c4836bdf1f |
| 2026-11-25T10:31:26+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-09bf95cfd9e49c16d |
| 2026-11-25T10:31:26+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-08d4eebde499dd223 |
| 2026-11-25T10:31:26+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-0b14b8eac85d7a425 |
| 2026-11-25T10:31:27+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=19 |
| 2026-11-25T10:31:52+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=create.tfplan |
| 2026-11-25T10:31:56+00:00 | nitro-hardware | create | aws_iam_role.parent | test-nitro-1125-g4-parent |
| 2026-11-25T10:31:56+00:00 | nitro-hardware | create | aws_iam_role_policy.ssm | test-nitro-1125-g4-parent:ssm-transport |
| 2026-11-25T10:31:58+00:00 | nitro-hardware | create | module.network.aws_vpc.test | vpc-0eb2f0afb087b5f16 |
| 2026-11-25T10:31:59+00:00 | nitro-hardware | create | module.network.aws_s3_bucket.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:31:59+00:00 | nitro-hardware | create | module.network.aws_subnet.test["us-east-2a"] | subnet-0cfcd019cc6df656d |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_internet_gateway.test | igw-0b0a5cf2edd96300a |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_route_table.test | rtb-019714d311e1f3fe1 |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:00+00:00 | nitro-hardware | create | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0f36b857b3799e407 |
| 2026-11-25T10:32:01+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:01+00:00 | nitro-hardware | create | module.network.aws_route.internet | r-rtb-019714d311e1f3fe11080289494 |
| 2026-11-25T10:32:01+00:00 | nitro-hardware | create | aws_security_group.parent | sg-055a97b46ea50c95a |
| 2026-11-25T10:32:01+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:03+00:00 | nitro-hardware | create | aws_iam_instance_profile.parent | test-nitro-1125-g4-parent |
| 2026-11-25T10:32:17+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 8760e831-23b8-4331-87d6-b4461320baa5; instance=i-04ed8a43b87df529c; script_sha256=1060eb41747e36594f370543293579ebeca0a517317e5e6ced5bac08a96e48e9 |
| 2026-11-25T10:32:18+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/dcfef486f52143ec98dc38a8f0ab3120/source-current.tar.gz |
| 2026-11-25T10:32:18+00:00 | nitro-hardware | create | aws_instance.parent | i-09cd34efb0a74fb57 |
| 2026-11-25T10:32:21+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/370f3367ef8f4a13838c5d07cb1c3974/source-current.tar.gz |
| 2026-11-25T10:32:23+00:00 | nitro-hardware | create | aws_eip.parent | eipalloc-087694877e8961dc0 |
| 2026-11-25T10:32:23+00:00 | test-nitro-1125-g3 | create | S3 artifact | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/dcfef486f52143ec98dc38a8f0ab3120/source-current.tar.gz; bytes=1076666 |
| 2026-11-25T10:32:26+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 9919dc12-8e0c-442d-b2a7-3a678e0162a0; instance=i-04ed8a43b87df529c; script_sha256=5132d2cdeef3001668b0dc988b5325423a8d58018b14ceb6b5fc399b82ebaaa6 |
| 2026-11-25T10:32:28+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/dcfef486f52143ec98dc38a8f0ab3120/source-current.tar.gz |
| 2026-11-25T10:32:28+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/370f3367ef8f4a13838c5d07cb1c3974/source-current.tar.gz; bytes=1076666 |
| 2026-11-25T10:32:29+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 06a59e23-b2cf-41f8-8bc1-74c589d50f23; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=c212d8ad546042b8e0ff934970facf9b8e9b4d1081d0211982df4a4b8b04957f |
| 2026-11-25T10:32:31+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/370f3367ef8f4a13838c5d07cb1c3974/source-current.tar.gz |
| 2026-11-25T10:32:58+00:00 | nitro-hardware | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T10:32:59+00:00 | nitro-hardware | create with parent | aws_instance.parent: root EBS volume | vol-0cdb963874fb902ce |
| 2026-11-25T10:32:59+00:00 | nitro-hardware | create with parent | aws_instance.parent: primary network interface | eni-0a510aec698ac5c6c |
| 2026-11-25T10:32:59+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-07a714c497c823713 |
| 2026-11-25T10:32:59+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-02fa22c48e49b08d9 |
| 2026-11-25T10:32:59+00:00 | nitro-hardware | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-04e4b5be6620d58c8 |
| 2026-11-25T10:33:00+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=19 |
| 2026-11-25T10:33:08+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 841a5515-212c-4a4e-82c9-fca2a88ae8af; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=3d5af00ac097491adb5f4af8c249eacd093ccf9d4519a41ff5e96c774cc189a8 |
| 2026-11-25T10:33:09+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 6b155532-4411-4b0d-9c8d-d3f88fdeefb7; instance=i-09cd34efb0a74fb57; script_sha256=1060eb41747e36594f370543293579ebeca0a517317e5e6ced5bac08a96e48e9 |
| 2026-11-25T10:33:09+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/b66d476fffa740b9a3d73f98565aeb1f/kernels-ci.tar.gz |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-0e7935a65292f085d; group=sg-053d0225aff77eddf; egress=True; protocol=udp; port=123 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-0ddb3fdf010dc0058; group=sg-0b14b8eac85d7a425; egress=False; protocol=-1; port=-1 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-0207af343a49c26da; group=sg-053d0225aff77eddf; egress=True; protocol=tcp; port=80 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-0e669e29c4dcd2267; group=sg-053d0225aff77eddf; egress=True; protocol=tcp; port=4460 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-05544fb34b98b9289; group=sg-0b14b8eac85d7a425; egress=True; protocol=-1; port=-1 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with group | Security group rule | sgr-03228d11d7542d48e; group=sg-053d0225aff77eddf; egress=True; protocol=tcp; port=443 |
| 2026-11-25T10:33:49+00:00 | test-nitro-1125-g3 | create with EIP | Elastic IP association | eipassoc-0c6b73fc226e20d2e |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-080869f608492ae68; group=sg-04e4b5be6620d58c8; egress=False; protocol=-1; port=-1 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-09c53f7d951ba6683; group=sg-055a97b46ea50c95a; egress=True; protocol=tcp; port=4460 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-005fc2cb06a208ee7; group=sg-055a97b46ea50c95a; egress=True; protocol=udp; port=123 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-076ab33be8a729390; group=sg-055a97b46ea50c95a; egress=True; protocol=tcp; port=443 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-03c6c1e549f6c9710; group=sg-055a97b46ea50c95a; egress=True; protocol=tcp; port=80 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with group | Security group rule | sgr-03d11b7ace1443170; group=sg-04e4b5be6620d58c8; egress=True; protocol=-1; port=-1 |
| 2026-11-25T10:33:52+00:00 | test-nitro-1125-g4 | create with EIP | Elastic IP association | eipassoc-096c91ff2f5c10496 |
| 2026-11-25T10:34:11+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/c4cf6f5b147c464191f137bb99d5207c/source-current.tar.gz |
| 2026-11-25T10:34:12+00:00 | test-nitro-1125-g3 | create | S3 artifact | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/b66d476fffa740b9a3d73f98565aeb1f/kernels-ci.tar.gz; bytes=14088272 |
| 2026-11-25T10:34:15+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | bc43665d-ef71-4337-9633-aa96195c2116; instance=i-04ed8a43b87df529c; script_sha256=1979b75d904e9e772513714e3ea01eeb1cb7031e41a14430551627cc6ca73905 |
| 2026-11-25T10:34:17+00:00 | test-nitro-1125-g4 | create | S3 artifact | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/c4cf6f5b147c464191f137bb99d5207c/source-current.tar.gz; bytes=1076666 |
| 2026-11-25T10:34:17+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/b66d476fffa740b9a3d73f98565aeb1f/kernels-ci.tar.gz |
| 2026-11-25T10:34:18+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 9962e7f3-9865-4371-8ef9-c0b57e5d06fb; instance=i-09cd34efb0a74fb57; script_sha256=964c4d917b549a8c7bcd1565e809e6b44627f7c0121796914cf67ddba5d314bf |
| 2026-11-25T10:34:19+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/ae72d9e068b944e3b3f3d0509ff33228/eif-build.Cargo.lock |
| 2026-11-25T10:34:19+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 68eca7e3-0281-4834-86d9-7423531d5321; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=4f2070af1186a382d818380eba975b771431606b8277254916c2737c403a8191 |
| 2026-11-25T10:34:20+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f905b887ebaa49e9a0201f5652d7ddbe/kernels-ci.tar.gz |
| 2026-11-25T10:34:20+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/c4cf6f5b147c464191f137bb99d5207c/source-current.tar.gz |
| 2026-11-25T10:34:22+00:00 | test-nitro-1125-x86 | create | S3 evidence | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/ae72d9e068b944e3b3f3d0509ff33228/eif-build.Cargo.lock |
| 2026-11-25T10:34:28+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/ae72d9e068b944e3b3f3d0509ff33228/eif-build.Cargo.lock |
| 2026-11-25T10:34:58+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | b19450b0-d298-4de3-b3f4-6103bfb1396e; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=e7dd4919e97043348c4569a9bcffefdfc3c58426efd965034ce9cf33aa459e5a |
| 2026-11-25T10:35:15+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5d87ef26fbda4d64a6f5a0bf22d24f1c/tooling-update.tar.gz |
| 2026-11-25T10:35:17+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/ef5439a3726b41afae90006ed60db598/tooling-update.tar.gz |
| 2026-11-25T10:35:19+00:00 | test-nitro-1125-g3 | create | S3 artifact | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5d87ef26fbda4d64a6f5a0bf22d24f1c/tooling-update.tar.gz; bytes=36695 |
| 2026-11-25T10:35:22+00:00 | test-nitro-1125-g4 | create | S3 artifact | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/ef5439a3726b41afae90006ed60db598/tooling-update.tar.gz; bytes=36695 |
| 2026-11-25T10:35:23+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | e9482c56-dfae-439e-b7df-7899a8b79ffa; instance=i-04ed8a43b87df529c; script_sha256=583431400edfb963b23db21a6e851de15cadc2943ea13a0a7ab958a044ad98f6 |
| 2026-11-25T10:35:26+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5d87ef26fbda4d64a6f5a0bf22d24f1c/tooling-update.tar.gz |
| 2026-11-25T10:35:27+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | ab37c62a-e50a-4180-a19b-d9b2785a7181; instance=i-09cd34efb0a74fb57; script_sha256=b867ca410dd73d0df8ea053149c1f531ebeaa57e162b1bd65fa341c40b7068f2 |
| 2026-11-25T10:35:28+00:00 | test-nitro-1125-g4 | create | S3 artifact | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f905b887ebaa49e9a0201f5652d7ddbe/kernels-ci.tar.gz; bytes=14088272 |
| 2026-11-25T10:35:29+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/ef5439a3726b41afae90006ed60db598/tooling-update.tar.gz |
| 2026-11-25T10:35:30+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 912680b8-bf80-474e-be1a-41d00f5f6eae; instance=i-09cd34efb0a74fb57; script_sha256=6780f62fca03f8b848ab3d4de4c03fab8d84655c62bfcb94594d92a6f4a389dd |
| 2026-11-25T10:35:32+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f905b887ebaa49e9a0201f5652d7ddbe/kernels-ci.tar.gz |
| 2026-11-25T10:35:43+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 285c882a-b483-440a-9f3f-878664a9805a; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=bac06e86dc63781bc97f340049c702eddb1cb3015e5f9996f738ceeaa28af3e7 |
| 2026-11-25T10:35:58+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 3a1eea99-db02-4e38-9a05-55a468e9f530; instance=i-04ed8a43b87df529c; script_sha256=d07ffe4579c7982f55e02f0eb9fd82017e8ef4a30251a3860315479d9de0d760 |
| 2026-11-25T10:35:59+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 037c2855-f6b2-42e7-9be8-d60111345a7c; instance=i-09cd34efb0a74fb57; script_sha256=d07ffe4579c7982f55e02f0eb9fd82017e8ef4a30251a3860315479d9de0d760 |
| 2026-11-25T10:37:02+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 1e57fc3f-9c70-44cd-88d3-5e5fa2f7c547; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=306ecf8283c82f24e729f14ca2bfe2619a9fe88f637497ba8d9400efadcc708e |
| 2026-11-25T10:37:03+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 23ee3df3-18e6-449d-af21-3aea714349e0; instance=i-04ed8a43b87df529c; script_sha256=306ecf8283c82f24e729f14ca2bfe2619a9fe88f637497ba8d9400efadcc708e |
| 2026-11-25T10:37:03+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 396be0ea-92c0-4f00-8c4d-ec2c05a7c0ff; instance=i-09cd34efb0a74fb57; script_sha256=306ecf8283c82f24e729f14ca2bfe2619a9fe88f637497ba8d9400efadcc708e |
| 2026-11-25T10:39:02+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | fbd0dc7d-d67a-4980-8fa3-c88029e98455; instance=i-04ed8a43b87df529c; script_sha256=59b88259455553f70de651e3d6964ae9ec3de23feebcbe8019c7bbfe66aecca8 |
| 2026-11-25T10:39:02+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | e3a8bd83-e36c-4b80-9243-5bf2d5d2ecb4; instance=i-09cd34efb0a74fb57; script_sha256=59b88259455553f70de651e3d6964ae9ec3de23feebcbe8019c7bbfe66aecca8 |
| 2026-11-25T10:39:02+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | a140c04c-1a2b-43b3-b30d-c5a4f2ec5dd8; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=59b88259455553f70de651e3d6964ae9ec3de23feebcbe8019c7bbfe66aecca8 |
| 2026-11-25T10:40:35+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 1ebf0e0a-64d1-4634-9b5e-9abbc8b0ff4d; instance=i-04ed8a43b87df529c; script_sha256=0265b84d757815f01aa827737dd85a68d613f9b66c007b908ca2a749f00e05e8 |
| 2026-11-25T10:40:35+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | a0a5de7c-c003-449e-9812-0cb3b86ed368; instance=i-09cd34efb0a74fb57; script_sha256=0265b84d757815f01aa827737dd85a68d613f9b66c007b908ca2a749f00e05e8 |
| 2026-11-25T10:40:35+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | fff695d1-ee02-4de5-b039-ef0065495139; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=0265b84d757815f01aa827737dd85a68d613f9b66c007b908ca2a749f00e05e8 |
| 2026-11-25T10:43:01+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 83f1c7a0-5d86-4e7f-832c-d0868b5cbf14; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=d98f3caa4fdf5a40d3ad77f09b20d03cc6fb0d57b336d129e3faa155f62af794 |
| 2026-11-25T10:43:02+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 063bc71d-a179-46c6-b947-91bbea6a9e76; instance=i-09cd34efb0a74fb57; script_sha256=d98f3caa4fdf5a40d3ad77f09b20d03cc6fb0d57b336d129e3faa155f62af794 |
| 2026-11-25T10:43:03+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | c8279d12-499d-48a3-a9dc-c57192a593a0; instance=i-04ed8a43b87df529c; script_sha256=d98f3caa4fdf5a40d3ad77f09b20d03cc6fb0d57b336d129e3faa155f62af794 |
| 2026-11-25T10:44:16+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | b8386c7d-a16f-4a27-952a-4251a4e141fb; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=35c7f85d5328669660ded086509b1567249f5f1db79f0d8c47af6446cb4164ee |
| 2026-11-25T10:45:17+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | cba2560c-d99a-4006-ba20-6543cb97d590; instance=i-09cd34efb0a74fb57; script_sha256=8e1917b24440aa7fee215768c7d1a337bf1b21dda18ea7acdd31ece544319002 |
| 2026-11-25T10:45:18+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | d6cdef52-6d96-4a6a-ab34-8b9b9f67e1c8; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=8e1917b24440aa7fee215768c7d1a337bf1b21dda18ea7acdd31ece544319002 |
| 2026-11-25T10:45:18+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 64bee263-e20d-4f2c-bc5b-c2a39bf10f37; instance=i-04ed8a43b87df529c; script_sha256=8e1917b24440aa7fee215768c7d1a337bf1b21dda18ea7acdd31ece544319002 |
| 2026-11-25T10:46:27+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 49a9542c-3f11-4ffb-887d-ec11ce4bd5ec; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=4b088f0b1dc975797d93ff52de58c93d6f5eca53c62b436b5c44f8070a6ae23e |
| 2026-11-25T10:48:45+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/518fa98cb9a241a384678c9aaa7354e2/run-scripts.tar.gz |
| 2026-11-25T10:48:45+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/2cc5f33804fa4a55a475e691a23e5495/run-scripts.tar.gz |
| 2026-11-25T10:48:45+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/5af22121b0464a89b50a9f6461be1590/run-scripts.tar.gz |
| 2026-11-25T10:48:46+00:00 | test-nitro-1125-x86 | create with route table | Route table association | rtbassoc-0611fe688c2dcf051; table=rtb-071fc2e2c8dcbd37b; main=True |
| 2026-11-25T10:48:46+00:00 | test-nitro-1125-x86 | create with subnet | Default network ACL association | aclassoc-0c1bc2b92793d15bd; acl=acl-052f8d05dc12f712e; subnet=subnet-0459e46653d5f791c |
| 2026-11-25T10:48:46+00:00 | test-nitro-1125-g4 | create | S3 artifact | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/5af22121b0464a89b50a9f6461be1590/run-scripts.tar.gz; bytes=11054 |
| 2026-11-25T10:48:47+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | c98a952c-f0f8-41f7-ada0-de94d1694476; instance=i-09cd34efb0a74fb57; script_sha256=7565e0f80d171e98a62b68eefb208c6d132d7b1dff0b2396a00c3f545add9365 |
| 2026-11-25T10:48:47+00:00 | test-nitro-1125-g3 | create with route table | Route table association | rtbassoc-0dd1506facab6a9d9; table=rtb-08d4eebde499dd223; main=True |
| 2026-11-25T10:48:47+00:00 | test-nitro-1125-g3 | create with subnet | Default network ACL association | aclassoc-021cf91296d0ff695; acl=acl-09bf95cfd9e49c16d; subnet=subnet-0c290c98492c222ac |
| 2026-11-25T10:48:48+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/2cc5f33804fa4a55a475e691a23e5495/run-scripts.tar.gz; bytes=11054 |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-g3 | create | S3 artifact | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/518fa98cb9a241a384678c9aaa7354e2/run-scripts.tar.gz; bytes=11054 |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 9c6da442-ef04-4747-9b3e-61a657842e00; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=c1762380e2e711eb5368450c24be13b3be7f03cd719a94cccf6953199fc5bfa9 |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 005199fc-018e-4488-9003-90695c369376; instance=i-04ed8a43b87df529c; script_sha256=eaa1a1abc1b575e0a2aa29227cd37ba18d90e3058c583665bf024fdaafcabc64 |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-g4 | create with route table | Route table association | rtbassoc-07eda5e66f329488e; table=rtb-02fa22c48e49b08d9; main=True |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-g4 | create with subnet | Default network ACL association | aclassoc-064f923f66e975bc6; acl=acl-07a714c497c823713; subnet=subnet-0cfcd019cc6df656d |
| 2026-11-25T10:48:49+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/5af22121b0464a89b50a9f6461be1590/run-scripts.tar.gz |
| 2026-11-25T10:48:52+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/2cc5f33804fa4a55a475e691a23e5495/run-scripts.tar.gz |
| 2026-11-25T10:48:52+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/518fa98cb9a241a384678c9aaa7354e2/run-scripts.tar.gz |
| 2026-11-25T10:50:24+00:00 | test-nitro-1125-x86 | create on parent | Build and diagnostic files (workflow group) | i-0bb6cdbaf9ea5ce1c; /opt/nitro-hw and Docker cache; downloaded packages, source/kernel archives, partial build layers, logs; removed with encrypted root EBS at teardown |
| 2026-11-25T10:50:24+00:00 | test-nitro-1125-g3 | create on parent | Build and diagnostic files (workflow group) | i-04ed8a43b87df529c; /opt/nitro-hw and Docker cache; downloaded packages, source/kernel archives, partial build layers, logs; removed with encrypted root EBS at teardown |
| 2026-11-25T10:50:24+00:00 | test-nitro-1125-g4 | create on parent | Build and diagnostic files (workflow group) | i-09cd34efb0a74fb57; /opt/nitro-hw and Docker cache; downloaded packages, source/kernel archives, partial build layers, logs; removed with encrypted root EBS at teardown |
| 2026-11-25T10:50:27+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | bf996c76-a799-4eaf-8d76-1552034ef515; instance=i-09cd34efb0a74fb57; script_sha256=dfd526e100b56bbc1b3dd0e7ae4b81efa163dddcb94938da7075a36438b1334e |
| 2026-11-25T10:50:27+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | aa17e6f7-817b-4576-a372-18fa75734af7; instance=i-04ed8a43b87df529c; script_sha256=dfd526e100b56bbc1b3dd0e7ae4b81efa163dddcb94938da7075a36438b1334e |
| 2026-11-25T10:50:27+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 91fa609b-082a-4db8-8d78-45a4439184f0; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=dfd526e100b56bbc1b3dd0e7ae4b81efa163dddcb94938da7075a36438b1334e |
| 2026-11-25T10:52:49+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 681be04e-ddaa-4785-8206-fae0d6210d30; instance=i-04ed8a43b87df529c; script_sha256=59fd8831397dda3eed38f64bea54cf3432d46356d1493835a829e7f69c26bb62 |
| 2026-11-25T10:52:50+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 4a32e758-c58a-494c-9e4f-a87b34933046; instance=i-09cd34efb0a74fb57; script_sha256=59fd8831397dda3eed38f64bea54cf3432d46356d1493835a829e7f69c26bb62 |
| 2026-11-25T10:52:51+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | f44925ce-bc74-43af-bf6c-7c41aaa2be89; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=0a95eb868a05ba1da533bed1348a66bbd068348f2f1899c476915cc7adea017d |
| 2026-11-25T10:53:28+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | e248deeb-3446-4b3c-9f5e-05b493fc5400; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=41299c0f430ecbb4360711d8923a8cfe8c65cf63ced526076caf52ac139e23c1 |
| 2026-11-25T10:53:28+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 8556c198-a2e3-4440-a8b3-db61f18da8f4; instance=i-04ed8a43b87df529c; script_sha256=d13017063fe53c5cee8de07fe4be23963a38a3b86ece10c1d20e222f49f32bc0 |
| 2026-11-25T10:53:28+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 51f85be8-37ee-43a8-b93a-4d788cde3797; instance=i-09cd34efb0a74fb57; script_sha256=d13017063fe53c5cee8de07fe4be23963a38a3b86ece10c1d20e222f49f32bc0 |
| 2026-11-25T10:55:50+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | fe4489c3-327e-4bfa-aced-8c09bbf40970; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=59fd8831397dda3eed38f64bea54cf3432d46356d1493835a829e7f69c26bb62 |
| 2026-11-25T10:55:51+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 0eac2af8-be18-4a82-915a-a984da2ca72f; instance=i-09cd34efb0a74fb57; script_sha256=809efe9e456ec29b95ba08c4505274bd67307908fd48719d4d565d1e627792ff |
| 2026-11-25T10:55:51+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | b6137479-7cc6-4ed3-b06f-c77cff578a66; instance=i-04ed8a43b87df529c; script_sha256=809efe9e456ec29b95ba08c4505274bd67307908fd48719d4d565d1e627792ff |
| 2026-11-25T10:56:33+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 5c42cfee-9b01-4347-b24f-a551b84351e5; instance=i-09cd34efb0a74fb57; script_sha256=f46b9f7632a85af3ea0d2ee445cda73e3daf6167b4614dfa0df8b0c70e90eadb |
| 2026-11-25T10:56:33+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | ecf514cf-0e18-4ff8-b700-fa7464ceb1dd; instance=i-04ed8a43b87df529c; script_sha256=f46b9f7632a85af3ea0d2ee445cda73e3daf6167b4614dfa0df8b0c70e90eadb |
| 2026-11-25T10:57:21+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | bc179fd1-3c13-4d12-ac6d-fab4c1f47c31; instance=i-09cd34efb0a74fb57; script_sha256=3238cb4e7e20572b342d7dd09a68bb7fb20ba7f889dd5d06950f516bdd259333 |
| 2026-11-25T10:57:21+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 6565ac4a-cbe7-447f-80c5-e33c9e5cf5d7; instance=i-04ed8a43b87df529c; script_sha256=3238cb4e7e20572b342d7dd09a68bb7fb20ba7f889dd5d06950f516bdd259333 |
| 2026-11-25T10:58:05+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 9c41b93b-9444-43ee-8921-0cf51bd2207a; instance=i-04ed8a43b87df529c; script_sha256=3a494a003bcba0cc9560df2eb596eac3bb55f4a19fb10f82fdbe7f54bcd4683e |
| 2026-11-25T10:58:05+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | b75a70be-98ed-4fa9-9dd4-71bf542d5d9e; instance=i-09cd34efb0a74fb57; script_sha256=3a494a003bcba0cc9560df2eb596eac3bb55f4a19fb10f82fdbe7f54bcd4683e |
| 2026-11-25T10:58:07+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/3675dd7f06b84910981dc7fd335b97b3/g3-image-metadata.tar.gz |
| 2026-11-25T10:58:08+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f07be197f2cb4926a25629932aefa793/g4-image-metadata.tar.gz |
| 2026-11-25T10:58:08+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 73a9de48-f457-4c84-bb4e-63cd8b8cedfa; instance=i-04ed8a43b87df529c; script_sha256=5037ed76c9552f03b45d6ea4b2fc4460a2fcce9826555ae77886efb74780c21b |
| 2026-11-25T10:58:08+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 8c6fe53d-ff76-4349-a035-f72b8141e0a2; instance=i-09cd34efb0a74fb57; script_sha256=4e10a7aff752c07231cb3bbd7e21a9a201bbfcfa71e2651048ede10b851211aa |
| 2026-11-25T10:58:10+00:00 | test-nitro-1125-g3 | create | S3 evidence | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/3675dd7f06b84910981dc7fd335b97b3/g3-image-metadata.tar.gz |
| 2026-11-25T10:58:10+00:00 | test-nitro-1125-g4 | create | S3 evidence | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f07be197f2cb4926a25629932aefa793/g4-image-metadata.tar.gz |
| 2026-11-25T10:58:11+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/3675dd7f06b84910981dc7fd335b97b3/g3-image-metadata.tar.gz |
| 2026-11-25T10:58:11+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/f07be197f2cb4926a25629932aefa793/g4-image-metadata.tar.gz |
| 2026-11-25T10:58:20+00:00 | test-nitro-1125-g3 | create | Nitro control enclave | i-04ed8a43b87df529c-enc1a21259ac12b555; CID=16; 2 vCPU; 4096 MiB; Flags=NONE; Probe ready 2026-11-25T10:56:39Z |
| 2026-11-25T10:58:20+00:00 | test-nitro-1125-g4 | create | Nitro control enclave | i-09cd34efb0a74fb57-enc1a21259aa2fbb3e; CID=16; 2 vCPU; 4096 MiB; Flags=NONE; Probe ready 2026-11-25T10:56:38Z |
| 2026-11-25T10:58:23+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 88a77699-452d-422b-afcf-a8259e12a2ac; instance=i-04ed8a43b87df529c; script_sha256=89ff4392b92c5fc78ec3f2dbc6022cd7cc925460041f92b7439305a6098ac471 |
| 2026-11-25T10:58:23+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 1281d6c6-c4c8-404c-aade-138a00d39c17; instance=i-09cd34efb0a74fb57; script_sha256=89ff4392b92c5fc78ec3f2dbc6022cd7cc925460041f92b7439305a6098ac471 |
| 2026-11-25T10:58:37+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 83d56877-2e99-436f-a95d-e8c27d870b1f; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=f46b9f7632a85af3ea0d2ee445cda73e3daf6167b4614dfa0df8b0c70e90eadb |
| 2026-11-25T10:58:37+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | e18f31f3-0f4d-4aec-b96b-b000d3784b83; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=3a494a003bcba0cc9560df2eb596eac3bb55f4a19fb10f82fdbe7f54bcd4683e |
| 2026-11-25T10:58:39+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/6274e7a5c7fb426f833a56419d647f26/x86-image-metadata.tar.gz |
| 2026-11-25T10:58:39+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 5064edca-b106-4334-adff-200fdbe621c6; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=86000f251f4359cfb1464c97e1bf026b3f7c45631c024743e453d26a27dbe7b3 |
| 2026-11-25T10:58:42+00:00 | test-nitro-1125-x86 | create | S3 evidence | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/6274e7a5c7fb426f833a56419d647f26/x86-image-metadata.tar.gz |
| 2026-11-25T10:58:43+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/6274e7a5c7fb426f833a56419d647f26/x86-image-metadata.tar.gz |
| 2026-11-25T10:59:06+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | e7befc81-34e5-4c37-9184-5f8587a26d7d; instance=i-04ed8a43b87df529c; script_sha256=2725b74530e7a122ce979b60f0d901719947ed63cf936432081c240c726e1e7c |
| 2026-11-25T10:59:09+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | c4768b3f-2ac0-4b15-b70f-a1d9e15f8db5; instance=i-09cd34efb0a74fb57; script_sha256=2725b74530e7a122ce979b60f0d901719947ed63cf936432081c240c726e1e7c |
| 2026-11-25T11:00:26+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 44e9b6be-ed54-43a1-9e63-b5fa643842e5; instance=i-09cd34efb0a74fb57; script_sha256=6908fddeeabbc89bd8c54cad123bfe018795a34d2ab3ccbeefb687d246bebbd2 |
| 2026-11-25T11:00:26+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | c1b4f3da-f377-45e4-988e-400f78e9d03c; instance=i-04ed8a43b87df529c; script_sha256=6908fddeeabbc89bd8c54cad123bfe018795a34d2ab3ccbeefb687d246bebbd2 |
| 2026-11-25T11:01:32+00:00 | test-nitro-1125-x86 | plan rejected; not applied | Terraform KMS plan | EIP refresh changed computed public-IP flag and proposed replacing live parent; no mutation; see key-plan-rejected.json |
| 2026-11-25T11:01:33+00:00 | test-nitro-1125-g3 | plan rejected; not applied | Terraform KMS plan | EIP refresh changed computed public-IP flag and proposed replacing live parent; no mutation; see key-plan-rejected.json |
| 2026-11-25T11:01:34+00:00 | test-nitro-1125-g4 | plan rejected; not applied | Terraform KMS plan | EIP refresh changed computed public-IP flag and proposed replacing live parent; no mutation; see key-plan-rejected.json |
| 2026-11-25T11:01:35+00:00 | test-nitro-1125-g3 | delete verified | Nitro control enclave | i-04ed8a43b87df529c-enc1a21259ac12b555; SIGINT; forwarder exit=0; describe-enclaves=[] |
| 2026-11-25T11:01:35+00:00 | test-nitro-1125-g3 | create | Nitro custom enclave | i-04ed8a43b87df529c-enc1a2125bfef8d005; Linux 6.12.119; CID=16; 2 vCPU; 4096 MiB; Flags=NONE; Probe ready; evidence=specs/research/nitro-hardware/2026-11-25/g3/first-custom-observation.json |
| 2026-11-25T11:01:35+00:00 | test-nitro-1125-g4 | delete verified | Nitro control enclave | i-09cd34efb0a74fb57-enc1a21259aa2fbb3e; SIGINT; forwarder exit=0; describe-enclaves=[] |
| 2026-11-25T11:01:35+00:00 | test-nitro-1125-g4 | create | Nitro custom enclave | i-09cd34efb0a74fb57-enc1a2125c0a1603b4; Linux 6.12.119; CID=16; 2 vCPU; 4096 MiB; Flags=NONE; Probe ready; evidence=specs/research/nitro-hardware/2026-11-25/g4/first-custom-observation.json |
| 2026-11-25T11:02:12+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | c4cfea80-8c1b-4653-9808-689f315f718d; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=2725b74530e7a122ce979b60f0d901719947ed63cf936432081c240c726e1e7c |
| 2026-11-25T11:03:08+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 2072f321-c842-4ff4-9013-3df9ff1a0e33; instance=i-04ed8a43b87df529c; script_sha256=cac077afe1739353725f9e7db9998889ab01dea66ce521179ac989692303a6ac |
| 2026-11-25T11:03:08+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 64e53fd3-54c6-4922-9135-976f96b9152e; instance=i-09cd34efb0a74fb57; script_sha256=cac077afe1739353725f9e7db9998889ab01dea66ce521179ac989692303a6ac |
| 2026-11-25T11:06:44+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=key.tfplan |
| 2026-11-25T11:06:58+00:00 | nitro-hardware | create | module.release[0].aws_kms_key.bundle | 5d39bac3-7bb1-4d5d-9235-f2aa6ac722e6 |
| 2026-11-25T11:07:00+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=20 |
| 2026-11-25T11:07:16+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=key.tfplan |
| 2026-11-25T11:07:18+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 7eac3bb8-01f2-4235-90b7-d31c245a9cab; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=4f2211f7bd1b1b2665587407ce73d01d808a43d461fb8a93a8ebc328e9ab15ef |
| 2026-11-25T11:07:30+00:00 | nitro-hardware | create | module.release[0].aws_kms_key.bundle | 5a0cfe60-dbc9-49bf-bbd1-3365908c011f |
| 2026-11-25T11:07:32+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=20 |
| 2026-11-25T11:08:20+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=key.tfplan |
| 2026-11-25T11:08:21+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | e17d3c42-1296-43e3-91ec-ac176fdc37f8; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=baa56b3f6545085930277906688b14db4c469062e13c204a4da42fd6f0ef0fa2 |
| 2026-11-25T11:08:34+00:00 | nitro-hardware | create | module.release[0].aws_kms_key.bundle | 347ba783-ece8-4519-879e-c45db2f38b2c |
| 2026-11-25T11:08:36+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=20 |
| 2026-11-25T11:09:59+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5fd47e45d0874c0b982954bbc7b7c8c5/g3-comparison-inputs.tar.gz |
| 2026-11-25T11:09:59+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/92a3a2e22e6d4fa9b6266fd3b2eea063/x86-comparison-inputs.tar.gz |
| 2026-11-25T11:09:59+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/a637b908fc8b4b7fbb77ed5588d94ac9/g4-comparison-inputs.tar.gz |
| 2026-11-25T11:10:00+00:00 | test-nitro-1125-g3 | create | S3 artifact | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5fd47e45d0874c0b982954bbc7b7c8c5/g3-comparison-inputs.tar.gz; bytes=7740 |
| 2026-11-25T11:10:00+00:00 | test-nitro-1125-x86 | create | S3 artifact | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/92a3a2e22e6d4fa9b6266fd3b2eea063/x86-comparison-inputs.tar.gz; bytes=7732 |
| 2026-11-25T11:10:00+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 5d03e0f3-31bf-4c99-8e34-c9b926e2c966; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=d6542da3e0315871b4c6c78cd0c8144c3b2dde1b0e8a4c6a5ad9040ebb1c87f1 |
| 2026-11-25T11:10:00+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 33010638-675d-42c1-9fe9-adf36352896f; instance=i-04ed8a43b87df529c; script_sha256=e4fa8218d8886f06a5fc1c3825f59a8752deb01c2a62802dcfcb5d101d6876c6 |
| 2026-11-25T11:10:03+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/5fd47e45d0874c0b982954bbc7b7c8c5/g3-comparison-inputs.tar.gz |
| 2026-11-25T11:10:03+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | d549c260-b454-4145-ac0e-f95a800c5195; instance=i-04ed8a43b87df529c; script_sha256=427e4bf65ffe522fedea945b2a8bdccb711db856a598a4f89dcc523e11aad631 |
| 2026-11-25T11:10:10+00:00 | test-nitro-1125-g4 | create | S3 artifact | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/a637b908fc8b4b7fbb77ed5588d94ac9/g4-comparison-inputs.tar.gz; bytes=7727 |
| 2026-11-25T11:10:10+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 01149271-79be-401b-8a65-b58f9a520fd5; instance=i-09cd34efb0a74fb57; script_sha256=7534044ec2d38b44e31a950167c34b6821e566a9d3b213daf2a05efa299c7688 |
| 2026-11-25T11:10:13+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/a637b908fc8b4b7fbb77ed5588d94ac9/g4-comparison-inputs.tar.gz |
| 2026-11-25T11:10:13+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | e175e640-103c-4dd5-a651-df11af609216; instance=i-09cd34efb0a74fb57; script_sha256=427e4bf65ffe522fedea945b2a8bdccb711db856a598a4f89dcc523e11aad631 |
| 2026-11-25T11:10:13+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/92a3a2e22e6d4fa9b6266fd3b2eea063/x86-comparison-inputs.tar.gz |
| 2026-11-25T11:10:14+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 29e63591-b32f-48d5-a0a0-bed13fefd3ff; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=427e4bf65ffe522fedea945b2a8bdccb711db856a598a4f89dcc523e11aad631 |
| 2026-11-25T11:10:52+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | ba723a54-da33-4340-af34-abfe3b04cf7b; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=224cc79d2ea8d07f707ee8a31341066f81bde78eafa945b7d4458addd2993cc3 |
| 2026-11-25T11:10:52+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | a50fccff-81e0-4cbd-9731-177727ddc4b4; instance=i-09cd34efb0a74fb57; script_sha256=224cc79d2ea8d07f707ee8a31341066f81bde78eafa945b7d4458addd2993cc3 |
| 2026-11-25T11:10:52+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | c55ef9ca-ef77-43f2-b547-ebc9997bb7ef; instance=i-04ed8a43b87df529c; script_sha256=224cc79d2ea8d07f707ee8a31341066f81bde78eafa945b7d4458addd2993cc3 |
| 2026-11-25T11:11:16+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | f35fbf33-56e4-49a9-9c25-b00119cf9170; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=5efd7e09240b7253afc77c6326afc7c205dc6290fb1c27e5b81bf1b311bec5eb |
| 2026-11-25T11:11:16+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | d437da68-3b95-4b3a-b550-dc35cb65536a; instance=i-04ed8a43b87df529c; script_sha256=5efd7e09240b7253afc77c6326afc7c205dc6290fb1c27e5b81bf1b311bec5eb |
| 2026-11-25T11:11:16+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | f67911f1-5223-48f7-9fb6-30aff511ee8d; instance=i-09cd34efb0a74fb57; script_sha256=5efd7e09240b7253afc77c6326afc7c205dc6290fb1c27e5b81bf1b311bec5eb |
| 2026-11-25T11:11:59+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 28a49d46-5b97-431a-a158-d5e021523bec; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=1b62962730261e9fd14f50215724a56f6015e4e9dc984603fb916002810751a6 |
| 2026-11-25T11:11:59+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 779af94d-d329-4c2a-87c7-55629339a78d; instance=i-04ed8a43b87df529c; script_sha256=1b62962730261e9fd14f50215724a56f6015e4e9dc984603fb916002810751a6 |
| 2026-11-25T11:11:59+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | bec96ca2-6777-441c-8407-fc1cb6ffa750; instance=i-09cd34efb0a74fb57; script_sha256=1b62962730261e9fd14f50215724a56f6015e4e9dc984603fb916002810751a6 |
| 2026-11-25T11:13:21+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | cbb1a87d-b002-46df-b2b5-fb6a54e9fbab; instance=i-09cd34efb0a74fb57; script_sha256=236f138b0a74e7e618500396f0fcbb9c66ee41e76169a3992283cb28fca7c54b |
| 2026-11-25T11:13:21+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | 17d12b2b-64db-473d-be1d-23fc6f793f86; instance=i-04ed8a43b87df529c; script_sha256=236f138b0a74e7e618500396f0fcbb9c66ee41e76169a3992283cb28fca7c54b |
| 2026-11-25T11:13:21+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | 42c353d8-2d37-498d-a003-698fcc36c11a; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=236f138b0a74e7e618500396f0fcbb9c66ee41e76169a3992283cb28fca7c54b |
| 2026-11-25T11:14:09+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 0c3d0bb9-4e92-49d2-b35c-6f2c306e4ced; instance=i-09cd34efb0a74fb57; script_sha256=022c1f911b11db198db718784f4754149776b72f3bc5d3c5ad600f7f3b4b2228 |
| 2026-11-25T11:14:12+00:00 | test-nitro-1125-g4 | transfer attempt | S3 object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/42f6ac5964054344a8ca06f31ad7e4d3/g4-evidence-final.tar.gz |
| 2026-11-25T11:14:12+00:00 | test-nitro-1125-g4 | execute | SSM Run Command | 5d4ef9b2-27a7-4577-8f51-543888a34bc3; instance=i-09cd34efb0a74fb57; script_sha256=152c434a2aa42fac4b6578ea9f33b0db44aa7be3cdc675bfb6e31d9ccf800e7a |
| 2026-11-25T11:14:14+00:00 | test-nitro-1125-g4 | create | S3 evidence | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/42f6ac5964054344a8ca06f31ad7e4d3/g4-evidence-final.tar.gz |
| 2026-11-25T11:14:15+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | f0518066-39c4-45e1-b7e9-e9f9ee7bc3cb; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=022c1f911b11db198db718784f4754149776b72f3bc5d3c5ad600f7f3b4b2228 |
| 2026-11-25T11:14:15+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | da7155da-840f-48b9-86c3-bf0843ed1890; instance=i-04ed8a43b87df529c; script_sha256=022c1f911b11db198db718784f4754149776b72f3bc5d3c5ad600f7f3b4b2228 |
| 2026-11-25T11:14:16+00:00 | test-nitro-1125-g4 | delete verified | S3 transfer object | s3://test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d/hardware/42f6ac5964054344a8ca06f31ad7e4d3/g4-evidence-final.tar.gz |
| 2026-11-25T11:14:17+00:00 | test-nitro-1125-x86 | transfer attempt | S3 object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/06b70a84191b4df0b5a73049b7a9ca6d/x86-evidence-final.tar.gz |
| 2026-11-25T11:14:17+00:00 | test-nitro-1125-g3 | transfer attempt | S3 object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/25bebb3302fc478ba7c823e932637d21/g3-evidence-final.tar.gz |
| 2026-11-25T11:14:18+00:00 | test-nitro-1125-x86 | execute | SSM Run Command | c3c4eed5-3fe4-402a-876c-fc611677a261; instance=i-0bb6cdbaf9ea5ce1c; script_sha256=2af736d6b64121c293faca6d18e63b30d861bf63bc1bb65d56b5cdba7ba48132 |
| 2026-11-25T11:14:18+00:00 | test-nitro-1125-g3 | execute | SSM Run Command | c74ae72a-e896-40f5-8e13-712b2f799a17; instance=i-04ed8a43b87df529c; script_sha256=272e4441813cedfcb3daa95d0562690916162296dd92efad9cf53082291e2926 |
| 2026-11-25T11:14:20+00:00 | test-nitro-1125-x86 | create | S3 evidence | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/06b70a84191b4df0b5a73049b7a9ca6d/x86-evidence-final.tar.gz |
| 2026-11-25T11:14:20+00:00 | test-nitro-1125-g3 | create | S3 evidence | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/25bebb3302fc478ba7c823e932637d21/g3-evidence-final.tar.gz |
| 2026-11-25T11:14:22+00:00 | test-nitro-1125-g3 | delete verified | S3 transfer object | s3://test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099/hardware/25bebb3302fc478ba7c823e932637d21/g3-evidence-final.tar.gz |
| 2026-11-25T11:14:22+00:00 | test-nitro-1125-x86 | delete verified | S3 transfer object | s3://test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1/hardware/06b70a84191b4df0b5a73049b7a9ca6d/x86-evidence-final.tar.gz |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | create | Nitro changed-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a21268a5b3ff8f; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/changed-1/enclaves.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | delete verified | Nitro changed-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a21268a5b3ff8f; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/changed-1/shutdown.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | create | Nitro control-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a2125b905dd84d; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/control-1/enclaves.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | delete verified | Nitro control-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a2125b905dd84d; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/control-1/shutdown.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | create | Nitro control-2 enclave | i-0bb6cdbaf9ea5ce1c-enc1a212692aff83df; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/control-2/enclaves.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | delete verified | Nitro control-2 enclave | i-0bb6cdbaf9ea5ce1c-enc1a212692aff83df; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/control-2/shutdown.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | create | Nitro custom-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a2125ed6b1c742; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/custom-1/enclaves.json |
| 2026-11-25T11:16:20+00:00 | test-nitro-1125-x86 | delete verified | Nitro custom-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a2125ed6b1c742; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/custom-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-x86 | create | Nitro custom-2 enclave | i-0bb6cdbaf9ea5ce1c-enc1a212685cfad1cd; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/custom-2/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-x86 | delete verified | Nitro custom-2 enclave | i-0bb6cdbaf9ea5ce1c-enc1a212685cfad1cd; signal=kill; forwarder exit=-9; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/custom-2/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-x86 | create | Nitro debug-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a21268cb0acf02; flags=DEBUG_MODE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/debug-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-x86 | delete verified | Nitro debug-1 enclave | i-0bb6cdbaf9ea5ce1c-enc1a21268cb0acf02; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/x86/evidence/debug-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-x86 | retained service history | SSM Run Command audit records | Command IDs above; AWS retains command history up to 30 days (through 2026-12-25); existing account audit history left intact; no new logging infrastructure; https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands.html |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | create | Nitro changed-1 enclave | i-04ed8a43b87df529c-enc1a212689a91bc71; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/changed-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro changed-1 enclave | i-04ed8a43b87df529c-enc1a212689a91bc71; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/changed-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | create | Nitro control-2 enclave | i-04ed8a43b87df529c-enc1a212692853bb05; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/control-2/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro control-2 enclave | i-04ed8a43b87df529c-enc1a212692853bb05; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/control-2/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro custom-1 enclave | i-04ed8a43b87df529c-enc1a2125bfef8d005; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/custom-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | create | Nitro custom-2 enclave | i-04ed8a43b87df529c-enc1a21268599a46fe; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/custom-2/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro custom-2 enclave | i-04ed8a43b87df529c-enc1a21268599a46fe; signal=kill; forwarder exit=-9; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/custom-2/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | create | Nitro debug-1 enclave | i-04ed8a43b87df529c-enc1a21268b6e5ac21; flags=DEBUG_MODE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/debug-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro debug-1 enclave | i-04ed8a43b87df529c-enc1a21268b6e5ac21; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/debug-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | create | Nitro offset-zero-1 enclave | i-04ed8a43b87df529c-enc1a212690db8dd3a; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/offset-zero-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | delete verified | Nitro offset-zero-1 enclave | i-04ed8a43b87df529c-enc1a212690db8dd3a; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g3/evidence/offset-zero-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g3 | retained service history | SSM Run Command audit records | Command IDs above; AWS retains command history up to 30 days (through 2026-12-25); existing account audit history left intact; no new logging infrastructure; https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands.html |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | create | Nitro changed-1 enclave | i-09cd34efb0a74fb57-enc1a2126896d31f00; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/changed-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro changed-1 enclave | i-09cd34efb0a74fb57-enc1a2126896d31f00; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/changed-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | create | Nitro control-2 enclave | i-09cd34efb0a74fb57-enc1a212691748aa23; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/control-2/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro control-2 enclave | i-09cd34efb0a74fb57-enc1a212691748aa23; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/control-2/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro custom-1 enclave | i-09cd34efb0a74fb57-enc1a2125c0a1603b4; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/custom-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | create | Nitro custom-2 enclave | i-09cd34efb0a74fb57-enc1a2126859f11243; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/custom-2/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro custom-2 enclave | i-09cd34efb0a74fb57-enc1a2126859f11243; signal=kill; forwarder exit=-9; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/custom-2/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | create | Nitro debug-1 enclave | i-09cd34efb0a74fb57-enc1a21268ae661734; flags=DEBUG_MODE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/debug-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro debug-1 enclave | i-09cd34efb0a74fb57-enc1a21268ae661734; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/debug-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | create | Nitro offset-zero-1 enclave | i-09cd34efb0a74fb57-enc1a2126900d95be2; flags=NONE; CID=16; 2 vCPU; 4096 MiB; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/offset-zero-1/enclaves.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | delete verified | Nitro offset-zero-1 enclave | i-09cd34efb0a74fb57-enc1a2126900d95be2; signal=stop; forwarder exit=0; describe-enclaves=[]; evidence=specs/research/nitro-hardware/2026-11-25/g4/evidence/offset-zero-1/shutdown.json |
| 2026-11-25T11:16:21+00:00 | test-nitro-1125-g4 | retained service history | SSM Run Command audit records | Command IDs above; AWS retains command history up to 30 days (through 2026-12-25); existing account audit history left intact; no new logging infrastructure; https://docs.aws.amazon.com/systems-manager/latest/userguide/running-commands.html |
| 2026-11-25T11:16:35+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=destroy.tfplan |
| 2026-11-25T11:16:39+00:00 | nitro-hardware | delete | module.release[0].aws_kms_key.bundle | 5d39bac3-7bb1-4d5d-9235-f2aa6ac722e6 |
| 2026-11-25T11:16:39+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:40+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:40+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:40+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:40+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:40+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:16:41+00:00 | nitro-hardware | delete | aws_eip.parent | eipalloc-0a9e8334a678c3274 |
| 2026-11-25T11:16:42+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket.transfer | test-nitro-1125-x86-ansible-960ada67c0013ec779124a7be1 |
| 2026-11-25T11:17:11+00:00 | nitro-hardware | delete | aws_instance.parent | i-0bb6cdbaf9ea5ce1c |
| 2026-11-25T11:17:11+00:00 | nitro-hardware | delete with parent | aws_instance.parent: root EBS volume | vol-08c76508daaa50e83 |
| 2026-11-25T11:17:11+00:00 | nitro-hardware | delete with parent | aws_instance.parent: primary network interface | eni-00b3425aa0e2ca3e9 |
| 2026-11-25T11:17:12+00:00 | nitro-hardware | delete | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0b4c0135b98b95efe |
| 2026-11-25T11:17:12+00:00 | nitro-hardware | delete | aws_iam_role_policy.ssm | test-nitro-1125-x86-parent:ssm-transport |
| 2026-11-25T11:17:12+00:00 | nitro-hardware | delete | aws_iam_instance_profile.parent | test-nitro-1125-x86-parent |
| 2026-11-25T11:17:13+00:00 | nitro-hardware | delete | module.network.aws_route.internet | r-rtb-0bf6f6a686db0f2641080289494 |
| 2026-11-25T11:17:13+00:00 | nitro-hardware | delete | aws_security_group.parent | sg-0e7da02634692b928 |
| 2026-11-25T11:17:13+00:00 | nitro-hardware | delete | module.network.aws_subnet.test["us-east-2a"] | subnet-0459e46653d5f791c |
| 2026-11-25T11:17:13+00:00 | nitro-hardware | delete | aws_iam_role.parent | test-nitro-1125-x86-parent |
| 2026-11-25T11:17:13+00:00 | nitro-hardware | delete | module.network.aws_internet_gateway.test | igw-068e45a85e235c23b |
| 2026-11-25T11:17:14+00:00 | nitro-hardware | delete | module.network.aws_route_table.test | rtb-0bf6f6a686db0f264 |
| 2026-11-25T11:17:14+00:00 | nitro-hardware | delete | module.network.aws_vpc.test | vpc-024c2dc90d9d97b36 |
| 2026-11-25T11:17:14+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_network_acl_id | acl-052f8d05dc12f712e |
| 2026-11-25T11:17:14+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_route_table_id | rtb-071fc2e2c8dcbd37b |
| 2026-11-25T11:17:14+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_security_group_id | sg-02236267d6009a9a4 |
| 2026-11-25T11:17:16+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-25T11:17:31+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=destroy.tfplan |
| 2026-11-25T11:17:34+00:00 | nitro-hardware | delete | module.release[0].aws_kms_key.bundle | 5a0cfe60-dbc9-49bf-bbd1-3365908c011f |
| 2026-11-25T11:17:34+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:35+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:35+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:35+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:36+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:36+00:00 | nitro-hardware | delete | aws_eip.parent | eipalloc-0a645d54f01db1200 |
| 2026-11-25T11:17:36+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:38+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket.transfer | test-nitro-1125-g3-ansible-0126faca0d2e2ae1199d472099 |
| 2026-11-25T11:17:42+00:00 | test-nitro-1125-x86 | cleanup verified | AWS resources and dependent artifacts | 21 direct checks; evidence=specs/research/nitro-hardware/2026-11-25/x86/cleanup.json; host images, archives and temporary runtime files removed with root EBS |
| 2026-11-25T11:17:42+00:00 | test-nitro-1125-x86 | retained until 2026-12-02 07:16:40.625000-04:00 | Test KMS key | arn:aws:kms:us-east-2:304817156294:key/5d39bac3-7bb1-4d5d-9235-f2aa6ac722e6; PendingDeletion; mandatory seven-day waiting period |
| 2026-11-25T11:17:56+00:00 | nitro-hardware | delete | aws_instance.parent | i-04ed8a43b87df529c |
| 2026-11-25T11:17:56+00:00 | nitro-hardware | delete with parent | aws_instance.parent: root EBS volume | vol-0556df2d7ab251edb |
| 2026-11-25T11:17:56+00:00 | nitro-hardware | delete with parent | aws_instance.parent: primary network interface | eni-022f864c4836bdf1f |
| 2026-11-25T11:17:57+00:00 | nitro-hardware | delete | aws_iam_role_policy.ssm | test-nitro-1125-g3-parent:ssm-transport |
| 2026-11-25T11:17:57+00:00 | nitro-hardware | delete | aws_iam_instance_profile.parent | test-nitro-1125-g3-parent |
| 2026-11-25T11:17:57+00:00 | nitro-hardware | delete | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0d394fa6f3757f859 |
| 2026-11-25T11:17:57+00:00 | nitro-hardware | delete | module.network.aws_route.internet | r-rtb-07aab96c8fc5b3fc31080289494 |
| 2026-11-25T11:17:58+00:00 | nitro-hardware | delete | aws_iam_role.parent | test-nitro-1125-g3-parent |
| 2026-11-25T11:17:58+00:00 | nitro-hardware | delete | aws_security_group.parent | sg-053d0225aff77eddf |
| 2026-11-25T11:17:58+00:00 | nitro-hardware | delete | module.network.aws_subnet.test["us-east-2a"] | subnet-0c290c98492c222ac |
| 2026-11-25T11:17:58+00:00 | nitro-hardware | delete | module.network.aws_internet_gateway.test | igw-0661bb56bf05043be |
| 2026-11-25T11:17:58+00:00 | nitro-hardware | delete | module.network.aws_route_table.test | rtb-07aab96c8fc5b3fc3 |
| 2026-11-25T11:17:59+00:00 | nitro-hardware | delete | module.network.aws_vpc.test | vpc-0ea471e378593dc77 |
| 2026-11-25T11:17:59+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_network_acl_id | acl-09bf95cfd9e49c16d |
| 2026-11-25T11:17:59+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_route_table_id | rtb-08d4eebde499dd223 |
| 2026-11-25T11:17:59+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_security_group_id | sg-0b14b8eac85d7a425 |
| 2026-11-25T11:18:01+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-25T11:18:25+00:00 | nitro-hardware | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=destroy.tfplan |
| 2026-11-25T11:18:29+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_server_side_encryption_configuration.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:29+00:00 | nitro-hardware | delete | module.release[0].aws_kms_key.bundle | 347ba783-ece8-4519-879e-c45db2f38b2c |
| 2026-11-25T11:18:29+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:29+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_policy.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:30+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:30+00:00 | nitro-hardware | delete | aws_eip.parent | eipalloc-087694877e8961dc0 |
| 2026-11-25T11:18:30+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:30+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket_versioning.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:31+00:00 | nitro-hardware | delete | module.network.aws_s3_bucket.transfer | test-nitro-1125-g4-ansible-d2d379aae4c3740939ff4d1c3d |
| 2026-11-25T11:18:36+00:00 | test-nitro-1125-g3 | cleanup verified | AWS resources and dependent artifacts | 21 direct checks; evidence=specs/research/nitro-hardware/2026-11-25/g3/cleanup.json; host images, archives and temporary runtime files removed with root EBS |
| 2026-11-25T11:18:36+00:00 | test-nitro-1125-g3 | retained until 2026-12-02 07:17:35.701000-04:00 | Test KMS key | arn:aws:kms:us-east-2:304817156294:key/5a0cfe60-dbc9-49bf-bbd1-3365908c011f; PendingDeletion; mandatory seven-day waiting period |
| 2026-11-25T11:19:01+00:00 | nitro-hardware | delete | aws_instance.parent | i-09cd34efb0a74fb57 |
| 2026-11-25T11:19:01+00:00 | nitro-hardware | delete with parent | aws_instance.parent: root EBS volume | vol-0cdb963874fb902ce |
| 2026-11-25T11:19:01+00:00 | nitro-hardware | delete with parent | aws_instance.parent: primary network interface | eni-0a510aec698ac5c6c |
| 2026-11-25T11:19:01+00:00 | nitro-hardware | delete | aws_iam_role_policy.ssm | test-nitro-1125-g4-parent:ssm-transport |
| 2026-11-25T11:19:01+00:00 | nitro-hardware | delete | module.network.aws_route_table_association.test["us-east-2a"] | rtbassoc-0f36b857b3799e407 |
| 2026-11-25T11:19:02+00:00 | nitro-hardware | delete | aws_iam_instance_profile.parent | test-nitro-1125-g4-parent |
| 2026-11-25T11:19:02+00:00 | nitro-hardware | delete | module.network.aws_route.internet | r-rtb-019714d311e1f3fe11080289494 |
| 2026-11-25T11:19:02+00:00 | nitro-hardware | delete | aws_security_group.parent | sg-055a97b46ea50c95a |
| 2026-11-25T11:19:02+00:00 | nitro-hardware | delete | module.network.aws_subnet.test["us-east-2a"] | subnet-0cfcd019cc6df656d |
| 2026-11-25T11:19:02+00:00 | nitro-hardware | delete | aws_iam_role.parent | test-nitro-1125-g4-parent |
| 2026-11-25T11:19:03+00:00 | nitro-hardware | delete | module.network.aws_internet_gateway.test | igw-0b0a5cf2edd96300a |
| 2026-11-25T11:19:03+00:00 | nitro-hardware | delete | module.network.aws_route_table.test | rtb-019714d311e1f3fe1 |
| 2026-11-25T11:19:04+00:00 | nitro-hardware | delete | module.network.aws_vpc.test | vpc-0eb2f0afb087b5f16 |
| 2026-11-25T11:19:04+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_network_acl_id | acl-07a714c497c823713 |
| 2026-11-25T11:19:04+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_route_table_id | rtb-02fa22c48e49b08d9 |
| 2026-11-25T11:19:04+00:00 | nitro-hardware | delete with parent | module.network.aws_vpc.test: default_security_group_id | sg-04e4b5be6620d58c8 |
| 2026-11-25T11:19:05+00:00 | nitro-hardware | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-25T11:20:13+00:00 | test-nitro-1125-g4 | cleanup verified | AWS resources and dependent artifacts | 21 direct checks; evidence=specs/research/nitro-hardware/2026-11-25/g4/cleanup.json; host images, archives and temporary runtime files removed with root EBS |
| 2026-11-25T11:20:13+00:00 | test-nitro-1125-g4 | retained until 2026-12-02 07:18:30.085000-04:00 | Test KMS key | arn:aws:kms:us-east-2:304817156294:key/347ba783-ece8-4519-879e-c45db2f38b2c; PendingDeletion; mandatory seven-day waiting period |
