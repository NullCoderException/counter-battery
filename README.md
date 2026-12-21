# Counter-Battery (Working Title)

A 3D turn-based modern artillery duel built with **Three.js**, featuring shoot-and-scoot positioning, MLRS salvos, and counter-battery radar.

- **Spec**: [#20 Spec: Counter-Battery v1 MVP](https://github.com/NullCoderException/counter-battery/issues/20) (complete).
- **Roadmap**: [#58 Post-v1 roadmap](https://github.com/NullCoderException/counter-battery/issues/58) and its sub-issues.
- **Domain language**: [GLOSSARY.md](./GLOSSARY.md). **Decisions**: [docs/adr/](./docs/adr/).
- [DESIGN.md](./DESIGN.md) is the original design draft, kept for history and superseded by the above.

**Play it**: <https://nullcoderexception.github.io/counter-battery/> (the latest `main`).

## Development

```sh
npm ci
npm run dev        # local dev server
npm run typecheck  # strict TypeScript checks (app + sim)
npm test           # Vitest (includes the architecture seam guardrail)
npm run build      # typecheck + production build
npm run test:e2e   # Playwright headless-Chromium WebGL smoke test (separate from Vitest)
npm run balance    # headless balance harness: scripted players vs. the Fair AI (not part of npm test)
```

`npm run balance` prints win/draw/loss/unfinished rates, match length, contact rates, damage per turn, and AI held-fire rate (split into Scoot-only and no-shot turns, with the no-shot reason) per difficulty and player profile. See `npm run balance -- --list-rulesets` and the options at the top of `scripts/balance/main.ts`; reports live in [docs/balance/](./docs/balance/).

`npm run test:e2e` builds the app, serves it with `vite preview` on port 5174, and drives it in headless Chromium with SwiftShader WebGL: it starts a seeded match from the Match-Start modal, fires one Howitzer shot, plays one AI turn, mounts every `?fixture=` route, and clicks through the `?fixture=audio` soundboard, failing on any page error or `console.error`. Install the browser once with `npx playwright install --with-deps chromium`, or point `PW_CHROMIUM_PATH` at an existing Chromium binary. Tracing is off by default.

GitHub Actions CI (`.github/workflows/ci.yml`) runs `typecheck`, `test`, and `build` on every PR and push to `main`, then the Playwright smoke test as a separate `e2e` job; CI must be green before merge.

### Deployment

Every push to `main` that passes CI is published to GitHub Pages by the `deploy` job in the same workflow, using the build the smoke test ran against. This needs **Settings → Pages → Source** set to **GitHub Actions** (a one-time step). The Vite `base` is relative (`./`), so the build works under the `/counter-battery/` path as well as at a domain root.
