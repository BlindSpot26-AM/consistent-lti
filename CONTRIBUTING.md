# Contributing

Thanks for your interest in improving this LTI 1.3 template! This is a starter
boilerplate, so contributions that keep it small, secure, and easy to fork are
the most welcome.

## Getting started

1. Fork and clone the repo.
2. Install dependencies:
   ```bash
   cd lti-server && npm install
   cd ../ui-client && npm install
   ```
3. Copy the env example and set a strong `LTI_KEY`:
   ```bash
   cp lti-server/.env.example lti-server/.env
   ```
4. Run the stack with `docker-compose up --build` (see the README for the full
   LMS setup, including the required HTTPS tunnel).

## Before opening a PR

- `ui-client`: `npm run build` succeeds and `npx tsc --noEmit` is clean.
- `lti-server`: `node --check src/index.js` passes and an LTI launch works
  end-to-end against at least one LMS (Canvas or Moodle).
- No secrets, `.env` files, or build artifacts are committed.
- Update the README and `.env.example` when you add or change configuration.

## Commit style

Use [Conventional Commits](https://www.conventionalcommits.org/), e.g.
`feat(server): add Names and Roles service` or `fix(ui): wrap launch view in Suspense`.

## Reporting bugs

Open an issue using the bug report template. Include the LMS and version, the
component affected, and relevant server logs (with secrets redacted).
