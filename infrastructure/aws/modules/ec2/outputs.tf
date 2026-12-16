output "instance_id" { value = aws_instance.host.id }
output "instance_type" { value = aws_instance.host.instance_type }
output "instance_arn" { value = aws_instance.host.arn }
output "instance_role_name" { value = aws_iam_role.host.name }
output "instance_role_arn" { value = aws_iam_role.host.arn }
output "private_ip" { value = var.private_ip }
output "availability_zone" { value = data.aws_subnet.host.availability_zone }
output "data_volume_id" { value = one(aws_ebs_volume.data[*].id) }

output "ansible_host" {
  description = "Non-secret inventory fields; deployment assigns postgres/signers groups and SSM transfer bucket."
  value = {
    ansible_host           = aws_instance.host.id
    ansible_connection     = "amazon.aws.aws_ssm"
    ansible_aws_ssm_region = data.aws_region.current.region
    private_ip             = var.private_ip
    availability_zone      = data.aws_subnet.host.availability_zone
    data_volume_id         = one(aws_ebs_volume.data[*].id)
  }
  depends_on = [aws_volume_attachment.data]
}
