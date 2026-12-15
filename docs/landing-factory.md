# Landing Factory — bounded enhancement (first increment)

This extends the existing WOW capability, not a second generator. The native and OpenPage create paths remain unchanged in interface; the OpenPage prompt adds content-first art direction and conversion/accessibility guidance.

## Use on an existing OpenPage JSON configuration

```sh
node scripts/landing-factory.mjs audit site.json
node scripts/landing-factory.mjs enhance site.json edits.json > review.json
node scripts/landing-factory.mjs redesign site.json edits.json > review.json
node scripts/landing-factory.mjs convert site.json edits.json > review.json
npm run test:ui-registry
```

Edits are explicit, reviewed instructions, for example:

```json
[
  {"screenIndex":0,"blockId":"hero-1","variant":"split","copy":{"headline":"A verified value proposition"}}
]
```

Screen index 0 is the root blocks array; subsequent indexes refer to pages in their existing order. The CLI writes a candidate and before/after static audit to stdout; it does not overwrite the input, deploy, execute commands, install packages or call a model. Copy edits require review for factual accuracy; conversion mode only changes allowed text fields, not variant or CTA destinations. Redesign is currently bounded to existing supported variants, not a full replacement. Existing theme, block identities/order, routes, proof, assets and CTA destinations are preserved. Invalid or duplicate edits fail closed. No result grants publication permission. Existing native-template or arbitrary HTML/code repositories are not yet supported by this structured enhancement adapter.

## Reuse-first (RAIDER)

- Adopt existing AppFactory WOW planning, source/adapter registries and native OpenPage JSON config.
- Learn from Atelier Web (brand/story/CRO review), Impeccable (critique/polish), Marketing Skills (conversion copy), UI/UX Pro Max (design intelligence). Registered as research-only; license evidence unverified; no copied code, external packages, agents or runtime network dependencies.
- Existing Magic UI remains reference-only. Do not bypass central review policy.
- Build only the missing deterministic configuration audit and bounded patch contract.

## Qualification

Static findings are not scores, conversion lifts or visual QA. Run the existing WOW workflow in the actual consumer: inspect real desktop/mobile renders, keyboard/CTA, reduced motion, accessibility, performance and build. Review before publishing. See [visual QA](../skills/wow-frontend/references/visual-qa.md).

Next integration boundary: model-backed proposal generation from verified product brief + actual consumer evidence, native-manifest adapter and reusable browser proof gate. None is claimed as implemented in this increment.
