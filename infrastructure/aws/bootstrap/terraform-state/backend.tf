terraform {
  backend "s3" {
    # Account and bucket are supplied in ignored backend.hcl, never committed.
    key          = "bootstrap/terraform-state.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}
