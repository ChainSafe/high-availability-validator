# Account configuration and public audit records

AWS account IDs and ARNs are identifiers, not credentials, but the repository keeps deployment
account and operator details private. Authorization remains enforced by AWS/IAM; redaction is
publication hygiene, not an access-control mechanism.

Use ignored `terraform.tfvars.json` (or `terraform.tfvars`) for deployment inputs and ignored
`backend.hcl` for the S3 bucket and `allowed_account_ids`. Commit only `.example` files with
fictional values. Select credentials with `AWS_PROFILE`; do not put keys in variables or backend
configuration. The state foundation's variable file must use JSON because the live simulation
and publication helper read those non-secret configuration fields too.

The resource lifecycle log remains committed. Never remove creation entries when resources are
deleted. `log-terraform.py` writes full records to private `.local/resource-log.jsonl`, then
redacts account IDs, the configured state bucket/admin role, SSO role identifiers, operator email,
access-key IDs, host endpoints/IPs, and local home paths from the public record. Stable resource
IDs and key pseudonyms still connect creation and deletion entries. The active AWS profile name
is also redacted. Private files have mode 0600 and stay outside Git.

For manual cloud operations use the journal's `append` function instead of appending raw text.
This redactor is not a general secret scanner: never include private keys, bearer tokens,
passwords, full state, or credential-bearing command output in either journal. Review the diff
before committing. Share full audit records through private storage if needed; ignored local
files are not a team backup.

Commit test cases and run instructions. Generated test transcripts, JSON results, host snapshots,
and benchmark reports stay in the ignored runtime/results directories or private/CI artifact
storage. Do not commit generated results, even if redacted. Summarize validation in the PR
without embedding account-specific details. The resource lifecycle log is the explicitly required
exception, and retains every creation/update/deletion entry.

The public log's placeholders are not valid AWS resource addresses and must never be copied into
live configuration. Original historical log records remain privately archived outside Git.

A squash merge omits the source branch's intermediate commits from the target branch, but does
not erase existing commits on that target, old PR refs, forks, clones or caches. Account details
already present in older history require a separate coordinated history cleanup before public
release if complete historical removal is required. This workflow does not rewrite Git history.

[AWS account identifiers](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-identifiers.html),
[Terraform backend configuration](https://developer.hashicorp.com/terraform/language/backend#partial-configuration)
