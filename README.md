# Counter-Battery (Working Title)

A 3D turn-based modern artillery duel built with **Three.js**, featuring shoot-and-scoot positioning, MLRS salvos, and counter-battery radar.

- **Spec**: [#20 Spec: Counter-Battery v1 MVP](https://github.com/NullCoderException/counter-battery/issues/20) and its sub-issues.
- **Domain language**: [GLOSSARY.md](./GLOSSARY.md). **Decisions**: [docs/adr/](./docs/adr/).
- [DESIGN.md](./DESIGN.md) is the original design draft, kept for history and superseded by the above.

## Development

```sh
npm ci
npm run dev        # local dev server
npm run typecheck  # strict TypeScript checks (app + sim)
npm test           # Vitest (includes the architecture seam guardrail)
npm run build      # typecheck + production build
npm run balance    # headless balance harness: scripted players vs. the Fair AI (not part of npm test)
```

`npm run balance` prints win/draw/loss/unfinished rates, match length, contact rates, damage per turn, and AI held-fire rate per difficulty and player profile. See `npm run balance -- --list-rulesets` and the options at the top of `scripts/balance/main.ts`; reports live in [docs/balance/](./docs/balance/).

GitHub Actions CI (`.github/workflows/ci.yml`) runs `typecheck`, `test`, and `build` on every PR and push to `main`; CI must be green before merge.
