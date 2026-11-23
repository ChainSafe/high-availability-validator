data "aws_subnet" "database" {
  for_each = var.nodes
  id       = each.value.subnet_id
}

data "aws_security_group" "client" {
  id = var.client_security_group_id
}

resource "aws_security_group" "database" {
  name_prefix = "${var.name}-postgres-"
  description = "Three-node PostgreSQL, Patroni, and etcd cluster"
  vpc_id      = var.vpc_id

  lifecycle {
    precondition {
      condition     = length(toset([for subnet in data.aws_subnet.database : subnet.availability_zone])) == 3
      error_message = "The database nodes must occupy three different Availability Zones."
    }
    precondition {
      condition     = alltrue([for subnet in data.aws_subnet.database : subnet.vpc_id == var.vpc_id]) && data.aws_security_group.client.vpc_id == var.vpc_id
      error_message = "All database subnets and the client security group must belong to vpc_id."
    }
    precondition {
      condition     = alltrue([for name, node in var.nodes : cidrhost("${node.private_ip}/${split("/", data.aws_subnet.database[name].cidr_block)[1]}", 0) == cidrhost(data.aws_subnet.database[name].cidr_block, 0)])
      error_message = "Every node address must be inside its assigned subnet."
    }
  }
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = var.client_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_vpc_security_group_ingress_rule" "cluster" {
  for_each = toset(["2379", "2380", "5432", "8008"])

  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.key)
  to_port                      = tonumber(each.key)
}

resource "aws_vpc_security_group_egress_rule" "cluster" {
  for_each = toset(["2379", "2380", "5432", "8008"])

  security_group_id            = aws_security_group.database.id
  referenced_security_group_id = aws_security_group.database.id
  ip_protocol                  = "tcp"
  from_port                    = tonumber(each.key)
  to_port                      = tonumber(each.key)
}

locals {
  tls_dir  = "/etc/signer-postgres/tls"
  data_dir = "/var/lib/signer-postgres"

  etcd = {
    for name, node in var.nodes : name => {
      name                        = name
      data-dir                    = "${local.data_dir}/etcd"
      listen-client-urls          = "https://${node.private_ip}:2379"
      advertise-client-urls       = "https://${node.private_ip}:2379"
      listen-peer-urls            = "https://${node.private_ip}:2380"
      initial-advertise-peer-urls = "https://${node.private_ip}:2380"
      initial-cluster             = join(",", [for peer, address in var.nodes : "${peer}=https://${address.private_ip}:2380"])
      initial-cluster-token       = var.name
      initial-cluster-state       = "new"
      auto-compaction-retention   = "1"
      client-transport-security = {
        cert-file        = "${local.tls_dir}/node.crt"
        key-file         = "${local.tls_dir}/node.key"
        trusted-ca-file  = "${local.tls_dir}/ca.crt"
        client-cert-auth = true
      }
      peer-transport-security = {
        cert-file        = "${local.tls_dir}/node.crt"
        key-file         = "${local.tls_dir}/node.key"
        trusted-ca-file  = "${local.tls_dir}/ca.crt"
        client-cert-auth = true
      }
    }
  }

  patroni = {
    for name, node in var.nodes : name => {
      scope     = var.name
      namespace = "/signer-postgres/"
      name      = name
      restapi = {
        listen          = "${node.private_ip}:8008"
        connect_address = "${node.private_ip}:8008"
        certfile        = "${local.tls_dir}/node.crt"
        keyfile         = "${local.tls_dir}/node.key"
        cafile          = "${local.tls_dir}/ca.crt"
        verify_client   = "required"
      }
      ctl = {
        cacert   = "${local.tls_dir}/ca.crt"
        certfile = "${local.tls_dir}/node.crt"
        keyfile  = "${local.tls_dir}/node.key"
      }
      etcd3 = {
        hosts    = join(",", [for peer in var.nodes : "${peer.private_ip}:2379"])
        protocol = "https"
        cacert   = "${local.tls_dir}/ca.crt"
        cert     = "${local.tls_dir}/node.crt"
        key      = "${local.tls_dir}/node.key"
      }
      bootstrap = {
        dcs = {
          ttl                     = 30
          loop_wait               = 5
          retry_timeout           = 5
          synchronous_mode        = "quorum"
          synchronous_mode_strict = true
          synchronous_node_count  = 1
          check_timeline          = true
          postgresql = {
            use_pg_rewind = false
            parameters = {
              fsync                  = "on"
              full_page_writes       = "on"
              synchronous_commit     = "on"
              wal_level              = "replica"
              max_wal_senders        = 10
              max_replication_slots  = 10
              max_slot_wal_keep_size = "2GB"
            }
          }
        }
        initdb         = ["data-checksums", { encoding = "UTF8" }]
        post_bootstrap = "/usr/local/libexec/create-signer-database"
      }
      postgresql = {
        use_unix_socket = true
        listen          = "${node.private_ip}:5432"
        connect_address = "${node.private_ip}:5432"
        data_dir        = "${local.data_dir}/data"
        bin_dir         = "/usr/bin"
        pgpass          = "/run/postgresql/pgpass"
        authentication = {
          superuser = { username = "postgres" }
          replication = {
            username    = "replicator"
            sslmode     = "verify-full"
            sslrootcert = "${local.tls_dir}/ca.crt"
          }
        }
        parameters = {
          unix_socket_directories  = "/run/postgresql"
          password_encryption      = "scram-sha-256"
          ssl                      = "on"
          ssl_min_protocol_version = "TLSv1.2"
          ssl_cert_file            = "${local.tls_dir}/node.crt"
          ssl_key_file             = "${local.tls_dir}/node.key"
        }
        pg_hba = concat(
          ["local all postgres peer"],
          [for peer in var.nodes : "hostssl replication replicator ${peer.private_ip}/32 scram-sha-256"],
          # The security group limits TCP clients. The deployment creates the signer role.
          ["hostssl signer signer 0.0.0.0/0 scram-sha-256"]
        )
      }
      watchdog = {
        mode          = "required"
        device        = "/dev/watchdog"
        safety_margin = -1
      }
    }
  }

  cloud_init = {
    for name, node in var.nodes : name => {
      write_files = concat([
        { path = "/etc/signer-postgres/etcd.yml", content = jsonencode(local.etcd[name]), permissions = "0644", owner = "root:root" },
        { path = "/etc/signer-postgres/patroni.yml", content = jsonencode(local.patroni[name]), permissions = "0644", owner = "root:root" }
        ], [for destination, source in {
          "/etc/systemd/system/signer-etcd.service"                 = "files/signer-etcd.service"
          "/etc/systemd/system/signer-postgres.service"             = "files/signer-postgres.service"
          "/usr/local/libexec/check-signer-postgres-host"           = "files/check-host.sh"
          "/usr/local/libexec/start-signer-postgres"                = "files/start.sh"
          "/usr/local/libexec/create-signer-database"               = "files/create-database.sh"
          "/usr/local/libexec/install-signer-postgres-dependencies" = "files/install-dependencies.sh"
        } : { path = destination, content = file("${path.module}/${source}"), permissions = endswith(destination, ".service") ? "0644" : "0755", owner = "root:root" }],
        [
          { path = "/etc/udev/rules.d/99-signer-watchdog.rules", content = "KERNEL==\"watchdog*\", OWNER=\"postgres\", GROUP=\"postgres\", MODE=\"0600\"\n", permissions = "0644", owner = "root:root" },
          { path = "/etc/modules-load.d/signer-postgres.conf", content = "softdog\n", permissions = "0644", owner = "root:root" },
          { path = "/etc/modprobe.d/signer-postgres.conf", content = "options softdog soft_noboot=0 soft_panic=0 nowayout=0\n", permissions = "0644", owner = "root:root" }
        ]
      )
      runcmd = [["/usr/local/libexec/start-signer-postgres"]]
    }
  }
}
