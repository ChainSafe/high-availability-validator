# Infrastructure

Public deployment code and operating instructions for running the remote signer in an operator's
own environment. Start with [AWS](aws/README.md).

Reusable modules describe resources. Deployment roots compose a concrete topology. Ansible
configures the hosts after Terraform. Tests and example inputs are committed; installation
configuration, state, credentials, inventories, lifecycle records and run output belong to the
operator. No deployment assumes a project-owned AWS account, bucket or login profile.
