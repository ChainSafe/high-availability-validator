# Infrastructure

Infrastructure is organized by cloud or installation type. Start with [AWS](./aws/README.md).
An operator normally chooses one deployment within one cloud.

Resource modules live under each cloud's `resources/` directory. Deployment directories live
beside `resources/` and compose those modules. Add deployments as they are implemented.
