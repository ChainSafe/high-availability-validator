# Working storage for this branch

This directory is deliberately retained on the infrastructure working branch. It is not part of
the public infrastructure distribution and must be excluded when changes are split into mergeable
PRs. Do not merge this working branch wholesale. Track follow-up work in the root `TODO.md` only.

`aws/records/` preserves the combined resource journal, original source snapshots, and the S3
archive receipts. Never remove creation records when resources are deleted. The archive lives
under `resource-records/` in the existing state bucket; the receipt identifies its exact objects
and versions. This branch retains its copies at the owner's request.

`aws/notes/` and `aws/legacy-tools/` retain superseded session handoffs and publication helpers for
reference. They are not the deployment instructions or supported tools.

`aws/installations/` contains ignored operator configuration moved from the old deployment roots.
`aws/local/` retains ignored Terraform initialization data, earlier private journal originals, and
local run artifacts. Those files remain in this checkout, but are not Git backups. Credentials,
validator keys, bundles, tokens, state, saved plans, and generated test output remain untracked.

Terraform state maps configuration to resources that Terraform manages. It is not an account-wide
inventory or an append-only lifecycle journal. S3 state versions retain earlier snapshots, but
manual operations, service-created resources and partial failures still need reconciliation.
Keep lifecycle records in S3 alongside state, under separate keys. Journal writes are not recursive:
each archive snapshot records earlier operations, and its upload is recorded in the next snapshot
and the local event stream. The archive helper also records the uploaded object versions locally.

Versioning preserves earlier data; it does not prevent an authorized administrator from deleting
versions. This archive does not claim immutable or cross-region retention. Access logging,
CloudTrail data events and CloudWatch monitoring are optional future operational choices, not
services provisioned by this reorganization.
