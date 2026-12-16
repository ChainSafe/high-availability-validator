terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.73.0" }
  }
}
variable "name" { type = string }
variable "ami_id" { type = string }
variable "subnet_id" { type = string }
variable "private_ip" { type = string }
variable "security_group_ids" { type = list(string) }
resource "aws_security_group" "bootstrap" {
  name_prefix = "test-bootstrap-"
  vpc_id      = "vpc-12345678"
}
module "host" {
  source     = "../.."
  name       = var.name
  ami_id     = var.ami_id
  subnet_id  = var.subnet_id
  private_ip = var.private_ip
  # This value is unknown at plan time, as in a real deployment creating its own network rules.
  security_group_ids = [aws_security_group.bootstrap.id]
}
