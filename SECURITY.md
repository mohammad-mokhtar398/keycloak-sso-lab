# Security Policy

## Scope

This repository is a **local learning lab**. It ships with demo users and default passwords on purpose, so anyone can run it with one command. Those values are public and are not a vulnerability.

The lab is designed to stay on your own machine:

- Every port is bound to `127.0.0.1`, so nothing is reachable from your network
- Keycloak runs in `start-dev` mode with an in-memory database
- Secrets can be overridden through `.env` (see `.env.example`); `.env` is git-ignored

**Do not deploy this setup to a server or expose it to the internet.** See *Lab vs. production* in the README for what a real deployment needs.

## Reporting a vulnerability

If you find a real security problem, for example in how the demo app handles OIDC (token validation, session handling, redirects), please report it privately:

1. Go to the **Security** tab of this repository
2. Click **Report a vulnerability**

Please don't open a public issue for security problems. I aim to reply within 7 days.

## What's in place

- Secret scanning with push protection, plus a gitleaks scan on every push and weekly
- Dependabot alerts and weekly update PRs for container images and GitHub Actions
- GitHub Actions pinned to commit SHAs, with read-only workflow permissions
- Protected `main` branch: no force pushes, no deletion
