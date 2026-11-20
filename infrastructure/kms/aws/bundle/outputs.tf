output "key_arn" { value = aws_kms_key.this.arn }
output "policy_json" { value = jsonencode(local.key_policy) }
output "runtime_policy_json" {
  description = "Attach to every parent role. Resource-tag evaluation is supported only in IAM policies. Protect this policy from both operators."
  value       = jsonencode(local.runtime_policy)
}
output "approval_tag" { value = local.approval_tag }
