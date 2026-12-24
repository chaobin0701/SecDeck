# Contributing to SecDeck

Thank you for your interest in contributing to **SecDeck**!

## Compliance & Scope

SecDeck is built exclusively for **authorized security assessments, penetration testing, code auditing, and defensive research**. Please read [SECURITY.md](SECURITY.md) before submitting code, agents, or skills.

Contributions containing jailbreak prompts, unauthorized attack templates, malware payloads, or real credentials/IPs will be rejected.

## Development Setup

1. Ensure you have **Node.js >= 22.19.0**, **pnpm 11.x**, and **Docker Compose** installed.
2. Fork and clone the repository:
   ```sh
   pnpm install --frozen-lockfile
   pnpm setup
   pnpm db:up
   pnpm db:migrate
   pnpm dev
   ```
3. Run checks before opening a PR:
   ```sh
   pnpm typecheck
   pnpm test
   pnpm build
   ```

## Pull Request Guidelines

- Keep PRs focused on a single feature, fix, or documentation improvement.
- Update or add unit tests when changing backend logic, tool contracts, or `defaults/` presets.
- Never commit `.env`, local `data/`, `output/`, or real target/customer data.
- Describe the motivation, changes, and verification steps clearly in the PR template.

## Reporting Security Vulnerabilities

Do **not** open a public issue for security vulnerabilities in SecDeck itself. Follow the private disclosure instructions in [SECURITY.md](SECURITY.md).
