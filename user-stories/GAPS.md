# Catalogue gaps and discrepancies

The source review found no written product decision record that conflicts with the current guide,
CLI or skill behavior documented here. The repository is a conventions and review-tool repository,
so this catalogue records tool and human-review boundaries rather than application screens.

The changed-file runner only executes checks this repository configures: native JavaScript/JSON
syntax, Git whitespace and its test scripts. Formatter, lint, type-check and documentation-build
steps remain explicit skips until configured; a skip is not evidence that such a gate passed.

No unresolved product decision was identified for this initial catalogue. The handoffs and limits
listed in [REFERENCE](REFERENCE.md#shared-behavior-and-handoffs) are current behavior boundaries,
not missing features or requests to change the tools.
