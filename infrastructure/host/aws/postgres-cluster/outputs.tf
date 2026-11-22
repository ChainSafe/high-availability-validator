output "signers" {
  value = { for name, host in module.signer : name => { instance_id = host.instance_id, private_ip = host.private_ip } }
}
output "database_members" {
  value = { for name, host in local.database_hosts : name => {
    instance_id        = host.instance_id
    private_ip         = host.private_ip
    availability_zone  = var.nodes[name].availability_zone
    database_volume_id = aws_ebs_volume.database[name].id
    etcd_volume_id     = aws_ebs_volume.etcd[name].id
  } }
}
output "runtime_contract" {
  description = "Non-secret requirements for the approved AMI/supervisor. Terraform does not install or start services."
  value = {
    layout                                = var.layout
    postgres_engine_version               = var.postgres_engine_version
    allocator                             = { cpu_count = var.enclave_cpu_count, memory_mib = var.enclave_memory_mib }
    preserve_allocator_on_enclave_restart = true
    patroni = {
      synchronous_mode        = "quorum"
      synchronous_mode_strict = true
      synchronous_node_count  = 1
      watchdog                = { mode = "required" }
    }
    postgresql = { fsync = "on", full_page_writes = "on", synchronous_commit = "on", huge_pages = "off" }
    members = { for name, host in local.database_hosts : name => {
      postgres    = "${host.private_ip}:5432"
      etcd_client = "https://${host.private_ip}:2379"
      etcd_peer   = "https://${host.private_ip}:2380"
      patroni     = "https://${host.private_ip}:8008"
    } }
    primary_routing = "Every signer must discover the current primary; never select its local standby by default."
    credentials     = "Provision authenticated TLS and database/replication credentials outside Terraform."
    volume_mounting = "Resolve Nitro EBS devices by volume ID; do not rely on /dev/sdf names or format existing data."
  }
}
