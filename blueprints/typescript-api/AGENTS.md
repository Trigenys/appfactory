# Agent instructions

This repository follows the Trigenys RAIDER engineering standard.

Changes must remain reusable, configuration-driven, provider-agnostic where practical, idempotent when remote or durable state is reconciled, non-regressive, least-privilege, testable and adoptable by existing consumers.

Before risky changes, review `docs/engineering/lessons-learned.md`. Significant failures or near misses require a root-cause note and a proportionate prevention mechanism.

Keep transport, persistence and provider adapters behind explicit boundaries so the domain core remains testable without infrastructure.

## Project and release lifecycle (TEOS APL)

For product, release or milestone work, including resuming an existing roadmap, resolve the installed TEOS `project-management` Skill and its [Adaptive Project Lifecycle v0.1 reference](https://github.com/Trigenys/trigenys-engineering-os/blob/56d6ec647c0c2cdd061483d0aad0b5a9f6d1214d/skills/project-management/references/adaptive-project-lifecycle.md). Use native Skill discovery; if absent, consult the pinned reference when accessible. Report missing evidence instead of inventing rules or silently installing tools.

Reconcile the existing roadmap, issues, dependencies and PR/CI evidence before selecting the next unblocked release-critical outcome. Preserve the approved scope, stricter product gates and human approvals; timebox research by decision and stop criterion. Record actual effort only when observable. A merged PR or green CI does not equal deployment, business acceptance or project closure. For trivial standalone tasks use only applicable controls. Do not generate a competing roadmap, overwrite local instructions, or infer authorization for production, destructive or paid actions.
