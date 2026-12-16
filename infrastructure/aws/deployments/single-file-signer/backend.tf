terraform {
  backend "s3" {
    # Account and bucket are supplied in an operator-owned backend.hcl, never committed.
    # Supply a unique installation key with terraform init -backend-config="key=...".
    encrypt      = true
    use_lockfile = true
  }
}
