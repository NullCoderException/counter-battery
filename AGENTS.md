# Counter-Battery

## Git & PR workflow

- **Conventional Commits**: Use [Conventional Commits](https://www.conventionalcommits.org/) for all commit messages (e.g., `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, with an optional scope like `feat(sim): ...`).
- **Pull Requests for ticket changes**: Whenever completing a ticket that includes repository changes, work on a branch and open a Pull Request against `main` referencing the ticket rather than committing directly to `main`.

## Agent skills

### Issue tracker

Issues and specs are tracked as GitHub Issues on `NullCoderException/counter-battery` via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
