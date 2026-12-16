# Secrets uploader

Follow [bundle provisioning](../../docs/bundle-provisioning.md) to export the Terraform-managed KMS
public key and prepare the store credentials on a trusted operator machine. Carry those inputs
to the offline bundle machine, approve the exact artifact measurements, and create one complete
encrypted bundle. The parent never receives store credentials or plaintext validator/API keys.
Terraform receives no secret values. Image approval changes the Terraform-managed KMS policy;
normal bundle creation does not call AWS.
