output "vpc_id" { value = aws_vpc.test.id }
output "subnets" {
  value      = { for az, subnet in aws_subnet.test : az => { id = subnet.id, private_ip = cidrhost(subnet.cidr_block, 10) } }
  depends_on = [aws_route.internet, aws_route_table_association.test]
}
output "transfer_bucket" {
  value = aws_s3_bucket.transfer.id
  depends_on = [aws_s3_bucket_policy.transfer, aws_s3_bucket_versioning.transfer,
    aws_s3_bucket_lifecycle_configuration.transfer, aws_s3_bucket_server_side_encryption_configuration.transfer,
  aws_s3_bucket_ownership_controls.transfer]
}
