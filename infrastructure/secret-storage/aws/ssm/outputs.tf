output "parameter_arn" { value = aws_ssm_parameter.this.arn }
output "parameter_name" { value = aws_ssm_parameter.this.name }
output "read_policy_json" {
  value = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect = "Allow", Action = "ssm:GetParameter", Resource = aws_ssm_parameter.this.arn
  }] })
}
