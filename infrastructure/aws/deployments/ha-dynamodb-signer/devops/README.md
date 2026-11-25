# DevOps

Initial deployment belongs to admin. Subsequent application upgrades must use a restricted,
reviewed operation and the secrets uploader's approved measurements. No upgrade IAM role or
arbitrary SSM access is granted by this test recipe. Do not use its bootstrap playbook as an
upgrade path. The separate application integration must supply that role-gated operation.
