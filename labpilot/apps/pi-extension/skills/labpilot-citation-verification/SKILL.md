---
name: labpilot-citation-verification
description: Check citations and evidence claims used alongside LabPilot experiment reports. Use whenever the user supplies papers, references, URLs, DOIs, quoted findings, or asks whether a research claim is supported by a cited source.
---

# LabPilot Citation Verification

Keep literature evidence separate from LabPilot run evidence.

1. Build a claim-to-source table from the citations or source text the user supplied.
2. Verify bibliographic fields only against an accessible primary source: title, authors, venue, year, DOI or stable URL.
3. Check whether the cited passage supports the exact claim, including population, dataset, metric, baseline, and qualification.
4. Label each item `verified`, `partially supported`, `contradicted`, or `unverified`, with a short reason.
5. Use LabPilot tools only for local experiment facts. Do not present a LabPilot report as proof of an external paper's claims.
6. When a primary source is unavailable, preserve the citation but mark it unverified. Never fabricate a DOI, quotation, page number, or result.

This skill does not authorize browser credentials, remote writes, arbitrary downloads, or code execution.
