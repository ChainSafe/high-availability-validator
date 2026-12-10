# DevOps: subsequent software upgrades

Admin performs the initial deployment. This entry point is reserved for subsequent upgrades of
software approved by the secrets uploader, with scoped health checks and a graceful stop/start
procedure. An upgrade must preserve the database and its signing history.

No upgrade command or upgrade IAM grant is implemented in this infrastructure/bootstrap phase.
The [application integration](../APPLICATION-HANDOFF.md) must first supply immutable artifacts,
expected enclave measurements, readiness checks, and stop/start behavior. Infrastructure can then
expose a fixed operation for those artifacts. The existing generic host-maintenance module grants
status only; it is not an update mechanism.

This role must not inherit admin bootstrap sessions, Terraform state mutation, arbitrary host
commands, secrets publication, or KMS approval-policy editing. It does not create or delete hosts.
