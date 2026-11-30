# Security Policy

## Supported versions

Fast Chat is pre-1.0. Security fixes target the latest `master`; older commits and forks are not supported.

## Reporting a vulnerability

Please do **not** open a public issue for a security problem.

Use GitHub's private vulnerability reporting:

<https://github.com/i-panov/fast_chat/security/advisories/new>

If private reporting is unavailable, contact the maintainer through the GitHub profile <https://github.com/i-panov> and ask for a private channel before sharing details.

Include as much as you can:

- the affected commit or version;
- the deployment mode (self-hosted binary, systemd, reverse proxy);
- a description of the impact and the attacker's capabilities;
- reproduction steps or a proof of concept;
- logs or a trace, with secrets and personal data removed.

## Scope

In scope:

- end-to-end encryption: key handling, message and file encryption, backup, local lock;
- authentication and sessions, device keys, passwordless email codes;
- federation: request signatures, replay protection, SSRF, forged peer data, catch-up;
- file upload and download paths, MIME handling, path traversal;
- the Bot API and bot permissions;
- admin actions, bans and session revocation;
- the web client: XSS, CSP, service worker, offline storage.

Out of scope:

- a self-hosted instance without TLS or with a misconfigured reverse proxy;
- plaintext data in server-mode bot chats (documented by design);
- denial of service without a concrete amplification or resource-exhaustion vector;
- social engineering and physical access;
- vulnerabilities in third-party dependencies that are already reported upstream (we still appreciate a heads-up).

## Disclosure

We aim to acknowledge a report within a few days, agree on a fix and a disclosure date, and credit the reporter unless they prefer to stay anonymous. Please give us a reasonable window to ship a fix before publishing details.
