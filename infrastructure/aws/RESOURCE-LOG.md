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
