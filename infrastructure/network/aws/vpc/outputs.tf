output "vpc_id" {
  value = aws_vpc.this.id
}
output "private_subnet_ids" {
  value = { for key, subnet in aws_subnet.private : key => subnet.id }
}
output "host_security_group_id" {
  value = aws_security_group.host.id
}
