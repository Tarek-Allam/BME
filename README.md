# Biomedical SOP & Field Service System

Source of truth migrated to **Google Sheets** (`Jobs` + `AuditLog`) with on-demand **Google Doc** report generation (`generateJobDoc`), SHA-256 + per-user salt password helpers, free-text injection sanitization, payload size/rate guards, append-only attachments on updates, and verified device SOPs (`SOP-OPT-001` & `SOP-FPS-PPM-001`).

## Repository Structure
- `Code.gs` — Google Apps Script backend (Waves 1 & 2)
- `frontend_patch.js` — Frontend helpers for append-only attachments and surfacing `attachments`, `auditSummary`, and `analyticsSummary`
- `checklists.json` & `resources/checklists.json` — SOP definitions and device mappings
- `index.html` — Main field service documentation & SOP checklist interface
- `device_sops_hub.html` — Device SOPs index hub
- `PLASMA.html` — Complete SOP (`SOP-FPS-PPM-001`) for Sterlink FPS-15SP
- `SOP-OPT-001.html` & `SOP-OPT-001_AR.html` — SOP (`SOP-OPT-001`) for Optovue XR Avanti
- `sop_template_page.html` — SOP template page
- `MANIFEST.json` — Release and workspace file manifest
