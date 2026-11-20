resource "aws_instance" "this" {
  ami                         = var.ami_id
  instance_type               = var.instance_type
  subnet_id                   = var.subnet_id
  vpc_security_group_ids      = var.security_group_ids
  iam_instance_profile        = var.instance_profile_name
  associate_public_ip_address = false
  disable_api_termination     = var.termination_protection
  monitoring                  = true
  ebs_optimized               = true
  enclave_options {
    enabled = var.mode == "nitro"
  }
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }
  root_block_device {
    encrypted             = true
    kms_key_id            = var.ebs_kms_key_arn
    volume_type           = "gp3"
    volume_size           = 40
    delete_on_termination = true
  }
  tags        = merge(var.tags, { Name = var.name })
  volume_tags = var.tags

  # An approved AMI supplies the runtime/supervisor. No secrets, credentials or bootstrap scripts in state.
}
