# Cloud resource lifecycle log

Append entries; never delete creation entries when resources are removed. Record every live
creation, update and deletion, including partial Terraform runs and artifacts published outside
Terraform. Commit this log after each provisioning or cleanup operation, before continuing.
Terraform state is not a substitute for this log. Never include credentials, bundles or tokens.

The current test target is `lodestar-stage`, account `304817156294`, region `us-east-2`.
No cloud resources had been created when this log was introduced. Local Docker fixtures and
read-only AWS queries are not cloud resource creation.

Use `log-terraform.py` with a saved apply or destroy plan. It appends Terraform completion events
as they arrive, including before a later failure, and records implicit EC2/VPC companion resources
from state. Record image publication and any manual AWS changes here as well. A failed operation
requires reconciling its partial state before cleanup. Keep this file after every resource is gone.

| UTC time | Deployment | Action | Resource | AWS ID / details |
| --- | --- | --- | --- | --- |
| 2026-11-24T05:55:42+00:00 | single-file-signer | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=test.tfplan |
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
| 2026-11-24T06:10:42+00:00 | single-file-signer | publish | ECR image | 304817156294.dkr.ecr.us-east-2.amazonaws.com/test-file-20261124-signer@sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c; source=70589d27ad9e396a071f50728af32c9f1cf6c0bb |
| 2026-11-24T06:29:51+00:00 | single-file-signer | implicit creation discovered | AWS-managed EBS KMS key | arn:aws:kms:us-east-2:304817156294:key/abed1eb2-0ea6-4692-b383-c5d7d30326bc; AWS CreationDate=2026-11-24T05:55:47.783Z; created automatically with encrypted EBS; not customer-deletable |
| 2026-11-24T06:29:51+00:00 | single-file-signer | implicit creation discovered | AWS-managed EBS KMS alias | arn:aws:kms:us-east-2:304817156294:alias/aws/ebs; AWS CreationDate=2026-11-24T05:55:47.875Z; retained with AWS-managed key |
| 2026-11-24T06:46:27+00:00 | single-file-signer | transient object uploads | Ansible SSM transfer objects (workflow group) | s3://test-file-20261124-ansible-8903b68faa9844a5b601f7ba37/i-03645c3ec57b38ae0/; bootstrap, deploy and lifecycle playbooks; plugin deletes completed transfers; final bucket cleanup pending; individual transient object keys not retained |
| 2026-11-24T06:54:40+00:00 | single-file-signer | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=destroy.tfplan |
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
| 2026-11-24T06:57:12+00:00 | single-file-signer | delete with repository | ECR image | 304817156294.dkr.ecr.us-east-2.amazonaws.com/test-file-20261124-signer@sha256:8ad1d74437f14c6c8a560ef2ffea68b908470c8a2f705381db4f162acbe3f96c; repository absence verified via ECR |
| 2026-11-24T06:57:12+00:00 | single-file-signer | all remaining objects removed with bucket | Ansible SSM transfer objects (workflow group) | s3://test-file-20261124-ansible-8903b68faa9844a5b601f7ba37/i-03645c3ec57b38ae0/; bucket absence verified via S3 |
| 2026-11-24T06:57:12+00:00 | single-file-signer | cleanup verified | AWS resources and Terraform state | instance terminated; disks, EIP, ENI, VPC, SGs, subnet, route tables, ACLs, IGW, ECR repository, S3 bucket, IAM role and profile absent; Terraform managed resources=0; evidence=packages/remote-signer/test/sim/results/2026-11-24-single-file-signer/cleanup.json |
| 2026-11-24T06:57:12+00:00 | single-file-signer | retained by AWS | AWS-managed EBS KMS key and alias | abed1eb2-0ea6-4692-b383-c5d7d30326bc; alias/aws/ebs; AWS-managed keys cannot be deleted by customers; original creation entries preserved |
| 2026-11-26T03:55:10+00:00 | terraform-state | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=bootstrap.tfplan |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket_ownership_controls.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:16+00:00 | terraform-state | create | aws_s3_bucket_public_access_block.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:17+00:00 | terraform-state | create | aws_s3_bucket_server_side_encryption_configuration.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:17+00:00 | terraform-state | create | aws_s3_bucket_policy.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:18+00:00 | terraform-state | create | aws_s3_bucket_versioning.state | hav-terraform-state-304817156294-us-east-2 |
| 2026-11-26T03:55:19+00:00 | terraform-state | end | Terraform saved plan | exit=0; managed resources remaining=6 |
| 2026-11-26T03:57:57+00:00 | terraform-state | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate; version=2MasqN3p4QijFWTo4rKfU9LkzNB5tGda |
| 2026-11-26T03:57:57+00:00 | terraform-state | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=v_fnjESNTEWg9UZzHPoyeP4M7e1E1eGF |
| 2026-11-26T03:57:57+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=_v0jGwtiURfDV1BiypbjlZGgaTymjOV7 |
| 2026-11-26T03:58:21+00:00 | terraform-state | migration verified; retained | S3 remote state | bootstrap/terraform-state.tfstate; all 6 resource records and outputs match protected backup; backend assigned new lineage=9054d024-3318-7951-7aa8-b587c14b5cf5, serial=1; previous local lineage=2a8cf828-b919-7c9a-26ff-669dd34f6da2, serial=7; persistent foundation retained |
| 2026-11-26T04:00:32+00:00 | terraform-state | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=lsU_nqB_zwM5ErqthjnahEC7zw8fQ9DM |
| 2026-11-26T04:00:32+00:00 | terraform-state | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=1kd63h.Hw632fXGVnMgI6IbKlaFYAofW |
| 2026-11-26T04:00:32+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=GosPnvdY5Cerq9oAaGXu15s2767sM9mo |
| 2026-11-26T04:00:32+00:00 | terraform-state | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/bootstrap/terraform-state.tfstate.tflock; version=mxjBOlr3JUFR1DjTpLNRiTmMXdHRxJTl |
| 2026-11-26T04:14:27+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=qCLCjWi23YldkdqJr.RFu_YUBFlJA_1R |
| 2026-11-26T04:14:27+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=vOT05PxVkYn9CVODyG5ShnxyYC9OmPbs |
| 2026-11-26T04:15:14+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=test.tfplan |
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
| 2026-11-26T04:15:24+00:00 | ha-dynamodb-signer | create | aws_lb_target_group.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566 |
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
| 2026-11-26T04:15:29+00:00 | ha-dynamodb-signer | create implicitly by AWS | AWS-managed DynamoDB KMS key | arn:aws:kms:us-east-2:304817156294:key/b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; first alias lookup initialized key at 2026-11-26T04:15:06.334Z; retained, not customer-deletable |
| 2026-11-26T04:15:30+00:00 | ha-dynamodb-signer | create implicitly by AWS | AWS-managed DynamoDB KMS alias | arn:aws:kms:us-east-2:304817156294:alias/aws/dynamodb; retained with AWS-managed key |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_iam_instance_profile.host | test-ha-20261126-b-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_iam_instance_profile.host | test-ha-20261126-c-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_iam_instance_profile.host | test-ha-20261126-a-host |
| 2026-11-26T04:15:31+00:00 | ha-dynamodb-signer | create | module.database.aws_iam_user_policy.store | test-ha-20261126-store:signer-dynamodb |
| 2026-11-26T04:15:46+00:00 | ha-dynamodb-signer | create | module.host["us-east-2b"].aws_instance.host | i-061ef5d463152affa |
| 2026-11-26T04:15:47+00:00 | ha-dynamodb-signer | create | module.host["us-east-2c"].aws_instance.host | i-04d727100929d49dc |
| 2026-11-26T04:15:47+00:00 | ha-dynamodb-signer | create | module.host["us-east-2a"].aws_instance.host | i-0fb728b54b179b167 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2b"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-061ef5d463152affa,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2b"] | test-ha-20261126-b-host:pull-test-signer-image |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2c"] | test-ha-20261126-c-host:pull-test-signer-image |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2c"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-04d727100929d49dc,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_lb_target_group_attachment.signer["us-east-2a"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-0fb728b54b179b167,9000 |
| 2026-11-26T04:15:48+00:00 | ha-dynamodb-signer | create | aws_iam_role_policy.image_pull["us-east-2a"] | test-ha-20261126-a-host:pull-test-signer-image |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2a"] | eipalloc-0f50d6105e9201ecf |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2c"] | eipalloc-0479f1ab45db111de |
| 2026-11-26T04:15:50+00:00 | ha-dynamodb-signer | create | aws_eip.host["us-east-2b"] | eipalloc-062cfeadbbe22ceab |
| 2026-11-26T04:16:01+00:00 | ha-dynamodb-signer | create implicitly by AWS | ELB service-linked role | arn:aws:iam::304817156294:role/aws-service-role/elasticloadbalancing.amazonaws.com/AWSServiceRoleForElasticLoadBalancing; created=2026-11-26T04:15:25+00:00; account-level role retained after test cleanup |
| 2026-11-26T04:16:18+00:00 | ha-dynamodb-signer | create | module.network.aws_s3_bucket_lifecycle_configuration.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-051d88c4d933a8fd2; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | 77.112.30.224; interface=eni-051d88c4d933a8fd2 |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-0982b02c76840d73f; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | 13.184.123.193; interface=eni-0982b02c76840d73f |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | create implicitly by AWS | NLB network interface | eni-0895d98677e058b65; ELB net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:16:38+00:00 | ha-dynamodb-signer | allocate implicitly by AWS | NLB public IPv4 address | 3.135.137.139; interface=eni-0895d98677e058b65 |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 2dcd8fab427d7faab4b876a56d409d1c296ecc3da6064dfcffaee76fa700649d; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-history |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 45fccc39a2f3418207e1d55a65992664b1cf89fbc4c5ef9115516dcd5622de8e; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-history |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 9c8bfb2d8f051c28f637ad992761aa133a83e059fdf35b2af094d507d472b53f; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-slashing |
| 2026-11-26T04:17:40+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | a01fae0a44a307aec46679411c42116648f6ada636a20db4514947dedb9c13cb; key=b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; resources=test-ha-20261126-slashing |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 5527eb36ba878361a48e13379235635313bb539256c8f0e4902f8ec3ec653509; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-00b6d1c132fee8b4a |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 838eb1dd355d7c028a1e29c34a6c8dc638d81b47f580c9a9b61ccb70fef18b9f; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-0a0cae94f88acde43 |
| 2026-11-26T04:17:41+00:00 | ha-dynamodb-signer | create implicitly by AWS | KMS service grant | 86cb97cc19380a140001c80652d6a3b44c399f780fa5ad2dcca06543c5b93c95; key=abed1eb2-0ea6-4692-b383-c5d7d30326bc; resources=vol-07e5c60ff3522b2b2 |
| 2026-11-26T04:18:08+00:00 | ha-dynamodb-signer | create | aws_lb.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:loadbalancer/net/test-ha-20261126/f9eb13eec115fd4b |
| 2026-11-26T04:18:10+00:00 | ha-dynamodb-signer | create | aws_lb_listener.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:listener/net/test-ha-20261126/f9eb13eec115fd4b/09ed182480050ca6 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2a"].aws_instance.host: root EBS volume | vol-0a0cae94f88acde43 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2a"].aws_instance.host: primary network interface | eni-0a844e0bb3fd149ac |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2b"].aws_instance.host: root EBS volume | vol-00b6d1c132fee8b4a |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2b"].aws_instance.host: primary network interface | eni-082137e395ff8f1bc |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2c"].aws_instance.host: root EBS volume | vol-07e5c60ff3522b2b2 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.host["us-east-2c"].aws_instance.host: primary network interface | eni-0bf1a406f54c6edbb |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_network_acl_id | acl-0ec3f4af9c4d2ca32 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_route_table_id | rtb-02cbcabda747f0b19 |
| 2026-11-26T04:18:15+00:00 | ha-dynamodb-signer | create with parent | module.network.aws_vpc.test: default_security_group_id | sg-0ab344604ce4d6635 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=TXE2U9hNfGh4dEP0j_kRd9WlwD9kvSwc |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=aC8viQfFBuvx5SxwGutM_ZubksshvfQg |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=SICdGQGAi4K0uMNRmZp4WX6sw2rAFGQ2 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=nCVnz8ce6UFCQIBsDx0gtqh5qol1i6f. |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=5vg5q8A0QjjF7mcHAhlFSmDnCjy7Bp6U |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=yY6n_JMxUh8m4mVUu.9N.2thEDyZ_EY7 |
| 2026-11-26T04:18:17+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=54 |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | begin publication; layers uploading | ECR test image | 304817156294.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer:86ceed4; local image sha256:366d4fb1b2d42cc5f019ed199b8597829243b742498627785846c84c33622d03; record final manifest digest after push |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-0fb728b54b179b167/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-061ef5d463152affa/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:24:24+00:00 | ha-dynamodb-signer | create/delete during Ansible workflow | SSM transfer objects (workflow group) | s3://test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2/i-04d727100929d49dc/; temporary module and runtime transfers; individual transient keys not retained; remaining objects removed at bucket teardown |
| 2026-11-26T04:25:00+00:00 | ha-dynamodb-signer | create | IAM store access key | AKIAUN6EEWDDBZBEI35C; user=test-ha-20261126-store; secret outside Terraform and Git; delete after stopping all signers |
| 2026-11-26T04:25:03+00:00 | ha-dynamodb-signer | initialize conditionally | DynamoDB network binding | test-ha-20261126-slashing; pk=meta; network=hoodi; existing record cannot be overwritten |
| 2026-11-26T04:28:02+00:00 | ha-dynamodb-signer | partial publication; retry required | ECR test image | test-ha-20261126-signer:86ceed4; all six layers uploaded; registry HEAD returned EOF before manifest publication; describe-images reports no published image; retain layer history and retry same artifact |
| 2026-11-26T04:29:09+00:00 | ha-dynamodb-signer | publish | ECR test image | 304817156294.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer@sha256:4cdb11469dc14c9e7cad6a404297ded193c1bd6648893c75d17ee18656772a0a; tag=86ceed4; linux/arm64; Node 26.13.1; source=86ceed4; pinned official base image |
| 2026-11-26T04:29:09+00:00 | ha-dynamodb-signer | bootstrap verified | Three AL2023 hosts | all three hosts: ok=12 changed=3 failed=0 unreachable=0; Docker installed and enabled; no enclave allocation |
| 2026-11-26T04:39:41+00:00 | ha-dynamodb-signer | deployment verified | Three signer services and NLB targets | all three hosts: deploy ok=29 changed=11 failed=0 unreachable=0; all targets healthy; 9 API tests passed over TLS on NLB port 443 |
| 2026-11-26T04:39:57.678Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-68ufenl7h6j5ofy9scucio9izu; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:39:59.968Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-c3qlri3ndi53esa9sdsjzbrsnq; instance=i-061ef5d463152affa; remote-port=9000 |
| 2026-11-26T04:40:03.239Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-5ng2p9kqc6s7blapzg69ial3be; instance=i-04d727100929d49dc; remote-port=9000 |
| 2026-11-26T04:48:37.064Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-68ufenl7h6j5ofy9scucio9izu; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:48:42.350Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-5ng2p9kqc6s7blapzg69ial3be; instance=i-04d727100929d49dc |
| 2026-11-26T04:48:42.362Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-c3qlri3ndi53esa9sdsjzbrsnq; instance=i-061ef5d463152affa |
| 2026-11-26T04:50:14.943Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-tcttie3lygf6okra6go4thnvo8; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:50:17.298Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-fujhsqdbl76hfotzn6cb4ff228; instance=i-061ef5d463152affa; remote-port=9000 |
| 2026-11-26T04:50:20.541Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-3gv8xcvt3hzirzo8obtxqenddq; instance=i-04d727100929d49dc; remote-port=9000 |
| 2026-11-26T04:51:02.964Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-tcttie3lygf6okra6go4thnvo8; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:51:03.997Z | ha-dynamodb-signer | reboot | EC2 simulation host | i-0fb728b54b179b167 |
| 2026-11-26T04:52:28.818Z | ha-dynamodb-signer | create | SSM test port-forward session | matthew@chainsafe.io-thzxbd7n8zrzxrctvvn8qi7hlq; instance=i-0fb728b54b179b167; remote-port=9000 |
| 2026-11-26T04:52:33.496Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-fujhsqdbl76hfotzn6cb4ff228; instance=i-061ef5d463152affa |
| 2026-11-26T04:52:33.504Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-thzxbd7n8zrzxrctvvn8qi7hlq; instance=i-0fb728b54b179b167 |
| 2026-11-26T04:52:33.515Z | ha-dynamodb-signer | terminate | SSM test port-forward session | matthew@chainsafe.io-3gv8xcvt3hzirzo8obtxqenddq; instance=i-04d727100929d49dc |
| 2026-11-26T04:54:25+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=_sKl.9IDJCOzVkC8D7jWQf1IuAGrv0Kx |
| 2026-11-26T04:54:25+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=83ZRlbfze6D_MKT5yA7vEo7zdb2vCMsT |
| 2026-11-26T04:55:08+00:00 | ha-dynamodb-signer | shutdown verified | Three signer services | Ansible shutdown.yml completed successfully before store credential revocation |
| 2026-11-26T04:55:09+00:00 | ha-dynamodb-signer | delete | IAM store access key | AKIAUN6EEWDDBZBEI35C; user=test-ha-20261126-store |
| 2026-11-26T04:56:12+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=.lDsnXhQpVhnPfU8MTRmbN1BAlc.pnOC |
| 2026-11-26T04:56:12+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=sLLpf.z3YWFExNC7HI1Gj8yBWco0tiIF |
| 2026-11-26T04:56:40+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=unprotect.tfplan |
| 2026-11-26T04:56:52+00:00 | ha-dynamodb-signer | update | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:56:52+00:00 | ha-dynamodb-signer | update | module.database.aws_dynamodb_table.store["slashing"] | test-ha-20261126-slashing |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=yauflW6_hTMe81LffdfTNL9aBFczBwnn |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=s8tnTh26k2wAjD5SzKRPGxJ4HPQEkrqT |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=sSXiIPaRTEF5P0AjGN4HmnJy1dyHQ3nJ |
| 2026-11-26T04:56:58+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=54 |
| 2026-11-26T04:57:35+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=u8wGHo9j0QDgC5FEpd6eto43xgAFdBDh |
| 2026-11-26T04:57:35+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=rBdAk87OLdedhLvqVj0I7le3Pi6zalsl |
| 2026-11-26T04:58:03+00:00 | ha-dynamodb-signer | begin | Terraform saved plan | account=304817156294; profile=lodestar-stage; plan=destroy.tfplan |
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
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2c"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-04d727100929d49dc,9000 |
| 2026-11-26T04:58:09+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2a"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-0fb728b54b179b167,9000 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_listener.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:listener/net/test-ha-20261126/f9eb13eec115fd4b/09ed182480050ca6 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_ownership_controls.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group_attachment.signer["us-east-2b"] | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566,i-061ef5d463152affa,9000 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.database.aws_iam_user.store | test-ha-20261126-store |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_lb_target_group.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:targetgroup/test-ha-20261126/e19ce09bedf98566 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket_public_access_block.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2c"] | eipalloc-0479f1ab45db111de |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_ecr_repository.signer[0] | test-ha-20261126-signer |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2b"] | eipalloc-062cfeadbbe22ceab |
| 2026-11-26T04:58:10+00:00 | ha-dynamodb-signer | delete | aws_eip.host["us-east-2a"] | eipalloc-0f50d6105e9201ecf |
| 2026-11-26T04:58:13+00:00 | ha-dynamodb-signer | delete | module.network.aws_s3_bucket.transfer | test-ha-20261126-ansible-3dea21ca08efae581dc9eab7a2 |
| 2026-11-26T04:58:14+00:00 | ha-dynamodb-signer | delete | module.database.aws_dynamodb_table.store["slashing"] | test-ha-20261126-slashing |
| 2026-11-26T04:58:17+00:00 | ha-dynamodb-signer | delete | module.database.aws_dynamodb_table.store["history"] | test-ha-20261126-history |
| 2026-11-26T04:58:27+00:00 | ha-dynamodb-signer | delete | aws_lb.signer | arn:aws:elasticloadbalancing:us-east-2:304817156294:loadbalancer/net/test-ha-20261126/f9eb13eec115fd4b |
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
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=vvILMqMv_Z4_8wYgspIN_tmVu6RzK.4b |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate; version=DhHyEKQD7UvTplUeLPuLJrPeKSrCATgb |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | write version | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=txJNxC4toYyH5IE3Lmp3SR_m5SiQNNi5 |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | delete marker; older versions retained | S3 backend object | s3://hav-terraform-state-304817156294-us-east-2/deployments/ha-dynamodb-signer/test-ha-20261126.tfstate.tflock; version=4jBqi9AP_bgI4JNtwyexp7LoSYxJq2K3 |
| 2026-11-26T04:58:48+00:00 | ha-dynamodb-signer | end | Terraform saved plan | exit=0; managed resources remaining=0 |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-051d88c4d933a8fd2; public=77.112.30.224; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-0982b02c76840d73f; public=13.184.123.193; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete verified | Implicit NLB interface and public allocation | eni-0895d98677e058b65; public=3.135.137.139; NLB deleted and interface absent |
| 2026-11-26T04:59:23+00:00 | ha-dynamodb-signer | delete with repository verified | ECR test image | 304817156294.dkr.ecr.us-east-2.amazonaws.com/test-ha-20261126-signer@sha256:4cdb11469dc14c9e7cad6a404297ded193c1bd6648893c75d17ee18656772a0a; tag=86ceed4; uploaded layers and failed publication staging removed with repository |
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
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | retained | ELB service-linked role | arn:aws:iam::304817156294:role/aws-service-role/elasticloadbalancing.amazonaws.com/AWSServiceRoleForElasticLoadBalancing; account-level role retained |
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | retained | AWS-managed DynamoDB key and alias | arn:aws:kms:us-east-2:304817156294:key/b0e6ace0-8c74-4bfa-80b6-d378edf2e5a0; alias/aws/dynamodb; AWS-managed keys are not customer-deletable |
| 2026-11-26T04:59:25+00:00 | ha-dynamodb-signer | cleanup verified | Disposable HA stack | 54 managed resources removed; 3 instances terminated; root volumes, EIPs, all 6 ENIs, VPC, load balancer, tables, repository, transfer bucket, store user, host roles and profiles verified absent; S3 state retained at version=vvILMqMv_Z4_8wYgspIN_tmVu6RzK.4b |
