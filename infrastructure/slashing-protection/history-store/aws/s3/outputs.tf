output "bucket_name" {
  value = aws_s3_bucket.this.id
}
output "bucket_arn" {
  value = aws_s3_bucket.this.arn
}
output "prefix" {
  value = var.prefix
}
output "access_policy_json" {
  description = "Runtime history access, including application-driven pruning; no version deletion."
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Action    = ["s3:ListBucket"]
        Resource  = aws_s3_bucket.this.arn
        Condition = { StringLike = { "s3:prefix" = ["${var.prefix}history/*"] } }
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = "${aws_s3_bucket.this.arn}/${var.prefix}history/*"
      }
    ]
  })
}
