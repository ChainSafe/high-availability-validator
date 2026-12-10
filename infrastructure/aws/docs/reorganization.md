# Source-directory migration

This reorganization changes source paths and configuration inputs. Resource and module block names
remain unchanged. Keeping the same backend key, name, region, ordered AZs and other inputs preserves
Terraform resource addresses. There is no blanket state move or new bucket required for these
source moves. Existing `moved` blocks remain in place for earlier resource changes.

| Previous path under `infrastructure/aws/` | Current path |
| --- | --- |
| `resources/` | `modules/` |
| `deployments/RECIPE/admin/` | `deployments/RECIPE/` |
| `deployments/terraform-state/admin/` | `bootstrap/terraform-state/` |
| `ansible/*.yml` entry playbooks | `ansible/playbooks/` (requirements remain at the Ansible root) |
| `test/enclave/` | `tests/enclave/` |
| `log-terraform.py` | `tools/log-terraform.py` |

Back up private state and configuration before adapting an existing installation. Preserve its
actual bucket, key, region and expected account. Reinitialize the moved root against those exact
values; never adopt a new key to silence an initialization error. Do not apply a plan that proposes
replacement merely because paths moved. Use `-migrate-state` only for an intentional backend change.

Supply the new explicit `runtime_directory` input with the existing absolute private runtime path.
Region and AZ inputs default to the previous Ohio placement; retain the original values and order
for existing installations. Newly supplied AZ lists use their order for stable signer names and
subnet addressing. Changing placement or TEE mode remains a substantive infrastructure change.

The lifecycle tool now requires `AWS_RESOURCE_LOG`; its output is JSONL rather than a tracked
Markdown file. Preserve older journals as historical records instead of trying to overwrite them.
Live simulations also require `AWS_REGION`, `AWS_EXPECTED_ACCOUNT_ID`, `SIM_INVENTORY` and
`SIM_RUNTIME`. They no longer derive account identity from `.terraform/terraform.tfstate`.
The state-foundation test takes `SIM_STATE_DIR`, `SIM_STATE_VARS` and `SIM_STATE_KEY` separately.

Nitro hardware controller tools use `AWS_REGION` and `AWS_EXPECTED_ACCOUNT_ID`; credentials follow
the AWS SDK's standard chain. The guest-side KMS probe requires explicit `--region` and
`--account-id` arguments and still rejects controller credential overrides.
