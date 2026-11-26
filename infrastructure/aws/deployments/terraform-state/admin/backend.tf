terraform {
  backend "s3" {
    bucket              = "hav-terraform-state-304817156294-us-east-2"
    key                 = "bootstrap/terraform-state.tfstate"
    region              = "us-east-2"
    allowed_account_ids = ["304817156294"]
    encrypt             = true
    use_lockfile        = true
  }
}
