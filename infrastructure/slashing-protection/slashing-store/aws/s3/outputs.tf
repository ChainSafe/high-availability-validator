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
  description = "Read/CAS writes only. ListBucket is needed for S3 to return 404 for missing keys."
  value = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = aws_s3_bucket.this.arn
      },
      {
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = "${aws_s3_bucket.this.arn}/${var.prefix}*"
      }
    ]
  })
}
