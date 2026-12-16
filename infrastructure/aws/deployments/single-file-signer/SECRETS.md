# Secrets uploader

Prepare a disposable file-backend bundle using the signer CLI. Include TLS, a signing bearer token,
and fresh test validator keys. Give admin the bundle and passphrase through a private channel;
never Terraform variables or Git. The non-TEE test explicitly trusts host admin with plaintext.
This exception exercises basic infrastructure; it does not implement the enclave security model.
See [admin](OPERATIONS.md) for the required local input files.
