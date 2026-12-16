/**
 * Biomedical Field Service Documentation Backend (Google Docs + Google Drive)
 * v3.0 — Consolidated & Hardened
 *
 * Deployment: Bound to the archive Google Doc
 *   Deploy as Web App: Execute as "Me", Who has access: "Anyone"
 *
 * ⚠️ SECURITY: No credentials are stored in source. Seed users once via
 *    SETUP_SEED_USERS_ONCE_() in the Apps Script editor, then delete it.
 */

// ─── Property keys ───────────────────────────────────────────────────────────
var PROP_USERS         = "MEDICAL_USERS_AUTH_V2";
var PROP_ENGINEERS     = "MEDICAL_ENGINEERS_LIST_V1";
var PROP_COUNTER       = "MEDICAL_COUNTER_STABLE_PRO";
var PROP_ATTACH_FOLDER = "MEDICAL_ATTACHMENTS_FOLDER_ID";
var PROP_SESSIONS      = "MEDICAL_ACTIVE_SESSIONS_V1";
var PROP_ALERT_RCpt    = "MEDICAL_ALERT_RECIPIENTS";

// ─── Constants ───────────────────────────────────────────────────────────────
var DEFAULT_ENGINEERS = ["طارق علام", "عمرو عباس", "محمد ابراهيم", "حسام طلعت"];
var ALLOWED_ROLES     = ["ADMIN", "ENGINEER", "VIEWER"];
var SESSION_TTL_MS    = 24 * 60 * 60 * 1000; // 24h
var PASSWORD_SALT     = "::BIOMED_SALT_2026::"; // change per deployment
var BLOCK_DELIMITER   = "--------------------------------------------------";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function escapeRegex_(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hashPassword_(plain) {
  var raw = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(plain || "") + PASSWORD_SALT
  );
  return raw.map(function (b) {
    return ("0" + (b & 0xFF).toString(16)).slice(-2);
  }).join("");
}

function buildResponse(obj, callback) {
  var json = JSON.stringify(obj);
  if (callback) {
    return ContentService.createTextOutput(callback + "(" + json + ")")
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json)
    .setMimeType(ContentService.MimeType.JSON);
}

function getScriptProps_() { return PropertiesService.getScriptProperties(); }
function getDocProps_()    { return PropertiesService.getDocumentProperties(); }

// ─── User & session storage ──────────────────────────────────────────────────

function getUsersMap() {
  var raw = getScriptProps_().getProperty(PROP_USERS);
  try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
}

function saveUsersMap(map) {
  getScriptProps_().setProperty(PROP_USERS, JSON.stringify(map));
}

function getSessionsMap() {
  var raw = getScriptProps_().getProperty(PROP_SESSIONS);
  try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
}

function saveSessionsMap(map) {
  getScriptProps_().setProperty(PROP_SESSIONS, JSON.stringify(map));
}

function issueSessionToken(username) {
  var sessions = getSessionsMap();
  var nowMs = new Date().getTime();
  Object.keys(sessions).forEach(function (tok) {
    if (!sessions[tok] || (nowMs - (sessions[tok].createdAt || 0)) > SESSION_TTL_MS) {
      delete sessions[tok];
    }
  });
  var token = Utilities.getUuid();
  sessions[token] = { user: username, createdAt: nowMs };
  saveSessionsMap(sessions);
  return token;
}

function verifySession(username, token) {
  if (!username || !token) return false;
  var sessions = getSessionsMap();
  var rec = sessions[token];
  if (!rec || rec.user !== username) return false;
  var nowMs = new Date().getTime();
  if ((nowMs - (rec.createdAt || 0)) > SESSION_TTL_MS) {
    delete sessions[token];
    saveSessionsMap(sessions);
    return false;
  }
  return true;
}

function revokeSession(token) {
  var sessions = getSessionsMap();
  if (sessions[token]) {
    delete sessions[token];
    saveSessionsMap(sessions);
  }
}

// ─── Engineer list storage ───────────────────────────────────────────────────

function getEngineersList() {
  var raw = getDocProps_().getProperty(PROP_ENGINEERS);
  try {
    var parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch (e) {}
  return DEFAULT_ENGINEERS.slice();
}

function saveEngineersList(list) {
  var clean = [];
  var seen = {};
  (list || []).forEach(function (name) {
    var trimmed = (name || "").toString().trim();
    if (trimmed && !seen[trimmed.toLowerCase()]) {
      seen[trimmed.toLowerCase()] = true;
      clean.push(trimmed);
    }
  });
  getDocProps_().setProperty(PROP_ENGINEERS, JSON.stringify(clean));
  return clean;
}

// ─── One-time seeding (run from editor, then delete) ─────────────────────────

/**
 * RUN ONCE from the Apps Script editor to seed users.
 * Replace the plaintext passwords below BEFORE running, then delete this function.
 */
function SETUP_SEED_USERS_ONCE_() {
  var props = getScriptProps_();
  if (props.getProperty(PROP_USERS)) {
    Logger.log("Users already seeded — aborting.");
    return;
  }
  var seeded = {
    "Tarek":   { passHash: hashPassword_("CHANGE_ME_ADMIN"),    role: "ADMIN",    label: "Eng. Tarek Allam (Admin)" },
    "EngTeam": { passHash: hashPassword_("CHANGE_ME_ENGINEER"), role: "ENGINEER", label: "Field Engineering Team" },
    "Viewer":  { passHash: hashPassword_("CHANGE_ME_VIEWER"),   role: "VIEWER",   label: "Read-Only Viewer" }
  };
  props.setProperty(PROP_USERS, JSON.stringify(seeded));
  Logger.log("Users seeded. Delete SETUP_SEED_USERS_ONCE_() now.");
}

function ensureEngineersSeeded_() {
  if (!getDocProps_().getProperty(PROP_ENGINEERS)) {
    getDocProps_().setProperty(PROP_ENGINEERS, JSON.stringify(DEFAULT_ENGINEERS));
  }
}

// ─── Document parsing ────────────────────────────────────────────────────────

function applyRtlToBody(body) {
  var numChildren = body.getNumChildren();
  for (var i = 0; i < numChildren; i++) {
    var child = body.getChild(i);
    if (child.getType() === DocumentApp.ElementType.PARAGRAPH) {
      child.asParagraph().setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
    }
  }
}

function extractLineField_(blockText, regex) {
  // Match a single line (stops at newline) — avoids greedy multi-line capture.
  var match = blockText.match(regex);
  return (match && match[1]) ? match[1].trim() : "";
}

function parseAllBlocksFromDoc(body) {
  var text = body.getText();
  var blocks = text.split(BLOCK_DELIMITER);
  var casesMap = {};
  var clientsSet = {};
  var serialsSet = {};

  blocks.forEach(function (block) {
    var idMatch = block.match(/(?:JOB|M)-[\d-]+/);
    if (!idMatch) return;
    var id = idMatch[0];
    if (casesMap[id]) return;

    var deviceRaw = extractLineField_(block, /(?:•|-)\s*نوع الجهاز:\s*([^\n|]*)/);
    var clientVal = extractLineField_(block, /(?:•|-)\s*الجهة(?:\s*المراد\s*تنفيذ\s*المهمة\s*بها)?:\s*([^\n]*)/);
    var serialVal = extractLineField_(block, /S\/N:\s*([^\n|]*)/);
    var notesVal  = extractLineField_(block, /(?:•|-)\s*تفاصيل التنفيذ:\s*([^\n]*)/);
    var attachVal = extractLineField_(block, /(?:•|-)\s*المرفقات والملفات:\s*([^\n]*)/);
    var auditVal  = extractLineField_(block, /(?:•|-)\s*سجل التعديلات:\s*([^\n]*)/);

    var demoMatch = notesVal.match(/\[فترة الديمو من\s*(\d{4}-\d{2}-\d{2})\s*إلى\s*(\d{4}-\d{2}-\d{2})\]/);

    if (clientVal && clientVal !== "غير مسجلة") clientsSet[clientVal] = true;
    if (serialVal && serialVal !== "غير مسجل")  serialsSet[serialVal] = true;

    casesMap[id] = {
      task:         extractLineField_(block, /(?:•|-)\s*نوع المهمة:\s*([^\n]*)/),
      status:       extractLineField_(block, /(?:•|-)\s*حالة المهمة:\s*([^\n]*)/) || "تم الانتهاء بنجاح",
      location:     clientVal,
      device:       deviceRaw,
      serial:       serialVal,
      reporter:     extractLineField_(block, /(?:•|-)\s*القائم بالإبلاغ:\s*([^\n]*)/),
      manager:      extractLineField_(block, /(?:•|-)\s*المهندس المسؤول:\s*([^\n]*)/),
      engineer:     extractLineField_(block, /(?:•|-)\s*المهندس المكلف:\s*([^\n]*)/),
      reportDate:   extractLineField_(block, /(?:•|-)\s*توقيت الإبلاغ:\s*([^\n(]*)/),
      reportTime:   extractLineField_(block, /\(الساعة\s*([^)]*)\)/),
      endDate:      extractLineField_(block, /تاريخ الانتهاء:\s*([^\n]*)/),
      demoStartDate: demoMatch ? demoMatch[1] : "",
      demoEndDate:   demoMatch ? demoMatch[2] : "",
      notes:        notesVal,
      results:      extractLineField_(block, /(?:•|-)\s*النتائج والتقييم:\s*([^\n]*)/),
      errors:       extractLineField_(block, /(?:•|-)\s*الأخطاء والملاحظات:\s*([^\n]*)/),
      attachments:  attachVal,
      auditLog:     auditVal
    };
  });

  return {
    casesMap:   casesMap,
    clientsList: Object.keys(clientsSet).sort(),
    serialsList: Object.keys(serialsSet).sort()
  };
}

// ─── Drive attachments ───────────────────────────────────────────────────────

function getOrCreateAttachmentsRootFolder() {
  var props = getScriptProps_();
  var savedId = props.getProperty(PROP_ATTACH_FOLDER);
  if (savedId) {
    try { return DriveApp.getFolderById(savedId); } catch (e) {}
  }
  var iter = DriveApp.getFoldersByName("Biomedical_Service_Attachments");
  var folder = iter.hasNext() ? iter.next() : DriveApp.createFolder("Biomedical_Service_Attachments");
  props.setProperty(PROP_ATTACH_FOLDER, folder.getId());
  return folder;
}

/**
 * Save attachments. On UPDATE, pass existingFolderUrl to reuse the folder
 * instead of creating a duplicate.
 */
function saveAttachmentsToDrive(taskId, locationStr, attachments, existingFolderUrl) {
  if (!attachments || !Array.isArray(attachments) || attachments.length === 0) {
    return { folderUrl: existingFolderUrl || "", files: [] };
  }

  var jobFolder = null;
  if (existingFolderUrl) {
    var fm = existingFolderUrl.match(/\/folders\/([a-zA-Z0-9-_]+)/);
    if (fm) {
      try { jobFolder = DriveApp.getFolderById(fm[1]); } catch (e) {}
    }
  }
  if (!jobFolder) {
    var rootFolder = getOrCreateAttachmentsRootFolder();
    var safeJobName = (taskId + "_" + (locationStr || "Report"))
      .replace(/[\\/:*?"<>|]/g, "_").substring(0, 80);
    jobFolder = rootFolder.createFolder(safeJobName);
  }

  var savedFiles = [];
  attachments.forEach(function (att, idx) {
    if (!att || !att.base64) return;
    try {
      var cleanBase64 = att.base64.indexOf(",") !== -1 ? att.base64.split(",")[1] : att.base64;
      var bytes = Utilities.base64Decode(cleanBase64);
      var mimeType = att.mimeType || "application/octet-stream";
      var fileName = att.name
        ? (taskId + "_" + (idx + 1) + "_" + att.name)
        : (taskId + "_file_" + (idx + 1));
      var blob = Utilities.newBlob(bytes, mimeType, fileName);
      var file = jobFolder.createFile(blob);
      savedFiles.push({ name: file.getName(), url: file.getUrl() });
    } catch (err) {
      savedFiles.push({ name: (att.name || ("file_" + (idx + 1))) + " (فشل الرفع)", url: "" });
    }
  });

  return { folderUrl: jobFolder.getUrl(), files: savedFiles };
}

// ─── Analytics & audit helpers ───────────────────────────────────────────────

function buildAnalyticalSummaryLine(existingCasesMap, taskId, serialStr, taskStatus, endDateStr) {
  var cleanSn = (serialStr || "").trim().toLowerCase();
  var priorCount = 0, priorErrors = 0, lastVisitDate = "";

  if (cleanSn && cleanSn !== "غير مسجل") {
    Object.keys(existingCasesMap).forEach(function (id) {
      if (id === taskId) return;
      var rec = existingCasesMap[id];
      if (rec && rec.serial && rec.serial.trim().toLowerCase() === cleanSn) {
        priorCount++;
        if (rec.errors && rec.errors !== "لا توجد أخطاء" && rec.errors.trim() !== "") priorErrors++;
        if (rec.reportDate && rec.reportDate > lastVisitDate) lastVisitDate = rec.reportDate;
      }
    });
  }

  var repeatFlag = priorCount >= 2
    ? "تنبيه: جهاز متكرر (" + priorCount + " زيارات سابقة)"
    : priorCount === 1 ? "زيارة سابقة واحدة" : "أول سجل لهذا الرقم التسلسلي";
  var faultFlag = priorErrors > 0 ? ("أخطاء سابقة: " + priorErrors) : "بدون أخطاء سابقة";
  var lastVisitPart = lastVisitDate ? (" | آخر زيارة: " + lastVisitDate) : "";
  var statusNote = (taskStatus !== "تم الانتهاء بنجاح" && endDateStr)
    ? (" | متابعة حتى: " + endDateStr) : "";

  return repeatFlag + " | " + faultFlag + lastVisitPart + statusNote;
}

function buildAuditEntry(prevRecord, newStatus, newEngineer, actorUser, timeStampStr) {
  var prevAudit = (prevRecord && prevRecord.auditLog && prevRecord.auditLog !== "لا توجد تعديلات سابقة")
    ? prevRecord.auditLog : "";
  var changes = [];
  if (prevRecord) {
    if (prevRecord.status !== newStatus) {
      changes.push("الحالة: " + (prevRecord.status || "") + " -> " + newStatus);
    }
    if ((prevRecord.engineer || "") !== (newEngineer || "")) {
      changes.push("المكلف: " + (prevRecord.engineer || "") + " -> " + (newEngineer || ""));
    }
  }
  var detailPart = changes.length > 0 ? (" (" + changes.join("، ") + ")") : " (تحديث بيانات)";
  var entry = "[" + timeStampStr + " بواسطة " + actorUser + "]" + detailPart;
  return prevAudit ? (prevAudit + " ; " + entry) : entry;
}

// ─── Request handling ────────────────────────────────────────────────────────

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var callback = params.callback || null;

  if (!params.actionType && !params.payload && !params.username && !params.actorUser) {
    return buildResponse({
      status: "success",
      service: "Biomedical Field Service Backend",
      version: "3.0",
      online: true
    }, callback);
  }
  return handleAllRequests(e);
}

function doPost(e) {
  return handleAllRequests(e);
}

function handleAllRequests(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var callback = params.callback || null;

  try {
    ensureEngineersSeeded_();

    var doc = DocumentApp.getActiveDocument();
    var body = doc.getBody();
    var docProps = getDocProps_();
    var scriptProps = getScriptProps_();

    var data = {};
    if (e && e.postData && e.postData.contents) {
      try { data = JSON.parse(e.postData.contents); } catch (err) {}
    } else if (params.payload) {
      try { data = JSON.parse(decodeURIComponent(params.payload)); }
      catch (err) { try { data = JSON.parse(params.payload); } catch (e2) {} }
    }

    var actionType = params.actionType || data.actionType || "";
    var taskId     = params.taskId || data.taskId || "";
    var usersMap   = getUsersMap();

    // ── LOGIN (no session required) ──
    if (actionType === "LOGIN") {
      var user = (params.username || data.username || "").trim();
      var pass = (params.password || data.password || "").trim();
      var account = usersMap[user];

      if (account && account.passHash && hashPassword_(pass) === account.passHash) {
        var token = issueSessionToken(user);
        return buildResponse({
          status: "success",
          token: token,
          user: user,
          role: account.role,
          label: account.label,
          engineers: getEngineersList()
        }, callback);
      }
      return buildResponse({
        status: "error",
        message: "خطأ: اسم المستخدم أو كلمة السر غير صحيحة!"
      }, callback);
    }

    // ── Session check for everything else ──
    var actorUser = (params.actorUser || data.actorUser || "").trim();
    var tokenIn   = (params.sessionToken || data.sessionToken || "").trim();

    if (!verifySession(actorUser, tokenIn)) {
      return buildResponse({
        status: "error",
        message: "انتهت صلاحية الجلسة أو الرمز غير صالح. يرجى تسجيل الدخول مرة أخرى."
      }, callback);
    }

    var actorAccount = usersMap[actorUser];
    var isAdmin  = actorAccount && actorAccount.role === "ADMIN";
    var canWrite = isAdmin || (actorAccount && actorAccount.role === "ENGINEER");

    // ── LOGOUT ──
    if (actionType === "LOGOUT") {
      revokeSession(tokenIn);
      return buildResponse({ status: "success", message: "تم تسجيل الخروج." }, callback);
    }

    // ── FETCH_ALL ──
    if (!actionType || actionType === "FETCH_ALL") {
      var parsed = parseAllBlocksFromDoc(body);
      return buildResponse({
        status: "success",
        casesMap: parsed.casesMap,
        clientsList: parsed.clientsList,
        serialsList: parsed.serialsList,
        engineers: getEngineersList()
      }, callback);
    }

    // ── SAVE_INTEGRATION_CONFIG ──
    if (actionType === "SAVE_INTEGRATION_CONFIG") {
      if (!isAdmin) {
        return buildResponse({ status: "error", message: "صلاحية الإعدادات مقتصرة على Admin فقط." }, callback);
      }
      if (data.driveFolderId && data.driveFolderId.trim() !== "") {
        scriptProps.setProperty(PROP_ATTACH_FOLDER, data.driveFolderId.trim());
      }
      if (data.targetUser && data.newPassword) {
        var uName = data.targetUser.trim();
        var requestedRole = (data.targetRole || (usersMap[uName] ? usersMap[uName].role : "ENGINEER")).toUpperCase();
        var uRole = ALLOWED_ROLES.indexOf(requestedRole) !== -1 ? requestedRole : "ENGINEER";
        usersMap[uName] = {
          passHash: hashPassword_(data.newPassword.trim()),
          role: uRole,
          label: uName + " (" + uRole + ")"
        };
        saveUsersMap(usersMap);
      }
      return buildResponse({
        status: "success",
        message: "تم حفظ إعدادات الأمان والملفات بنجاح."
      }, callback);
    }

    // ── ADD_ENGINEER / REMOVE_ENGINEER ──
    if (actionType === "ADD_ENGINEER" || actionType === "REMOVE_ENGINEER") {
      if (!isAdmin) {
        return buildResponse({ status: "error", message: "إدارة قائمة المهندسين متاحة لـ Admin فقط." }, callback);
      }
      var currentList = getEngineersList();
      var targetEng = (params.engineerName || data.engineerName || "").trim();

      if (actionType === "ADD_ENGINEER") {
        if (!targetEng) return buildResponse({ status: "error", message: "يرجى إدخال اسم المهندس." }, callback);
        currentList.push(targetEng);
        return buildResponse({
          status: "success",
          message: "تمت إضافة المهندس: " + targetEng,
          engineers: saveEngineersList(currentList)
        }, callback);
      }
      var filtered = currentList.filter(function (item) { return item !== targetEng; });
      if (filtered.length === 0) {
        return buildResponse({ status: "error", message: "يجب الإبقاء على مهندس واحد على الأقل." }, callback);
      }
      return buildResponse({
        status: "success",
        message: "تم حذف المهندس: " + targetEng,
        engineers: saveEngineersList(filtered)
      }, callback);
    }

    // ── Admin-only actions ──
    if (actionType === "RESET_COUNTER" || actionType === "UPDATE" || actionType === "DELETE") {
      if (!isAdmin) {
        return buildResponse({
          status: "error",
          message: "صلاحية التعديل أو الحذف أو تصفير العداد مقتصرة على المسؤول فقط."
        }, callback);
      }
    } else if (actionType === "NEW" && !canWrite) {
      return buildResponse({
        status: "error",
        message: "ليس لديك صلاحية إضافة بلاغات جديدة."
      }, callback);
    }

    if (actionType === "RESET_COUNTER") {
      docProps.setProperty(PROP_COUNTER, "1000");
      return buildResponse({ status: "success", message: "تم تصفير العداد بنجاح" }, callback);
    }

    // ── DELETE (safe: matches header line only) ──
    if (actionType === "DELETE") {
      if (!taskId) return buildResponse({ status: "error", message: "لم يتم تحديد كود البلاغ للحذف" }, callback);

      var fullText = body.getText();
      var blocks = fullText.split(BLOCK_DELIMITER);
      var headerRegex = new RegExp("^\\s*=== \\[ كود المهمة:\\s*" + escapeRegex_(taskId) + "\\s*\\]");
      var newBlocks = [];
      var deletedAny = false;

      blocks.forEach(function (block) {
        if (headerRegex.test(block)) {
          deletedAny = true;
        } else if (block.trim() !== "") {
          newBlocks.push(block);
        }
      });

      if (deletedAny) {
        body.clear();
        body.setText(newBlocks.length > 0
          ? newBlocks.join(BLOCK_DELIMITER) + BLOCK_DELIMITER
          : "");
        applyRtlToBody(body);
      }

      return buildResponse({
        status: deletedAny ? "success" : "error",
        message: deletedAny ? "تم حذف البلاغ بنجاح" : "لم يتم العثور على البلاغ بالمستند",
        taskId: taskId
      }, callback);
    }

    if (actionType !== "NEW" && actionType !== "UPDATE") {
      return buildResponse({ status: "error", message: "إجراء غير محدد" }, callback);
    }

    // ── NEW / UPDATE ──
    var now = new Date();
    var tz = Session.getScriptTimeZone();
    var timeStampStr = Utilities.formatDate(now, tz, "yyyy-MM-dd HH:mm:ss");

    if (actionType === "NEW") {
      var lastCounter = parseInt(docProps.getProperty(PROP_COUNTER) || "1000", 10);
      var nextCounter = lastCounter + 1;
      docProps.setProperty(PROP_COUNTER, nextCounter.toString());
      var baseDateStr = (data.reportDate && /^\d{4}-\d{2}-\d{2}$/.test(data.reportDate))
        ? data.reportDate
        : Utilities.formatDate(now, tz, "yyyy-MM-dd");
      taskId = "JOB-" + baseDateStr + "-" + nextCounter;
    }

    var parsedExisting = parseAllBlocksFromDoc(body);
    var prevRec = parsedExisting.casesMap[taskId] || null;

    var reportDateTimeStr = (data.reportDate || "") + " (الساعة " + (data.reportTime || "") + ")";
    var locationStr = params.location ? decodeURIComponent(params.location) : (data.location || "غير مسجلة");
    var taskStatus  = data.taskStatus || "تم الانتهاء بنجاح";
    var serialStr   = data.serial || "غير مسجل";
    var notesStr    = data.executionNotes || "لم تذكر";
    var resultsStr  = data.results || "لم تذكر";
    var errorsStr   = data.errors || "لا توجد أخطاء";
    var engineerStr = data.engineer || "";

    var analyticsSummary = buildAnalyticalSummaryLine(
      parsedExisting.casesMap, taskId, serialStr, taskStatus, data.endDate || ""
    );

    // Reuse existing Drive folder on UPDATE
    var existingFolderUrl = (actionType === "UPDATE" && prevRec && prevRec.attachments)
      ? (prevRec.attachments.match(/https?:\/\/drive\.google\.com\/drive\/folders\/[a-zA-Z0-9-_]+/) || [""])[0]
      : "";

    var uploadResult = saveAttachmentsToDrive(
      taskId, locationStr, data.attachments || [], existingFolderUrl
    );

    var attachmentsSummary = "لا توجد مرفقات";
    if (uploadResult.files.length > 0) {
      var fileLinks = uploadResult.files.map(function (f) {
        return f.url ? (f.name + ": " + f.url) : f.name;
      });
      attachmentsSummary = (uploadResult.folderUrl ? ("مجلد Drive: " + uploadResult.folderUrl + " | ") : "")
        + fileLinks.join(" ; ");
    } else if (actionType === "UPDATE" && prevRec && prevRec.attachments) {
      attachmentsSummary = prevRec.attachments;
    }

    var auditLine = (actionType === "UPDATE")
      ? buildAuditEntry(prevRec, taskStatus, engineerStr, actorUser, timeStampStr)
      : "إنشاء أولي بواسطة " + actorUser + " في " + timeStampStr;

    var headerTag = (actionType === "UPDATE")
      ? "=== [ كود المهمة: " + taskId + " ] (تحديث بتاريخ: " + timeStampStr + " بواسطة: " + actorUser + ") ==="
      : "=== [ كود المهمة: " + taskId + " ] (إنشاء بتاريخ: " + timeStampStr + " بواسطة: " + actorUser + ") ===";

    var singleBlockContent =
      headerTag + "\n" +
      " • نوع المهمة: " + (data.task || "") + "\n" +
      " • حالة المهمة: " + taskStatus + "\n" +
      " • الجهة المراد تنفيذ المهمة بها: " + locationStr + "\n" +
      " • نوع الجهاز: " + (data.device || "") + " | S/N: " + serialStr + "\n" +
      " • التحليل الفني للجهاز: " + analyticsSummary + "\n" +
      " • القائم بالإبلاغ: " + (data.reporter || "") + "\n" +
      " • المهندس المسؤول: " + (data.manager || "") + "\n" +
      " • المهندس المكلف: " + engineerStr + "\n" +
      " • توقيت الإبلاغ: " + reportDateTimeStr + " | تاريخ الانتهاء: " + (data.endDate || "") + "\n" +
      " • تفاصيل التنفيذ: " + notesStr + "\n" +
      " • النتائج والتقييم: " + resultsStr + "\n" +
      " • الأخطاء والملاحظات: " + errorsStr + "\n" +
      " • المرفقات والملفات: " + attachmentsSummary + "\n" +
      " • سجل التعديلات: " + auditLine + "\n";

    if (actionType === "UPDATE") {
      var docText = body.getText();
      var existingBlocks = docText.split(BLOCK_DELIMITER);
      var headerRegexUpd = new RegExp("^\\s*=== \\[ كود المهمة:\\s*" + escapeRegex_(taskId) + "\\s*\\]");
      var updatedBlocks = [];
      var replaced = false;

      existingBlocks.forEach(function (blk) {
        if (headerRegexUpd.test(blk)) {
          if (!replaced) {
            updatedBlocks.push("\n" + singleBlockContent);
            replaced = true;
          }
        } else if (blk.trim() !== "") {
          updatedBlocks.push(blk);
        }
      });

      if (!replaced) updatedBlocks.unshift("\n" + singleBlockContent);

      body.clear();
      body.setText(updatedBlocks.join(BLOCK_DELIMITER) + BLOCK_DELIMITER + "\n");
      applyRtlToBody(body);
    } else {
      var inserted = body.insertParagraph(0, singleBlockContent + BLOCK_DELIMITER + "\n\n");
      inserted.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);
      applyRtlToBody(body);
    }

    return buildResponse({
      status: "success",
      taskId: taskId,
      folderUrl: uploadResult.folderUrl,
      uploadedCount: uploadResult.files.length
    }, callback);

  } catch (err) {
    return buildResponse({ status: "error", message: err.toString() }, callback);
  }
}

// ─── Time-driven reminders (configure recipients explicitly) ─────────────────

/**
 * Install as a time-driven trigger (daily). Requires PROP_ALERT_RCpt to be set:
 *   ScriptProperties.setProperty("MEDICAL_ALERT_RECIPIENTS", "a@x.com,b@y.com")
 */
function sendDemoExpirationReminders() {
  var recipientRaw = getScriptProps_().getProperty(PROP_ALERT_RCpt) || "";
  var recipients = recipientRaw.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  if (recipients.length === 0) {
    Logger.log("No alert recipients configured. Set " + PROP_ALERT_RCpt + " in ScriptProperties.");
    return;
  }

  var doc = DocumentApp.getActiveDocument();
  var parsed = parseAllBlocksFromDoc(doc.getBody());
  var cases = parsed.casesMap;
  var today = new Date();
  today.setHours(0, 0, 0, 0);

  var demoAlerts = [];
  var overdueTasks = [];

  Object.keys(cases).forEach(function (id) {
    var item = cases[id];
    var isOpen = (item.status !== "تم الانتهاء بنجاح");

    if (item.demoEndDate && isOpen) {
      var endDt = new Date(item.demoEndDate + "T00:00:00");
      var diffDays = Math.round((endDt - today) / (1000 * 60 * 60 * 24));
      if (diffDays <= 3) {
        demoAlerts.push(id + " | " + item.location + " | " + item.device + " | ينتهي في: " + item.demoEndDate + " (" + diffDays + " يوم)");
      }
    }

    if (item.endDate && isOpen && /^\d{4}-\d{2}-\d{2}$/.test(item.endDate)) {
      var taskEndDt = new Date(item.endDate + "T00:00:00");
      var overdueDays = Math.round((today - taskEndDt) / (1000 * 60 * 60 * 24));
      if (overdueDays > 0) {
        overdueTasks.push(id + " | [" + item.status + "] | " + item.location + " | المكلف: " + (item.engineer || "-") + " | متأخر " + overdueDays + " يوم (تاريخ الانتهاء: " + item.endDate + ")");
      }
    }
  });

  if (demoAlerts.length === 0 && overdueTasks.length === 0) return;

  var bodyParts = [];
  if (demoAlerts.length > 0) {
    bodyParts.push("أجهزة الديمو القريبة من الانتهاء أو المتأخرة (" + demoAlerts.length + "):\n" + demoAlerts.join("\n"));
  }
  if (overdueTasks.length > 0) {
    bodyParts.push("مهام قيد التنفيذ أو مؤجلة تجاوزت تاريخ الانتهاء (" + overdueTasks.length + "):\n" + overdueTasks.join("\n"));
  }
  MailApp.sendEmail({
    to: recipients.join(","),
    subject: "تقرير المتابعة اليومي: الديمو والمهام المتأخرة",
    body: bodyParts.join("\n\n----------------------------------------\n\n")
  });
}
