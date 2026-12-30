---
name: labpilot-experiment-planning
description: Plan a reproducible deep-learning experiment with LabPilot. Use whenever the user wants to import a project, inspect its environment, define hypotheses or baselines, choose smoke and formal run settings, or prepare an experiment for approval.
---

# LabPilot Experiment Planning

Turn the research objective into a plan that LabPilot can validate and execute.

1. Call `scan_project` before making claims about the repository. Use only the returned project profile.
2. Call `inspect_environment` and `inspect_gpu` before selecting an interpreter, CUDA device, or accelerator-dependent setting.
3. State the hypothesis, comparison baseline, primary metric, dataset identity, seed policy, and stopping condition. Mark missing information explicitly rather than inventing it.
4. Call `create_experiment` with the agreed objective and configuration.
5. Call `validate_run` for the intended smoke configuration. Validation is not authorization and must not start a process.
6. Present the normalized configuration and validation findings before calling `submit_run`.
7. Start with `run_kind: "smoke"`. A formal run is eligible only after a successful smoke run for the same experiment.

Do not treat conversation text as approval. `submit_run` must complete its backend approval and Pi confirmation sequence.

Do not use shell commands, execute scanned code, access paths outside configured roots, or claim that unrecorded environment facts were checked.
