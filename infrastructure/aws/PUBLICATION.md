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
For saved test output, keep the runtime directory private, copy only reviewed non-secret evidence
to `test/sim/results/`, then run:

```sh
AWS_PROFILE=your-stage-profile python3 infrastructure/aws/audit.py \
  packages/remote-signer/test/sim/results/RUN/result.json
```

The helper saves a content-addressed private original under `.local/audit-originals/`, then
redacts the public copy in place. JSON metrics, pass/fail results, timestamps and image digests
are preserved. Apply it to Markdown or TAP evidence too. It is not a general secret scanner:
never include private keys, bearer tokens, passwords, full state, or credential-bearing command
output in either journal. Review the diff before committing. Share raw audit evidence through
private storage if needed; ignored local files are not a team backup.

The publication cleanup preserves every existing lifecycle row while redacting its identifying
fields. Those public placeholders are not valid AWS resource addresses and must never be copied
into live configuration. Historical test evidence is annotated as redacted, not raw output.

A squash merge omits the source branch's intermediate commits from the target branch, but does
not erase existing commits on that target, old PR refs, forks, clones or caches. Account details
already present in older history require a separate coordinated history cleanup before public
release if complete historical removal is required. This workflow does not rewrite Git history.

[AWS account identifiers](https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-identifiers.html),
[Terraform backend configuration](https://developer.hashicorp.com/terraform/language/backend#partial-configuration)
