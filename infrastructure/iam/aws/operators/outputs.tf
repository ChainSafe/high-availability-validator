output "publisher_role_arn" {
  value = aws_iam_role.publisher.arn
}
output "devops_role_arn" {
  value = aws_iam_role.devops.arn
}
output "devops_role_name" {
  value = aws_iam_role.devops.name
}

output "publisher_role_name" { value = aws_iam_role.publisher.name }
