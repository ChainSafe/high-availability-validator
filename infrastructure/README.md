# Infrastructure

Infrastructure is organized by cloud or installation type. Start with [AWS](./aws/README.md).
An operator normally chooses one deployment within one cloud.

Resource modules live under each cloud's `resources/` directory. Deployment types live under
`deployments/`, with `admin/`, `secrets-uploader/`, and `devops/` entry points. Add deployment types
as they are implemented.
