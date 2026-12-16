# Optional resource lifecycle journal

Normal Terraform commands work without these tools. `log-terraform.py` applies a reviewed saved
plan and appends private JSONL events to an explicit `AWS_RESOURCE_LOG` path. It does not write
inside the repository by default, redact records for publication, or perform Git operations.

```sh
export AWS_RESOURCE_LOG=/absolute/private/installation/resource-events.jsonl
# From the initialized deployment root, using the intended AWS credentials:
python3 /path/to/repository/infrastructure/aws/tools/log-terraform.py /private/reviewed.tfplan
```

Use `TERRAFORM` to select a binary and `AWS_DEPLOYMENT_NAME` to override the root directory's name
in records. The AWS CLI's standard credential chain selects credentials. Each record contains a
UTC time, deployment, action, resource type/address and identity. Never pass credentials, full
state, bundles or raw command output as an identity. Symlink destinations are rejected and the
journal is created with owner-only permissions.

The wrapper records successful events as they arrive, partial failures and selected implicit
EC2/VPC/EBS resources. Reconcile manual changes and other AWS-created resources separately. Retain
creation entries after deletion. Terraform state tracks managed resources; versioned state does
not replace an append-only lifecycle record of every operation.

Choose storage and retention outside the public source tree. A private prefix in an existing
versioned S3 state bucket can retain these records separately from state keys. Versioning is not
immutable retention. An operator may add CloudTrail data events, access logs and monitoring for
independent audit coverage; this helper does not provision those services.

Run the offline tests with `python3 -m unittest discover -s infrastructure/aws/tools/tests -v`.
