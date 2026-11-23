# AWS TODO

- [ ] Shared tenancy deployment (colocated PostgreSQL and signer): require the AWS account root
  to provision the administrator secret and its root-only policy, then publish the administrator
  password to Secrets Manager **before the database hosts bootstrap**. Deliver only the matching
  SCRAM verifier to the hosts; keep the plaintext password out of Terraform state and user data.
