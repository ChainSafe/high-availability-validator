data "aws_subnet" "host" { id = var.subnet_id }
data "aws_region" "current" {}
data "aws_security_group" "host" {
  # Index keys remain known when a calling module is creating the security groups.
  for_each = { for index, id in var.security_group_ids : tostring(index) => id }
  id       = each.value
}
data "aws_ami" "host" {
  owners = ["amazon"]
  filter {
    name   = "image-id"
    values = [var.ami_id]
  }
}

resource "aws_iam_role" "host" {
  name = "${var.name}-host"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole"
    }]
  })
}

# Transport only: no SSM parameter reads, Secrets Manager reads, or KMS decryption.
resource "aws_iam_role_policy" "ssm" {
  name = "ssm-transport"
  role = aws_iam_role.host.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "ssm:UpdateInstanceInformation",
        "ssmmessages:CreateControlChannel", "ssmmessages:OpenControlChannel",
        "ssmmessages:CreateDataChannel", "ssmmessages:OpenDataChannel"
      ]
      Resource = "*"
    }]
  })
}

resource "aws_iam_instance_profile" "host" {
  name = "${var.name}-host"
  role = aws_iam_role.host.name
}

resource "aws_instance" "host" {
  ami                         = data.aws_ami.host.id
  instance_type               = var.enclave_enabled ? "m7g.xlarge" : "t4g.micro"
  subnet_id                   = var.subnet_id
  private_ip                  = var.private_ip
  vpc_security_group_ids      = var.security_group_ids
  associate_public_ip_address = false
  iam_instance_profile        = aws_iam_instance_profile.host.name
  ebs_optimized               = true
  monitoring                  = false

  # Throttle the disposable non-TEE test when credits run out; never bill surplus credits.
  dynamic "credit_specification" {
    for_each = var.enclave_enabled ? [] : [true]
    content { cpu_credits = "standard" }
  }

  enclave_options { enabled = var.enclave_enabled }
  metadata_options {
    http_endpoint               = "enabled"
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
    instance_metadata_tags      = "disabled"
  }
  root_block_device {
    volume_type           = "gp3"
    volume_size           = var.enclave_enabled ? 32 : 8
    encrypted             = true
    delete_on_termination = true
  }

  # Standard AL2023 supplies Python and SSM Agent. Software setup is a manual Ansible step.
  # There is intentionally no key_pair, user_data, remote-exec, or Ansible provisioner.
  tags = { Name = var.name, ManagedBy = "terraform" }

  lifecycle {
    # The launch request stays private. The deployment owns any later EIP association;
    # AWS reports that association here too, which otherwise forces perpetual replacement.
    ignore_changes = [associate_public_ip_address]

    precondition {
      condition     = data.aws_ami.host.architecture == "arm64" && data.aws_ami.host.root_device_type == "ebs" && data.aws_ami.host.virtualization_type == "hvm" && can(regex("^al2023-ami-2023[.].*-arm64$", data.aws_ami.host.name))
      error_message = "Use a standard Amazon-owned AL2023 Arm64 EBS/HVM AMI."
    }
    precondition {
      condition     = alltrue([for sg in data.aws_security_group.host : sg.vpc_id == data.aws_subnet.host.vpc_id])
      error_message = "Every security group must belong to the host subnet VPC."
    }
    precondition {
      condition     = cidrhost("${var.private_ip}/${split("/", data.aws_subnet.host.cidr_block)[1]}", 0) == cidrhost(data.aws_subnet.host.cidr_block, 0)
      error_message = "The host IP must belong to its subnet."
    }
  }
  depends_on = [aws_iam_role_policy.ssm]
}

resource "aws_ebs_volume" "data" {
  count             = var.data_volume_size_gib == null ? 0 : 1
  availability_zone = data.aws_subnet.host.availability_zone
  type              = "gp3"
  size              = var.data_volume_size_gib
  iops              = 3000
  throughput        = 125
  encrypted         = true
  tags              = { Name = "${var.name}-data", ManagedBy = "terraform" }

  lifecycle { prevent_destroy = true }
}

resource "aws_volume_attachment" "data" {
  count       = var.data_volume_size_gib == null ? 0 : 1
  device_name = "/dev/sdf"
  volume_id   = aws_ebs_volume.data[0].id
  instance_id = aws_instance.host.id
  # Never force-detach a live PostgreSQL filesystem.
  force_detach = false
}
