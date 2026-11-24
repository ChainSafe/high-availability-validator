# Firewall settings

Ports the remote signer listens on and destinations it connects to. For operators; to be transcribed into the documentation. Started 2026-11-23.

Status column: **built** on the branch named, **planned** where only specified. Nothing here has been measured on EC2 yet; the hardware probe (`enclave/README.md`) checks the outbound rows.

## Where the rules apply

| Deployment | Machine that needs the rules |
| --- | --- |
| `--tee none` | The signer's host |
| `--tee nitro` | The parent instance. The enclave has no network: "Vsock … is the only channel of communication that an enclave can use" [F5]. The forwarder on the parent listens and connects on its behalf (05). |

## Inbound

| Port | Protocol | From | Default | Notes |
| --- | --- | --- | --- | --- |
| `--port`, `9000` | TCP. TLS when the bundle has a certificate; always in a TEE (06). | Validator clients; load balancer and its health checks (07) | Binds `127.0.0.1` | Set `--host` to expose it. Open only while the signer is ready. |
| `--metrics.port`, `8008` | TCP, plain HTTP | Prometheus | Off; binds `127.0.0.1` | Enable with `--metrics`; expose with `--metrics.address`. No authentication: monitoring network only. |

Nothing else listens on an IP address. The vsock ports between forwarder and enclave (5000–5002 and the two above, 05) are not IP and need no rule.

## Outbound

| Destination | Port | Needed when | Status |
| --- | --- | --- | --- |
| Time operators, key exchange (NTS-KE) | TCP 4460 | The clock is a quorum of time sources: every TEE, and any bundle with `clock` (08) | Built |
| Time operators, NTP | UDP 123. Netnod: UDP 4123. | Same | Built |
| AWS KMS, `kms.<region>.amazonaws.com` | TCP 443 | A bundle with `keyRelease.type` `aws-kms` (04). `<region>` = the region in the bundle's key ARN. One connection, at boot only. | Built (2026-11-24). Reachable without internet through an interface VPC endpoint with its private DNS name enabled: "the standard AWS KMS DNS hostname resolves to your VPC endpoint" [F4]. The signer connects to that one name only: an endpoint-specific name (`vpce-…`) and the FIPS endpoints cannot be used. |
| AWS KMS, from the operator's connected machine | TCP 443 | `aws kms create-key`, `get-public-key` with the AWS CLI. Not the signer, and not `bundle create`: that runs on an air-gapped machine and connects to nothing (04). | — |
| Bundle location: S3, Secrets Manager | TCP 443 | `s3://`, `awssm://` bundle URIs (04) | Planned (TODO 16) |
| PostgreSQL server | TCP 5432, or the port in the bundle | `store.type` `postgres` | Built, `feat/postgres-store` |
| DynamoDB, S3 as store | TCP 443 | `store.type` `dynamodb`, `s3` | Planned (TODO 11) |
| DNS resolver | UDP and TCP 53 | Any destination given by name. On Nitro the forwarder resolves. | — |
| Instance metadata, `169.254.169.254` | TCP 80 | Nitro: the forwarder reads the instance-role credentials (05a, D-a) | Built, `feat/launch-credentials` |
| Amazon Time Sync, `169.254.169.123` | NTP | Not used by the signer. The parent's own clock; probe check 4. | — |

A signer on a trusted host with a `file` store and a local bundle connects to nothing.

- Time operators change addresses: Netnod named a different NTP address at each of four key exchanges (08). Write the rules by port, not by address.
- The list of operators, with the port each uses: 08 "Time sources".
- The forwarder connects the signer to every destination it asks for: what runs in the enclave is measured and trusted, the parent is not (05). The rules on this page are the egress control.
- IPv6 is not qualified: every measurement so far used IPv4 (08).

## AWS

| Fact | Source |
| --- | --- |
| Security groups are stateful: the reply to an allowed outbound request is allowed in. | F1 |
| A new security group allows all outbound traffic and no inbound traffic. | F1 |
| Network ACLs are stateless: replies need their own inbound rule. AWS's example opens ephemeral ports `32768-65535`, and `1024-65535` "to cover the different types of clients". | F2 |
| Neither filters Amazon DNS, DHCP, instance metadata, or the Amazon Time Sync Service. | F1, F2 |
| Amazon Time Sync: `169.254.169.123`, `fd00:ec2::123`. Its NTP source smears leap seconds; so does `time.aws.com`. Not a signer time source (08). | F3 |

Security group for a Nitro parent, minimum:

| Direction | Rule |
| --- | --- |
| Inbound | TCP `--port` from the validator clients or the load balancer |
| Inbound | TCP `--metrics.port` from Prometheus, if enabled |
| Outbound | TCP 4460, UDP 123, UDP 4123 to `0.0.0.0/0` |
| Outbound | TCP 443 to KMS and the bundle location, or to their VPC endpoints |
| Outbound | TCP to the store |

With a custom network ACL, add inbound UDP from source ports 123 and 4123, and inbound TCP from source ports 4460 and 443, to the ephemeral range.

## Open

| # | Question | How |
| --- | --- | --- |
| 1 | Does the path from an EC2 instance to the internet carry UDP 123? One test network dropped it while UDP 4123 passed (08). | Probe check 4b |
| 2 | NAT gateway or public address for the parent: either works for outbound; which one the deployment uses | Infrastructure |
| 3 | Ports of the GCP and Azure deployments | 05b, 05c when built |

## Sources

Fetched 2026-11-23.

| # | Source |
| --- | --- |
| F1 | AWS VPC, Security groups and Security group rules — https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html, https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html |
| F2 | AWS VPC, Network ACLs and Custom network ACLs — https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html, https://docs.aws.amazon.com/vpc/latest/userguide/custom-network-acl.md |
| F3 | Amazon EC2, Set the time reference — https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configure-ec2-ntp.html, https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/set-time.md |
| F4 | AWS KMS, Connect through a VPC endpoint — https://docs.aws.amazon.com/kms/latest/developerguide/kms-vpc-endpoint.html; Create a VPC endpoint for AWS KMS (private DNS name) — https://docs.aws.amazon.com/kms/latest/developerguide/vpce-create-endpoint.html. Fetched 2026-11-24. |
| F5 | AWS Nitro Enclaves, Concepts — https://docs.aws.amazon.com/enclaves/latest/user/nitro-enclave-concepts.html |
