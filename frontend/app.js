// استبدل الرابط التالي برابط Web App الخاص بـ Google Apps Script بعد النشر
const API_BASE_URL = "https://script.google.com/macros/s/REPLACE_WITH_DEPLOYMENT_ID/exec";

const state = {
  records: []
};

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("taskForm");
  const refreshBtn = document.getElementById("refreshBtn");

  form.addEventListener("submit", handleFormSubmit);
  refreshBtn.addEventListener("click", loadRecords);

  renderRecords();
});

async function handleFormSubmit(event) {
  event.preventDefault();

  const formData = new FormData(event.target);
  const payload = {
    action: "create",
    id: "REC-" + Date.now().toString().slice(-6),
    title: String(formData.get("title") || "").trim(),
    category: String(formData.get("category") || "SOP"),
    owner: String(formData.get("owner") || "").trim(),
    status: String(formData.get("status") || "Pending"),
    notes: String(formData.get("notes") || "").trim(),
    updatedAt: new Date().toISOString()
  };

  if (!payload.title || !payload.owner) {
    alert("يرجى إدخال عنوان البند واسم المسؤول.");
    return;
  }

  // إضافة فورية محلية لضمان استجابة سريعة ثم إرسال للخلفية إذا تم ضبط الرابط
  state.records.unshift(payload);
  renderRecords();
  event.target.reset();

  if (API_BASE_URL.includes("REPLACE_WITH_DEPLOYMENT_ID")) {
    setStatus("وضع محلي (أضف رابط Apps Script)", "warn");
    return;
  }

  try {
    setStatus("جارٍ الحفظ...", "info");
    const response = await fetch(API_BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (result.ok) {
      setStatus("تم الحفظ والمزامنة", "success");
      await loadRecords();
    } else {
      setStatus("تعذر الحفظ على الخادم", "warn");
    }
  } catch (err) {
    console.error(err);
    setStatus("خطأ في الاتصال بالخلفية", "warn");
  }
}

async function loadRecords() {
  if (API_BASE_URL.includes("REPLACE_WITH_DEPLOYMENT_ID")) {
    setStatus("وضع محلي (أضف رابط Apps Script)", "warn");
    renderRecords();
    return;
  }

  try {
    setStatus("جارٍ التحديث...", "info");
    const response = await fetch(`${API_BASE_URL}?action=list`);
    const data = await response.json();
    if (data && Array.isArray(data.records)) {
      state.records = data.records;
      renderRecords();
      setStatus("متصل ومحدث", "success");
    }
  } catch (err) {
    console.error(err);
    setStatus("تعذر جلب السجلات", "warn");
  }
}

function renderRecords() {
  const tbody = document.getElementById("recordsBody");
  const countEl = document.getElementById("recordsCount");

  countEl.textContent = `${state.records.length} سجل`;

  if (!state.records.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">لا توجد سجلات معروضة بعد. قم بإضافة سجل أو تحديث البيانات.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.records
    .map(
      (rec) => `
      <tr>
        <td>${escapeHtml(rec.id || "")}</td>
        <td><strong>${escapeHtml(rec.title || "")}</strong>${rec.notes ? `<div class="subtitle">${escapeHtml(rec.notes)}</div>` : ""}</td>
        <td>${escapeHtml(rec.category || "")}</td>
        <td>${escapeHtml(rec.owner || "")}</td>
        <td>${escapeHtml(rec.status || "")}</td>
        <td>${escapeHtml((rec.updatedAt || "").slice(0, 10))}</td>
      </tr>
    `
    )
    .join("");
}

function setStatus(text, tone) {
  const badge = document.getElementById("connectionStatus");
  badge.textContent = text;
  if (tone === "success") {
    badge.style.background = "#dcfce7";
    badge.style.color = "#166534";
  } else if (tone === "warn") {
    badge.style.background = "#fef9c3";
    badge.style.color = "#854d0e";
  } else {
    badge.style.background = "#e0f2fe";
    badge.style.color = "#075985";
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
