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

Screen index 0 is the root blocks array; subsequent indexes refer to pages in their existing order. The CLI writes a candidate and before/after static audit to stdout; it does not overwrite the input, deploy, execute commands, install packages or call a model. Copy edits require review for factual accuracy; conversion mode only changes allowed text fields, not variant or CTA destinations. Redesign is currently bounded to existing supported variants, not a full replacement. Existing theme, block identities/order, routes, proof, assets and CTA destinations are preserved. Invalid or duplicate edits fail closed. No result grants publication permission. Arbitrary HTML/code repositories are not supported by this structured enhancement adapter. Native AppFactory manifest v2 has a separate adapter below.

## Reuse-first (RAIDER)

- Adopt existing AppFactory WOW planning, source/adapter registries and native OpenPage JSON config.
- Learn from Atelier Web (brand/story/CRO review), Impeccable (critique/polish), Marketing Skills (conversion copy), UI/UX Pro Max (design intelligence). Registered as research-only; license evidence unverified; no copied code, external packages, agents or runtime network dependencies.
- Existing Magic UI remains reference-only. Do not bypass central review policy.
- Build only the missing deterministic configuration audit and bounded patch contract.

## Qualification

Static findings are not scores, conversion lifts or visual QA. Run the existing WOW workflow in the actual consumer: inspect real desktop/mobile renders, keyboard/CTA, reduced motion, accessibility, performance and build. Review before publishing. See [visual QA](../skills/wow-frontend/references/visual-qa.md).

## AI-assisted proposals (OpenPage and native v2)

The authenticated OpenPage endpoint is implemented in [OpenPage PR #13](https://github.com/Trigenys/appfactory-openpage-engine/pull/13). After that endpoint is deployed, configure the trusted service's HTTPS URL ending in /api/appfactory-enhance as OPENPAGE_ENHANCE_URL and inject the existing OPENPAGE_API_TOKEN securely through the environment. Never check it into a repository.

```sh
node scripts/landing-factory.mjs propose site.json verified-brief.txt enhance > review.json
```

Only editable text, allowed variants, audit findings and the supplied brief are sent; native manifests permit copy edits and, only in redesign mode, an existing design recipe. Do not put secrets or private customer data in briefs. Returned edits pass the same deterministic validator; invalid edits and provider failures are explicit errors. No media enrichment or silent generation fallback is used.

## Native template v2

The same CLI automatically detects schemaVersion 2 in appfactory.json. For audit and reviewed copy edits, use the same commands with this native edit format:

```json
[{"section":"hero","copy":{"title":"A verified value proposition"}}]
```

Existing CTA, brand, design, route, sections and proof are preserved, and duplicated legacy hero/finalCta aliases remain synchronized. Inconsistent aliases fail closed. Native redesign additionally allows the existing corporate/luxury/saas recipes and reviewed density changes, without changing brand tokens, routes, or CTA. AI may propose a recipe only in explicit redesign mode. The same propose command also supports appfactory.json, using the same authenticated endpoint and a native-specific allowlist. Always validate against the consumer's full schema and build.

## Browser proof

Reuse the existing [Project Automation visual QA workflow](https://github.com/EagleFox31/appfactory-project-automation/blob/main/docs/reusable-visual-qa.md) rather than creating a second browser runner. Qualification must be executed in the actual consumer with a reviewed SHA, real CTA selector and budgets; this code change does not attest to any rendered production page.

## Central OIDC proposal broker

POST /engines/landing/propose accepts the bounded proposal payload, behind the same protected main-branch, exact-workflow OIDC gate as project provisioning. The server derives the OpenPage enhancement endpoint from the configured generator origin, forwards the existing Worker-only OpenPage token, refuses redirects, caps request/response sizes, and revalidates the proposed edits. The caller still applies its format-specific validator; nothing is published.

For authorized central workflows set APPFACTORY_LANDING_PROPOSAL_URL to the trusted AppFactory HTTPS endpoint and APPFACTORY_OIDC_TOKEN to the short-lived OIDC token (audience appfactory-api). Do not give consumer repositories the OpenPage service secret. Direct OpenPage mode remains available for authorized operators. This route does not broaden OIDC access to arbitrary consumer workflows.

The native template pilot uses the existing Project Automation browser gate in [template PR #8](https://github.com/Trigenys/appfactory-landing-template/pull/8). Its demo CTA contract is scoped to the template; actual products must adopt their own route and CTA contract.
