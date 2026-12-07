# Agent instructions

This repository follows the Trigenys RAIDER engineering standard.

Changes must remain reusable, configuration-driven, non-regressive, testable and easy to adopt. Prefer stable Android/Jetpack APIs. Do not add a second library when an existing dependency already owns the capability.

Before risky changes, review `docs/engineering/lessons-learned.md`. Significant failures or near misses require a root-cause note and a proportionate prevention mechanism.

UI changes must keep Compose previews representative and must update or verify Roborazzi golden screenshots when the visual contract changes intentionally.


## Compose scope-modifier rule

Do not explicitly import `androidx.compose.foundation.layout.weight`. With the current Compose baseline, `Modifier.weight(...)` must resolve through its enclosing `RowScope` or `ColumnScope`. If Android CI and Roborazzi fail on the same Kotlin compile error, treat them as one source defect before debugging the workflows independently.

## Project and release lifecycle (TEOS APL)

For product, release or milestone work, including resuming an existing roadmap, resolve the installed TEOS `project-management` Skill and its [Adaptive Project Lifecycle v0.1 reference](https://github.com/Trigenys/trigenys-engineering-os/blob/56d6ec647c0c2cdd061483d0aad0b5a9f6d1214d/skills/project-management/references/adaptive-project-lifecycle.md). Use native Skill discovery; if absent, consult the pinned reference when accessible. Report missing evidence instead of inventing rules or silently installing tools.

Reconcile the existing roadmap, issues, dependencies and PR/CI evidence before selecting the next unblocked release-critical outcome. Preserve the approved scope, stricter product gates and human approvals; timebox research by decision and stop criterion. Record actual effort only when observable. A merged PR or green CI does not equal deployment, business acceptance or project closure. For trivial standalone tasks use only applicable controls. Do not generate a competing roadmap, overwrite local instructions, or infer authorization for production, destructive or paid actions.
