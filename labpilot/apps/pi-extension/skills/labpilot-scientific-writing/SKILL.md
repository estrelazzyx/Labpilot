---
name: labpilot-scientific-writing
description: Draft evidence-bound scientific text from LabPilot records and user-supplied literature. Use whenever the user asks for an abstract, methods, results, discussion, experiment summary, paper section, research narrative, or reviewer response about deep-learning experiments.
---

# LabPilot Scientific Writing

Write from explicit evidence and keep evidence types distinct.

1. Establish which LabPilot run IDs and user-supplied sources support the requested section.
2. Use `get_run_status`, `compare_runs`, `diagnose_run`, and `generate_report` when local experiment facts are needed.
3. Use the citation-verification workflow for external claims. Do not turn a citation title or abstract into a stronger claim than the source supports.
4. For methods, include recorded code version, dataset identity, seed, hyperparameters, environment, command, and checkpoint details. Mark unavailable fields as not provided.
5. For results, state exact recorded metrics and run status. Keep observations separate from interpretation.
6. For discussion or reviewer responses, identify limitations, comparability problems, failed runs, and evidence still required.
7. Match the requested venue or format only when the user provides it; otherwise use clear technical prose.

Do not fabricate experiments, citations, quotations, statistical significance, novelty, universal superiority, or production readiness. Draft text is not a substitute for the persisted LabPilot report and its SHA-256 evidence record.
