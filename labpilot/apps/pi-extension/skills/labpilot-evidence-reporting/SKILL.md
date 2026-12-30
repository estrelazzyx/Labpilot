---
name: labpilot-evidence-reporting
description: Produce an evidence-bound, reproducible LabPilot experiment report. Use whenever the user asks for a report, experiment summary, methods/results section, reproducibility record, or a factual account of one or more runs.
---

# LabPilot Evidence Reporting

Generate reports from backend records, not conversation memory.

1. Identify the run IDs included in the report.
2. Use `get_run_status`, `compare_runs`, and `diagnose_run` as needed to establish status, metrics, artifacts, and limitations.
3. Call `generate_report` to create the persisted Markdown report and retain its artifact identifier and SHA-256.
4. Preserve missing values as missing. Do not fill in dataset versions, commits, seeds, hyperparameters, hardware, or metrics from assumptions.
5. Separate method, execution evidence, results, diagnostics, limitations, and reproducibility details.
6. Quote conclusions at the strength supported by the recorded evidence.

Never state that a method beats all alternatives, is significantly innovative, or is production-ready unless independent recorded evidence directly supports that statement.
