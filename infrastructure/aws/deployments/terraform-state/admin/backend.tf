terraform {
  backend "s3" {
    # Account and bucket are supplied in ignored backend.hcl, never committed.
    key          = "bootstrap/terraform-state.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}
