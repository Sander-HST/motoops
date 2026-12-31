# TorqueTend

Motorcycle maintenance, repairs, modifications, parts, suppliers and workshop planning for private riders, with an optional AI assistant.

React/TypeScript frontend, NestJS GraphQL API, Drizzle and PostgreSQL. AWS Aurora Serverless v2 and the Lambda/Cognito integration are the agreed direction; live compatibility and deployment require validation.

## Development

Node.js 24.22.1, Corepack and Docker.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @torque-tend/web dev
```

See [local development](docs/local-development.md) for API, database, authentication and test setup. Use synthetic data only.

```sh
corepack pnpm lint
corepack pnpm format:check
corepack pnpm typecheck
corepack pnpm test
corepack pnpm test:e2e
corepack pnpm build
```

## Documentation

- [Architecture and decisions](docs/architecture.md)
- [AWS hosting and deployment contract](docs/aws-hosting.md)
- [Aurora validation](docs/aurora-validation.md)
- [User guide](docs/user-guide.md)
- [Contributing and agent instructions](AGENTS.md)

Never provision or deploy without owner approval.
