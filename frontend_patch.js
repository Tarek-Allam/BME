/**
 * Frontend Patch Helpers — Waves 1 & 2
 * - Keeps full attachments in state & merges new attachments without overwriting
 * - Surfaces attachments, auditSummary, and analyticsSummary in index.html
 */

function safeJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (!val) return [];
  try {
    const parsed = typeof val === "string" ? JSON.parse(val) : val;
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, "&#39;");
}

function buildUpdatePayload(jobId, formValues, existingAttachments, newlyAddedAttachments, actor = "ui_user") {
  const existing = safeJsonArray(existingAttachments);
  const added = safeJsonArray(newlyAddedAttachments);
  const seen = new Set(existing.map(a => `${a.url || ""}|${a.name || a.title || ""}`));
  const combined = existing.slice();

  for (const item of added) {
    if (!item) continue;
    const key = `${item.url || ""}|${item.name || item.title || ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(item);
    }
  }

  return {
    action: "UPDATE_JOB",
    jobId,
    actor,
    patch: {
      ...formValues,
      attachments: combined,
      newAttachments: added
    }
  };
}

function renderJobStoredExtras(job) {
  const attachments = Array.isArray(job.attachments)
    ? job.attachments
    : safeJsonArray(job.attachmentsJson);

  const attachHtml = attachments.length
    ? `<ul>${attachments.map(a =>
        `<li><a href="${escapeAttr(a.url || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(a.name || a.title || "Attachment")}</a> <small>(${escapeHtml(a.addedAt || "")})</small></li>`
      ).join("")}</ul>`
    : `<div>لا توجد مرفقات مسجلة.</div>`;

  const auditText = job.auditSummary || "—";
  const analyticsText = job.analyticsSummary || "—";

  const attachEl = document.getElementById("jobAttachmentsView");
  if (attachEl) attachEl.innerHTML = `<strong>المرفقات (${attachments.length}):</strong>${attachHtml}`;

  const auditEl = document.getElementById("jobAuditView");
  if (auditEl) auditEl.innerHTML = `<strong>ملخص التدقيق (Audit):</strong><div>${escapeHtml(auditText)}</div>`;

  const analyticsEl = document.getElementById("jobAnalyticsView");
  if (analyticsEl) analyticsEl.innerHTML = `<strong>ملخص التحليلات (Analytics):</strong><div>${escapeHtml(analyticsText)}</div>`;
}
function extractJsonFromResponseText(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) throw new Error("استجابة الخادم فارغة");
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const match = trimmed.match(/^[a-zA-Z_$][\w$]*\s*\(([\s\S]*?)\)\s*;?$/);
    if (match && match[1]) {
      return JSON.parse(match[1].trim());
    }
    throw new Error('رد الخادم ليس JSON صالحًا: ' + trimmed.slice(0, 120));
  }
}
