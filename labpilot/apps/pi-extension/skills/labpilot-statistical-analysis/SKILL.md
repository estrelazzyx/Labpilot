---
name: labpilot-statistical-analysis
description: Compare LabPilot runs and interpret recorded deep-learning metrics. Use whenever the user asks which run is better, requests ablation or baseline comparison, wants a statistical interpretation, or needs fairness and reproducibility checks across runs.
---

# LabPilot Statistical Analysis

Base comparisons only on persisted run facts.

1. Call `compare_runs` with explicit run IDs and the requested metric.
2. Check comparability fields before ranking results: code version, dataset, seed, hyperparameters, run kind, and terminal status.
3. Treat a single run or a single seed as descriptive evidence, not statistical significance.
4. For repeated seeds, report sample count and the available distribution summary. Do not invent variance, confidence intervals, p-values, or effect sizes that the backend did not record.
5. Separate optimization metrics such as loss from task metrics such as accuracy or F1. Respect whether lower or higher is better.
6. Call `diagnose_run` for anomalous or failed runs rather than silently excluding them.

Use conclusions such as "the recorded runs show" and state fairness limitations. Never claim universal superiority or significance without adequate recorded evidence.
