# MotoOps

**The intelligent workshop for motorcycle owners.**

MotoOps helps individual riders manage multiple motorcycles, maintenance schedules, repairs, modifications, parts, preferred suppliers, workshop sessions, and eventually expedition readiness. AI is an optional interaction layer, not a dependency for core operations.

## Product scope

The primary user is a private motorcycle owner, including riders who do their own maintenance. Supplier and professional workshop portals, advertising, and a marketplace are **out of scope** for the initial product.

## Proposed technology

- React + TypeScript + Vite, shadcn/ui
- NestJS GraphQL code-first API
- PostgreSQL + Drizzle ORM
- Embedded AI assistant with shared application-service tools; future external MCP interface
- pnpm monorepo, Docker Compose for local development
- AWS infrastructure defined with Terraform and deployed through GitHub Actions

All choices are proposals until architecture decision records are approved. Local development must work without AWS credentials and core functionality must work without an AI provider.

## Project execution

Work is organized into small, independently reviewable GitHub issues. Each issue should specify dependencies, exact scope, acceptance criteria, tests, and explicit exclusions. Agents work on dedicated branches and open PRs; they must never merge, run `terraform apply`, deploy to production, or modify live AWS resources without owner approval.

Start with the foundation and architecture/cost decisions before implementation or provisioning. See GitHub Issues for the execution roadmap.
