terraform {
  backend "s3" {
    # Account and bucket are supplied in ignored backend.hcl, never committed.
    # Supply a unique installation key with terraform init -backend-config="key=...".
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}
