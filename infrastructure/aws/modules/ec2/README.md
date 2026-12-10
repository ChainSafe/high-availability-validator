# One EC2 host

Creates one private, On-Demand `m7g.xlarge` (Arm64, four vCPUs, 16 GiB), using an explicit
standard Amazon Linux 2023 AMI. A deployment calls the module three times across three AZs.
The same host supports PostgreSQL, the signer, or both; software selection belongs to Ansible.
Nitro Enclaves is enabled at launch, but no CPU or memory is reserved until the signer role runs.

```hcl
module "host" {
  source               = "../../modules/ec2"
  name                 = "postgres-a"
  ami_id               = var.reviewed_al2023_arm64_ami_id
  subnet_id            = var.private_subnet_id
  private_ip           = "10.0.1.10"
  security_group_ids   = [module.database.security_group_id, aws_security_group.bootstrap.id]
  data_volume_size_gib = 100
}
```

Pass the same reserved addresses/subnets into the database module. Do not derive its input
topology from instances that already depend on its security group. The host exports `instance_id`,
`instance_arn`, `instance_role_name`, `data_volume_id`, and non-secret `ansible_host` inventory fields.

The 32 GiB root disk is encrypted gp3 and is deleted with the instance. Setting
`data_volume_size_gib` creates an additional encrypted gp3 volume (3,000 IOPS, 125 MiB/s) in the
same AZ. It is managed independently and protected with `prevent_destroy`. Normal instance
replacement retains it, but requires an explicit safe database shutdown/unmount before detachment.
There is no forced detachment. Removing the resource configuration removes Terraform's lifecycle
guard; EBS retention is not a backup or cross-AZ recovery mechanism. Ansible formats only a blank
identified data disk and must never format the root device.

The launch request disables automatic public IP allocation. A deployment may attach an explicit
Elastic IP afterward; the test recipes do this for outbound access. The EC2 provider reports that
EIP as `associate_public_ip_address = true`, so the module ignores subsequent changes to that
single launch attribute. Otherwise an ordinary plan would repeatedly replace the host. The
separate EIP resource still manages its allocation and association. This behavior was reproduced
with AWS provider 6.73.0 and verified by a live plan after correction; see the
[provider issue](https://github.com/hashicorp/terraform-provider-aws/issues/47100).

There is no SSH key, user data, automatic Ansible invocation, or moving AMI lookup.
The supplied groups must allow the workload and outbound HTTPS required for SSM, S3, and package
downloads, without SSH ingress. The deployment supplies NAT or VPC endpoints as appropriate.
IMDSv2 is required with hop limit one. Standard AL2023 supplies Python and SSM Agent; a custom
image with a disabled agent is outside the module contract.

The instance role grants only SSM transport. It grants no SSM parameter reads, Secrets Manager
reads, or KMS decryption. Add any future signer-specific AWS permissions in a separate module,
with attestation conditions. Bootstrap uses the infrastructure admin identity; maintenance callers
must not inherit its arbitrary session access. See the AWS Ansible workflow documentation.

Run `terraform init -backend=false`, `terraform validate`, and `terraform test`. Tests use a mock
provider and do not launch EC2. Live boot, EBS reattachment, and enclave allocation need AWS validation.

[AWS enclave requirements](https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave.html#nitro-enclave-reqs),
[minimal SSM instance permissions](https://docs.aws.amazon.com/systems-manager/latest/userguide/getting-started-create-iam-instance-profile.html)

The standalone file test sets `enclave_enabled = false`, selecting a `t4g.micro` with 1 GiB RAM
and an 8 GiB root disk. CPU credits use standard mode, so sustained load can throttle instead of
billing surplus credits. Both profiles use basic monitoring. The default remains `m7g.xlarge`
with Nitro enabled and a 32 GiB root disk. This keeps the non-TEE sanity test small without changing
the enclave allocator's two-vCPU/four-GiB contract. Burstable timings are not fixed-performance
architecture benchmarks.
