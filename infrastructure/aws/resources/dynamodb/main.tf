# Separate tables let the runtime prune history without permission to delete slashing records.
resource "aws_dynamodb_table" "store" {
  for_each     = toset(["slashing", "history"])
  name         = "${var.name}-${each.key}"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"
  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  server_side_encryption { enabled = true }
  point_in_time_recovery { enabled = false }
  deletion_protection_enabled = false
  # No TTL, streams, indexes, or replicas. Destroy deliberately deletes disposable test state.
}
