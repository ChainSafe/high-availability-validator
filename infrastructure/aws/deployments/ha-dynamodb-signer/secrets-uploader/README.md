# Secrets uploader

Prepare encrypted application bundles and approve exact artifact measurements using the
[application handoff](../../DYNAMODB-HANDOFF.md). This infrastructure step does not grant host,
database, or secret-decryption access to an uploader. Terraform receives no secret values.
Application KMS policies and attested release are part of the separate integration, before launch.
