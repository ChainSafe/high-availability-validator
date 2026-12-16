# Disposable test network

One VPC, one or three caller-selected AZs, public routes, and a private temporary SSM transfer bucket.
The deployment owns host security groups and Elastic IPs. This module grants no public ingress.
An existing same-account bootstrap admin role and root can use the unversioned, encrypted bucket;
objects expire after one day, and destroy empties it. No NAT gateway or SSH bastion.
This is test plumbing, not the future private production network.
