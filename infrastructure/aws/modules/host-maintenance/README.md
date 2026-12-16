# Restricted host maintenance

Creates one dedicated maintenance IAM role and one fixed Systems Manager Command document.
The deployment supplies an existing operator role ARN and exact EC2 instance ARNs. The operator
also needs permission to assume the maintenance role. Bootstrap/admin permissions remain separate.

```hcl
module "maintenance" {
  source           = "../../modules/host-maintenance"
  name             = "signer"
  operator_role_arn = var.devops_role_arn
  instance_arns     = [for host in module.host : host.instance_arn]
}
```

Initially the only operation is service status. Its shell command is fixed by Terraform, accepts
no parameters, and reads no logs, configuration, secrets, or database rows. Its name includes a
content hash, so a code change produces a new document identity. Ansible pins document version 1
and the published hash when invoking it. Terraform creates the document; it never executes it.

The role uses the same narrow policy as its permissions grant and permissions boundary. Explicit
denies block other actions and `SendCommand` on other documents/hosts. This excludes unrestricted
Session Manager, AWS-RunShellScript, IAM/PassRole changes, secret reads, KMS decryption, document
editing, and infrastructure mutation. The caller cannot broaden the operation by editing Ansible.

AWS does not support resource-level scoping for `GetCommandInvocation`. Its required `Resource: "*"`
allows reading other known command invocation results in the account/region. Bootstrap and all other
Run Command operations must therefore avoid emitting secrets. The role has no command-listing
permission, but knowing an invocation ID is not an authorization boundary.
[SSM authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_ssm.html)

This does not constrain an operator's separate administrator identity. Admins can still change the
role, its boundary, and document. Ordinary operators must not possess those admin permissions.
No arbitrary update mechanism is granted: each future update requires a fixed operation, approved
artifact references, quorum/health checks, and an explicit policy change. Enclave approval stays with
the secrets manager; software deployment stays with DevOps. Backup/restore remain deferred.

Run the manual [maintenance playbook](../../ansible/README.md#maintenance) after assuming the
exported role. Module tests use the mock AWS provider; live allow/deny tests remain required.
