---
name: labpilot-safe-code-change
description: Modify experiment code through LabPilot's controlled patch pipeline. Use whenever the user asks to fix training code, change a model or configuration file, test a proposed edit, apply an approved patch, or roll back a LabPilot-managed change.
---

# LabPilot Safe Code Change

Follow the complete backend-enforced pipeline:

1. Call `analyze_code` for the project-relative file.
2. Explain the problem with a concrete failure or behavior trace and propose the smallest change.
3. Call `propose_patch`, then `preview_patch`. Present the unified diff before validation.
4. Call `validate_patch`, then `test_patch`, then `smoke_patch` in that order. Do not treat static validation or unit tests as a substitute for the smoke gate.
5. Call `apply_patch` only after all gates pass and the user can review the separate Pi approval dialog.
6. Use `rollback_patch` only for a LabPilot-applied patch and only through its own approval flow.

Never edit the project directly, expose stored full-file content fields, bypass hash checks, run arbitrary shell, or treat chat confirmation or UI confirmation alone as backend authorization. Review only the bounded patch metadata and unified diff returned by the API.
