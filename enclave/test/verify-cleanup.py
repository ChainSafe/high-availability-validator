#!/usr/bin/env python3
"""Verify saved qualification identities directly in AWS after logged destruction."""
import argparse
import datetime
import importlib.util
import json
import os
import re
from pathlib import Path

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, required=True)
    parser.add_argument("--bucket", required=True)
    parser.add_argument("--key", help="Optional test key ARN, expected PendingDeletion")
    args = parser.parse_args()
    host = json.loads((args.evidence / "aws-host.json").read_text())
    companions = json.loads((args.evidence / "aws-companions.json").read_text())
    network = json.loads((args.evidence / "network-implicit.json").read_text())
    deployment = next(tag["Value"] for tag in host["Tags"] if tag["Key"] == "Deployment")
    assert deployment.startswith("test-nitro-")
    account = os.environ.get("AWS_EXPECTED_ACCOUNT_ID", "")
    region = os.environ.get("AWS_REGION", "")
    assert re.fullmatch(r"[0-9]{12}", account), "Set AWS_EXPECTED_ACCOUNT_ID explicitly"
    assert re.fullmatch(r"[a-z]{2}(?:-[a-z]+)+-[0-9]+", region), "Set AWS_REGION explicitly"
    session = boto3.Session(region_name=region)
    config = Config(connect_timeout=10, read_timeout=30, retries={"total_max_attempts": 3, "mode": "standard"})
    assert session.client("sts", config=config).get_caller_identity()["Account"] == account
    ec2 = session.client("ec2", config=config)
    iam = session.client("iam", config=config)
    s3 = session.client("s3", config=config)
    rows = []

    def absent(kind, identity, call, **kwargs):
        row = {"kind": kind, "id": identity}
        try:
            response = call(**kwargs)
            row.update(ok=False, observed="still returned by AWS")
            if kind == "instance":
                states = [item["State"]["Name"] for group in response["Reservations"] for item in group["Instances"]]
                row.update(ok=all(state == "terminated" for state in states), states=states)
        except ClientError as error:
            code = error.response["Error"]["Code"]
            row.update(ok="notfound" in code.lower() or code in ("404", "NoSuchEntity", "NoSuchBucket"), awsError=code)
        rows.append(row)

    absent("instance", host["InstanceId"], ec2.describe_instances, InstanceIds=[host["InstanceId"]])
    absent("VPC", host["VpcId"], ec2.describe_vpcs, VpcIds=[host["VpcId"]])
    absent("subnet", host["SubnetId"], ec2.describe_subnets, SubnetIds=[host["SubnetId"]])
    for disk in host["BlockDeviceMappings"]:
        identity = disk["Ebs"]["VolumeId"]
        absent("EBS", identity, ec2.describe_volumes, VolumeIds=[identity])
    for interface in host["NetworkInterfaces"]:
        identity = interface["NetworkInterfaceId"]
        absent("ENI", identity, ec2.describe_network_interfaces, NetworkInterfaceIds=[identity])
    for address in companions["addresses"]:
        identity = address["AllocationId"]
        absent("EIP", identity, ec2.describe_addresses, AllocationIds=[identity])
    for group in companions["groups"]:
        identity = group["GroupId"]
        absent("security group", identity, ec2.describe_security_groups, GroupIds=[identity])
    for rule in companions["rules"]:
        identity = rule["SecurityGroupRuleId"]
        absent("security group rule", identity, ec2.describe_security_group_rules, SecurityGroupRuleIds=[identity])
    gateways = set()
    for table in network["tables"]:
        identity = table["RouteTableId"]
        absent("route table", identity, ec2.describe_route_tables, RouteTableIds=[identity])
        gateways.update(route["GatewayId"] for route in table["Routes"] if route.get("GatewayId", "").startswith("igw-"))
    for gateway in gateways:
        absent("internet gateway", gateway, ec2.describe_internet_gateways, InternetGatewayIds=[gateway])
    for acl in network["acls"]:
        identity = acl["NetworkAclId"]
        absent("network ACL", identity, ec2.describe_network_acls, NetworkAclIds=[identity])
    absent("S3 transfer bucket", args.bucket, s3.head_bucket, Bucket=args.bucket)
    role = deployment + "-parent"
    absent("IAM role", role, iam.get_role, RoleName=role)
    absent("IAM instance profile", role, iam.get_instance_profile, InstanceProfileName=role)
    retained = []
    if args.key:
        metadata = session.client("kms", config=config).describe_key(KeyId=args.key)["KeyMetadata"]
        retained.append({"arn": metadata["Arn"], "state": metadata["KeyState"], "deletionDate": metadata.get("DeletionDate"),
                         "ok": metadata["KeyState"] == "PendingDeletion"})
    result = {"checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(), "resources": rows, "retained": retained,
              "ok": all(row["ok"] for row in rows + retained),
              "dependentRemoval": "Rules, associations, routes, inline policies and host files disappear with their verified-absent owners."}
    (args.evidence / "cleanup.json").write_text(json.dumps(result, indent=2, default=str) + "\n")
    if result["ok"]:
        root = Path(__file__).resolve().parents[2]
        spec = importlib.util.spec_from_file_location("journal", root / "infrastructure/aws/tools/log-terraform.py")
        journal = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(journal)
        journal.append(deployment, "cleanup verified", "AWS resources and dependent artifacts", f"{len(rows)} direct checks; evidence={args.evidence}/cleanup.json; host images, archives and temporary runtime files removed with root EBS")
        for item in retained:
            journal.append(deployment, "retained until " + str(item["deletionDate"]), "Test KMS key", item["arn"] + "; PendingDeletion; mandatory seven-day waiting period")
    print(json.dumps(result, indent=2, default=str))
    if not result["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
