const SCRIPT_PROPS = PropertiesService.getScriptProperties();

// المعرّفات الافتراضية للمستندات والمجلدات (يمكن تعديلها من واجهة الإعدادات بواسطة ADMIN)
const DEFAULT_DAILY_LOG_DOC_ID = '1lRtJn33qK8Ozlv0C7zCtmJpBU-N4VXqvyYnQEnj-aGk';
const DAILY_LOG_TAB_ID         = 't.wvtpd5mzkruy';
const DEFAULT_ARCHIVE_DOC_ID   = '1lRtJn33qK8Ozlv0C7zCtmJpBU-N4VXqvyYnQEnj-aGk';
const DEFAULT_DRIVE_FOLDER_ID  = '';

// بيانات المستخدمين وكلمات المرور تُخزَّن وتُدار من ScriptProperties الخاصة بالملف (AUTH_USERS_JSON / USERS_DB_JSON)
// ولا يتم تضمين أسماء مستخدمين أو كلمات مرور صريحة داخل الكود المصدري.

const DEFAULT_ENGINEERS = ['طارق علام', 'عمرو عباس', 'محمد ابراهيم', 'حسام طلعت'];

function createJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseIncomingPayload_(e) {
  if (!e) return {};
  const params = e.parameter || {};
  if (e.postData && e.postData.contents) {
    const raw = String(e.postData.contents).trim();
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch (_) {
        if (params.payload) return JSON.parse(params.payload);
        if (params.data) return JSON.parse(params.data);
      }
    }
  }
  if (params.payload) return JSON.parse(params.payload);
  if (params.data) return JSON.parse(params.data);
  return Object.assign({}, params);
}

/**
 * تحميل قاعدة المستخدمين من ScriptProperties مع دمج المستخدمين الافتراضيين
 */
function getUsersDatabase_() {
  cleanupLegacyNotionProps_();
  let stored = {};
  try {
    const rawMedV2 = SCRIPT_PROPS.getProperty('MEDICAL_USERS_AUTH_V2');
    const rawAuth = SCRIPT_PROPS.getProperty('AUTH_USERS_JSON');
    const rawUsers = SCRIPT_PROPS.getProperty('USERS_DB_JSON');
    const parsedMedV2 = rawMedV2 ? JSON.parse(rawMedV2) : {};
    const parsedAuth = rawAuth ? JSON.parse(rawAuth) : {};
    const parsedUsers = rawUsers ? JSON.parse(rawUsers) : {};
    stored = Object.assign({}, parsedUsers || {}, parsedAuth || {}, parsedMedV2 || {});
  } catch (_) {
    stored = {};
  }

  const db = {};
  Object.keys(stored || {}).forEach(function(k) {
    const key = String(k || '').trim().toLowerCase();
    if (key && stored[k]) {
      db[key] = Object.assign({}, stored[k]);
    }
  });
  return db;
}

function saveUsersDatabase_(db) {
  const serialized = JSON.stringify(db || {});
  SCRIPT_PROPS.setProperty('USERS_DB_JSON', serialized);
  SCRIPT_PROPS.setProperty('AUTH_USERS_JSON', serialized);
  SCRIPT_PROPS.setProperty('MEDICAL_USERS_AUTH_V2', serialized);
}

function getEngineersList_() {
  try {
    const raw = SCRIPT_PROPS.getProperty('ENGINEERS_LIST_JSON');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (_) {}
  return DEFAULT_ENGINEERS.slice();
}

function saveEngineersList_(list) {
  SCRIPT_PROPS.setProperty('ENGINEERS_LIST_JSON', JSON.stringify(list));
}

/**
 * التحقق من تسجيل الدخول وإرجاع البنية المتوافقة مع index.html (status: 'success', token, user, role, engineers)
 */
function handleLogin_(req) {
  const usernameInput = String(req.username || req.user || '').trim();
  const passwordInput = String(req.password || req.pass || '').trim();
  const lookupKey = usernameInput.toLowerCase();

  if (!lookupKey) {
    return {
      ok: false,
      status: 'error',
      message: 'يرجى إدخال اسم المستخدم وكلمة المرور.'
    };
  }

  const db = getUsersDatabase_();
  const record = db[lookupKey];

  // إذا كان المستخدم غير مسجل نهائياً في قاعدة البيانات
  if (!record) {
    return {
      ok: false,
      status: 'error',
      message: 'اسم المستخدم أو كلمة السر غير صحيحة!'
    };
  }

  const expectedPass = String(record.password || record.pass || '').trim();
  if (!expectedPass || passwordInput !== expectedPass) {
    return {
      ok: false,
      status: 'error',
      message: 'اسم المستخدم أو كلمة السر غير صحيحة!'
    };
  }

  const role = String(record.role || 'VIEWER').toUpperCase();
  const displayName = record.displayName || record.label || usernameInput;
  const token = Utilities.base64EncodeWebSafe(lookupKey + '|' + role + '|' + Date.now());
  SCRIPT_PROPS.setProperty('TOKEN_' + lookupKey, token);

  return {
    ok: true,
    status: 'success',
    user: displayName,
    username: lookupKey,
    role: role,
    token: token,
    engineers: getEngineersList_(),
    message: 'تم تسجيل الدخول بنجاح.'
  };
}

/**
 * التحقق من صلاحية الجلسة المرسلة من الواجهة أو من جلسة Google النشطة
 */
function resolveActorContext_(req) {
  const actorRaw = String((req && (req.actorUser || req.username || req.user)) || '').trim();
  const actorKey = actorRaw.toLowerCase();
  const token = String((req && req.sessionToken) || '').trim();
  const db = getUsersDatabase_();

  if (actorKey) {
    // مطابقة بالـ key أو بالـ displayName
    let matched = db[actorKey];
    let matchedKey = actorKey;
    if (!matched) {
      Object.keys(db).forEach(function(k) {
        const lbl = String(db[k].displayName || db[k].label || '').trim().toLowerCase();
        if (lbl === actorKey) {
          matched = db[k];
          matchedKey = k;
        }
      });
    }
    if (matched) {
      const savedTok = SCRIPT_PROPS.getProperty('TOKEN_' + matchedKey);
      if (!token || !savedTok || savedTok === token) {
        return {
          email: matched.email || matchedKey,
          name: matched.displayName || matched.label || actorRaw,
          role: String(matched.role || 'VIEWER').toUpperCase()
        };
      }
    }
  }

  const activeEmail = (Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (activeEmail && db[activeEmail]) {
    return {
      email: activeEmail,
      name: db[activeEmail].displayName || activeEmail.split('@')[0],
      role: String(db[activeEmail].role || 'VIEWER').toUpperCase()
    };
  }

  return {
    email: activeEmail,
    name: actorRaw || (activeEmail ? activeEmail.split('@')[0] : 'مستخدم'),
    role: 'VIEWER'
  };
}

function assertAdmin_(req) {
  const ctx = resolveActorContext_(req);
  if (ctx.role !== 'ADMIN') {
    throw new Error('غير مسموح: هذه الصلاحية متاحة لمدير النظام (ADMIN) فقط.');
  }
  return ctx;
}

/**
 * الموجه الرئيسي لجميع طلبات index.html
 */
function dispatchApiAction_(payload) {
  const req = payload || {};
  const action = String(req.actionType || req.action || '').trim().toUpperCase();

  if (action === 'LOGIN') {
    return handleLogin_(req);
  }

  if (!action || action === 'BOOTSTRAP' || action === 'GET_BOOTSTRAP') {
    return getSystemBootstrap(req);
  }

  if (action === 'FETCH_ALL' || action === 'GET_JOBS' || action === 'LIST_JOBS') {
    return handleFetchAll_();
  }

  if (action === 'NEW' || action === 'CREATE_JOB' || action === 'ADD_JOB') {
    return handleCreateOrUpdateCase_('NEW', req);
  }

  if (action === 'UPDATE' || action === 'UPDATE_JOB') {
    assertAdmin_(req);
    return handleCreateOrUpdateCase_('UPDATE', req);
  }

  if (action === 'DELETE' || action === 'DELETE_JOB') {
    assertAdmin_(req);
    return handleDeleteCase_(req);
  }

  if (action === 'SAVE_INTEGRATION_CONFIG' || action === 'SAVE_SETTINGS' || action === 'UPDATE_SETTINGS') {
    return handleSaveIntegrationConfig_(req);
  }

  if (action === 'SYNC_DAILY_LOG' || action === 'SYNC_LOG') {
    return syncDailyLogToSystem(req);
  }

  if (action === 'SYNC_DOCUMENTS') {
    return syncDailyLogToSystem(req);
  }

  if (action === 'ADD_ENGINEER') {
    assertAdmin_(req);
    const name = String(req.engineerName || '').trim();
    if (!name) throw new Error('يرجى إدخال اسم المهندس.');
    const list = getEngineersList_();
    if (list.indexOf(name) === -1) {
      list.push(name);
      saveEngineersList_(list);
    }
    return {
      ok: true,
      status: 'success',
      engineers: list,
      message: 'تمت إضافة المهندس (' + name + ') بنجاح.'
    };
  }

  if (action === 'REMOVE_ENGINEER') {
    assertAdmin_(req);
    const name = String(req.engineerName || '').trim();
    const list = getEngineersList_().filter(function(item) { return item !== name; });
    saveEngineersList_(list);
    return {
      ok: true,
      status: 'success',
      engineers: list,
      message: 'تمت إزالة المهندس (' + name + ') بنجاح.'
    };
  }

  if (action === 'RESET_COUNTER') {
    assertAdmin_(req);
    SCRIPT_PROPS.setProperty('JOB_SEQUENCE_COUNTER', '1000');
    return {
      ok: true,
      status: 'success',
      message: 'تم تصفير عداد الترقيم ليبدأ من 1000 بنجاح.'
    };
  }

  throw new Error('إجراء غير معروف في الخادم: ' + action);
}

function doGet(e) {
  cleanupLegacyNotionProps_();
  const params = (e && e.parameter) ? e.parameter : {};
  if (params.format === 'json' || params.action || params.actionType) {
    try {
      const data = dispatchApiAction_(params);
      return createJsonResponse_(data);
    } catch (err) {
      return createJsonResponse_({
        ok: false,
        status: 'error',
        message: err && err.message ? err.message : String(err)
      });
    }
  }

  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('نظام التوثيق والمهام الهندسية')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doPost(e) {
  try {
    cleanupLegacyNotionProps_();
    const payload = parseIncomingPayload_(e);
    const result = dispatchApiAction_(payload);
    if (result && typeof result === 'object' && !result.status) {
      result.status = result.ok === false ? 'error' : 'success';
    }
    return createJsonResponse_(result);
  } catch (err) {
    return createJsonResponse_({
      ok: false,
      status: 'error',
      message: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * حفظ إعدادات التكامل والمستخدمين وكلمات المرور ومصادر المستندات (ADMIN فقط)
 */
function handleSaveIntegrationConfig_(req) {
  const ctx = assertAdmin_(req);
  cleanupLegacyNotionProps_();

  const currentSettings = getSanitizedSettings_();
  const dailyId = extractDocId_(req.dailyLogDocId || req.dailyLogSource || '') || currentSettings.dailyLogDocId;
  const archiveId = extractDocId_(req.archiveDocId || '') || currentSettings.archiveDocId || DEFAULT_ARCHIVE_DOC_ID;
  const folderId = extractDocId_(req.driveFolderId || '') || currentSettings.driveFolderId;

  if (dailyId) SCRIPT_PROPS.setProperty('DAILY_LOG_DOC_ID', dailyId);
  if (archiveId) SCRIPT_PROPS.setProperty('ARCHIVE_DOC_ID', archiveId);
  if (folderId) SCRIPT_PROPS.setProperty('DRIVE_FOLDER_ID', folderId);
  if (req.dailyLogSource) SCRIPT_PROPS.setProperty('DAILY_LOG_SOURCE_NAME', stripNotionWord_(String(req.dailyLogSource)));
  if (req.dailyLogSyncDate) SCRIPT_PROPS.setProperty('DAILY_LOG_SYNC_DATE', String(req.dailyLogSyncDate).trim());

  const targetUser = String(req.targetUser || '').trim().toLowerCase();
  const targetRole = String(req.targetRole || 'VIEWER').trim().toUpperCase();
  const newPassword = String(req.newPassword || '').trim();

  if (targetUser) {
    const db = getUsersDatabase_();
    const existing = db[targetUser] || {
      displayName: req.targetUser.trim(),
      label: req.targetUser.trim(),
      email: targetUser.indexOf('@') !== -1 ? targetUser : ''
    };
    existing.role = targetRole || existing.role || 'VIEWER';
    if (newPassword) {
      existing.password = newPassword;
      if ('pass' in existing) existing.pass = newPassword;
    }
    db[targetUser] = existing;
    saveUsersDatabase_(db);
  }

  return {
    ok: true,
    status: 'success',
    message: 'تم حفظ الإعدادات والصلاحيات في ScriptProperties بنجاح بواسطة ' + ctx.name + '.'
  };
}

function getSystemBootstrap(req) {
  const ctx = resolveActorContext_(req);
  const isAdmin = ctx.role === 'ADMIN';
  const settings = getSanitizedSettings_();
  const recentJobs = getRecentJobs_(30);

  return {
    ok: true,
    status: 'success',
    user: {
      name: ctx.name,
      email: ctx.email,
      role: ctx.role,
      isAdmin: isAdmin
    },
    engineers: getEngineersList_(),
    docAccess: isAdmin ? {
      canViewDocument: true,
      canSyncDocuments: true,
      dailyLogDocId: settings.dailyLogDocId,
      archiveDocId: settings.archiveDocId,
      dailyLogDocUrl: settings.dailyLogDocId ? `https://docs.google.com/document/d/${settings.dailyLogDocId}/edit?tab=${DAILY_LOG_TAB_ID}` : '',
      dailyLogTabId: DAILY_LOG_TAB_ID,
      archiveDocUrl: settings.archiveDocId ? `https://docs.google.com/document/d/${settings.archiveDocId}/edit` : ''
    } : {
      canViewDocument: false,
      canSyncDocuments: false,
      dailyLogDocId: '',
      archiveDocId: '',
      dailyLogDocUrl: '',
      archiveDocUrl: ''
    },
    settings: {
      defaultEngineer: settings.defaultEngineer,
      defaultReporter: settings.defaultReporter,
      autoSyncEnabled: isAdmin ? settings.autoSyncEnabled : false
    },
    jobs: recentJobs
  };
}

/**
 * جلب كافة البلاغات بصيغة casesMap + clientsList + serialsList المطلوبة في index.html
 */
function handleFetchAll_() {
  const settings = getSanitizedSettings_();
  const engineers = getEngineersList_();
  const casesMap = {};
  const clientsSet = {};
  const serialsSet = {};

  if (!settings.archiveDocId) {
    return {
      ok: true,
      status: 'success',
      casesMap: casesMap,
      clientsList: [],
      serialsList: [],
      engineers: engineers
    };
  }

  try {
    const doc = DocumentApp.openById(settings.archiveDocId);
    const fullText = doc.getBody().getText().replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    const blocks = fullText.split(/(?==== \[ كود المهمة:)/g).filter(function(b) {
      return b.trim().startsWith('=== [ كود المهمة:');
    });

    blocks.forEach(function(block) {
      const parsed = parseArchiveBlock_(block);
      if (!parsed || !parsed.id) return;
      casesMap[parsed.id] = parsed;
      if (parsed.location && parsed.location !== 'غير مسجلة' && parsed.location !== 'غير محدد') {
        clientsSet[parsed.location] = true;
      }
      if (parsed.serial && parsed.serial !== '-' && parsed.serial !== 'غير مسجل') {
        serialsSet[parsed.serial] = true;
      }
    });
  } catch (e) {
    // إرجاع مصفوفات فارغة بدلاً من كسر الواجهة إذا لم يُضبط معرف المستند بعد
  }

  return {
    ok: true,
    status: 'success',
    casesMap: casesMap,
    clientsList: Object.keys(clientsSet),
    serialsList: Object.keys(serialsSet),
    engineers: engineers
  };
}

function parseArchiveBlock_(block) {
  const codeMatch = block.match(/كود المهمة:\s*([^\]]+)\]/);
  if (!codeMatch) return null;
  const id = codeMatch[1].trim();

  const typeMatch = block.match(/- نوع المهمة:\s*(.+)/);
  const statusMatch = block.match(/- حالة المهمة:\s*(.+)/);
  const clientMatch = block.match(/- الجهة المراد تنفيذ المهمة بها:\s*(.+)/);
  const devLineMatch = block.match(/- نوع الجهاز:\s*(.+)/);
  const reporterMatch = block.match(/- القائم بالإبلاغ:\s*(.+)/);
  const engMatch = block.match(/- المهندس المكلف:\s*(.+)/);
  const timeLineMatch = block.match(/- توقيت الإبلاغ:\s*(.+)/);
  const detailsMatch = block.match(/- تفاصيل التنفيذ:\s*([\s\S]*?)(?=\n- النتائج والتقييم:|$)/);
  const resultsMatch = block.match(/- النتائج والتقييم:\s*([\s\S]*?)(?=\n- الأخطاء والملاحظات:|$)/);
  const errorsMatch = block.match(/- الأخطاء والملاحظات:\s*([\s\S]*?)$/);

  let device = 'غير محدد';
  let serial = 'غير مسجل';
  if (devLineMatch) {
    const parts = devLineMatch[1].split('|');
    device = (parts[0] || '').trim() || 'غير محدد';
    if (parts[1]) {
      serial = parts[1].replace(/S\/N\s*:/i, '').trim() || 'غير مسجل';
    }
  }

  let reportDate = '';
  let reportTime = '';
  let endDate = '';
  if (timeLineMatch) {
    const tStr = timeLineMatch[1];
    const dM = tStr.match(/(\d{4}-\d{2}-\d{2})/);
    if (dM) reportDate = dM[1];
    const tmM = tStr.match(/الساعة\s*([0-9:]+)/);
    if (tmM) reportTime = tmM[1];
    const endM = tStr.match(/تاريخ الانتهاء:\s*([^\n|]+)/);
    if (endM && endM[1].trim() !== 'غير محدد') endDate = endM[1].trim();
  }

  const notes = detailsMatch ? detailsMatch[1].trim() : 'لم تذكر';
  let demoStartDate = '';
  let demoEndDate = '';
  const demoM = notes.match(/\[فترة الديمو من\s+(\d{4}-\d{2}-\d{2})\s+إلى\s+(\d{4}-\d{2}-\d{2})\]/);
  if (demoM) {
    demoStartDate = demoM[1];
    demoEndDate = demoM[2];
  }

  return {
    id: id,
    task: typeMatch ? typeMatch[1].trim() : 'أخرى',
    status: statusMatch ? statusMatch[1].trim() : 'تم الانتهاء بنجاح',
    location: clientMatch ? clientMatch[1].trim() : 'غير مسجلة',
    device: device,
    serial: serial,
    reporter: reporterMatch ? reporterMatch[1].trim() : '',
    engineer: engMatch ? engMatch[1].trim() : '',
    reportDate: reportDate,
    reportTime: reportTime,
    endDate: endDate,
    demoStartDate: demoStartDate,
    demoEndDate: demoEndDate,
    notes: notes,
    results: resultsMatch ? resultsMatch[1].trim() : 'لم تذكر',
    errors: errorsMatch ? errorsMatch[1].trim() : 'لا توجد أخطاء'
  };
}

function getNextJobSequence_() {
  const current = parseInt(SCRIPT_PROPS.getProperty('JOB_SEQUENCE_COUNTER') || '1000', 10);
  const next = isNaN(current) ? 1001 : current + 1;
  SCRIPT_PROPS.setProperty('JOB_SEQUENCE_COUNTER', String(next));
  return next;
}

/**
 * إنشاء أو تحديث بلاغ في مستند التوثيق ورفع المرفقات إلى Google Drive
 */
function handleCreateOrUpdateCase_(mode, req) {
  const ctx = resolveActorContext_(req);
  const settings = getSanitizedSettings_();

  if (!settings.archiveDocId) {
    throw new Error('لم يتم ضبط معرّف مستند التوثيق بعد. يرجى ضبطه من إعدادات النظام (ADMIN).');
  }

  const reportDate = String(req.reportDate || Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd')).trim();
  const reportTime = String(req.reportTime || Utilities.formatDate(new Date(), 'Africa/Cairo', 'HH:mm')).trim();
  const endDate = String(req.endDate || 'غير محدد').trim() || 'غير محدد';
  const taskId = (mode === 'UPDATE' && req.taskId)
    ? String(req.taskId).trim()
    : `JOB-${reportDate}-${getNextJobSequence_()}`;

  const createdAt = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm:ss');

  // رفع المرفقات إن وجدت
  let uploadedCount = 0;
  const attachmentLinks = [];
  if (Array.isArray(req.attachments) && req.attachments.length > 0) {
    const folder = settings.driveFolderId
      ? DriveApp.getFolderById(settings.driveFolderId)
      : DriveApp.getRootFolder();

    req.attachments.forEach(function(att) {
      if (!att || !att.base64) return;
      const b64 = String(att.base64).replace(/^data:[^;]+;base64,/, '');
      const bytes = Utilities.base64Decode(b64);
      const blob = Utilities.newBlob(bytes, att.mimeType || 'application/octet-stream', taskId + '_' + (att.name || 'attachment'));
      const file = folder.createFile(blob);
      uploadedCount++;
      attachmentLinks.push(file.getName() + ': ' + file.getUrl());
    });
  }

  let detailsText = String(req.executionNotes || req.details || '').trim();
  if (attachmentLinks.length > 0) {
    detailsText += (detailsText ? ' | ' : '') + '[مرفقات Drive: ' + attachmentLinks.join(' ؛ ') + ']';
  }

  const recordData = {
    reportDate: reportDate,
    reportTime: reportTime,
    endDate: endDate,
    taskType: req.task || req.taskType || 'مهمة فنية',
    status: req.taskStatus || req.status || 'تم الانتهاء بنجاح',
    client: req.location || req.client || 'غير محدد',
    deviceName: req.device || req.deviceName || 'غير محدد',
    serial: req.serial || '-',
    reporter: req.reporter || settings.defaultReporter,
    assignedEng: req.engineer || req.assignedEng || settings.defaultEngineer,
    accessories: '',
    details: detailsText || 'لم تذكر',
    results: req.results || 'لم تذكر',
    errors: req.errors || 'لا توجد أخطاء'
  };

  const formattedRecord = formatForArchiveSystem_(taskId, createdAt, ctx.name, recordData);
  const archiveDoc = DocumentApp.openById(settings.archiveDocId);
  const body = archiveDoc.getBody();

  if (mode === 'UPDATE' && req.taskId) {
    const fullText = body.getText();
    const blockRegex = new RegExp('=== \\[ كود المهمة: ' + escapeRegExp_(taskId) + ' \\][\\s\\S]*?(?==== \\[ كود المهمة:|$)');
    if (blockRegex.test(fullText)) {
      const updatedFull = fullText.replace(blockRegex, formattedRecord + '\n');
      body.setText(updatedFull);
    } else {
      body.appendParagraph(formattedRecord);
    }
  } else {
    body.appendParagraph(formattedRecord);
  }

  archiveDoc.saveAndClose();

  return {
    ok: true,
    status: 'success',
    taskId: taskId,
    jobCode: taskId,
    uploadedCount: uploadedCount,
    message: mode === 'UPDATE'
      ? `تم تحديث البلاغ (${taskId}) بنجاح.`
      : `تم تسجيل المهمة بنجاح بكود: ${taskId}`
  };
}

function handleDeleteCase_(req) {
  const settings = getSanitizedSettings_();
  const taskId = String(req.taskId || '').trim();
  if (!taskId) throw new Error('يرجى تحديد كود البلاغ المراد حذفه.');
  if (!settings.archiveDocId) throw new Error('لم يتم ضبط معرّف مستند التوثيق.');

  const archiveDoc = DocumentApp.openById(settings.archiveDocId);
  const body = archiveDoc.getBody();
  const fullText = body.getText();
  const blockRegex = new RegExp('=== \\[ كود المهمة: ' + escapeRegExp_(taskId) + ' \\][\\s\\S]*?(?==== \\[ كود المهمة:|$)');
  if (!blockRegex.test(fullText)) {
    throw new Error('لم يتم العثور على البلاغ المطلوب حذفه: ' + taskId);
  }
  body.setText(fullText.replace(blockRegex, '').trim());
  archiveDoc.saveAndClose();

  return {
    ok: true,
    status: 'success',
    taskId: taskId,
    message: 'تم حذف البلاغ (' + taskId + ') بنجاح.'
  };
}

function escapeRegExp_(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripNotionWord_(val) {
  if (typeof val !== 'string') return '';
  const cleaned = val.replace(/\bnotion\b/gi, '').trim();
  return /^ضع_هنا_معرف_/i.test(cleaned) ? '' : cleaned;
}

function cleanupLegacyNotionProps_() {
  const props = SCRIPT_PROPS.getProperties();
  Object.keys(props).forEach(function(k) {
    if (/notion/i.test(k)) {
      SCRIPT_PROPS.deleteProperty(k);
    } else if (typeof props[k] === 'string' && /\bnotion\b/i.test(props[k])) {
      SCRIPT_PROPS.setProperty(k, stripNotionWord_(props[k]));
    }
  });
}


function normalizePlasmaDeviceName_(name) {
  const cleaned = String(name || '').replace(/\s*\(التعقيم البلازمي\)/g, '').trim();
  if (/sterlink|fps-15s/i.test(cleaned)) {
    return 'STERLINK FPS-15s Plus / FPS-15SP';
  }
  return cleaned;
}

function sanitizeSettingsPayload_(raw) {
  const rawDaily = stripNotionWord_(String(raw.dailyLogDocId || ''));
  const rawArchive = stripNotionWord_(String(raw.archiveDocId || ''));
  const rawFolder = stripNotionWord_(String(raw.driveFolderId || ''));

  const dailyId = extractDocId_(rawDaily) || stripNotionWord_(DEFAULT_DAILY_LOG_DOC_ID);
  const archiveId = extractDocId_(rawArchive) || stripNotionWord_(DEFAULT_ARCHIVE_DOC_ID);
  const folderId = extractDocId_(rawFolder) || stripNotionWord_(DEFAULT_DRIVE_FOLDER_ID);

  return {
    dailyLogDocId: dailyId,
    archiveDocId: archiveId,
    driveFolderId: folderId,
    defaultEngineer: stripNotionWord_(String(raw.defaultEngineer || 'طارق علام (مدير الصيانة)')) || 'طارق علام (مدير الصيانة)',
    defaultReporter: stripNotionWord_(String(raw.defaultReporter || 'مدير القسم')) || 'مدير القسم',
    autoSyncEnabled: Boolean(raw.autoSyncEnabled)
  };
}

function getSanitizedSettings_() {
  return sanitizeSettingsPayload_({
    dailyLogDocId: SCRIPT_PROPS.getProperty('DAILY_LOG_DOC_ID') || DEFAULT_DAILY_LOG_DOC_ID,
    archiveDocId: SCRIPT_PROPS.getProperty('ARCHIVE_DOC_ID') || DEFAULT_ARCHIVE_DOC_ID,
    driveFolderId: SCRIPT_PROPS.getProperty('DRIVE_FOLDER_ID') || DEFAULT_DRIVE_FOLDER_ID,
    defaultEngineer: SCRIPT_PROPS.getProperty('DEFAULT_ENGINEER') || 'طارق علام (مدير الصيانة)',
    defaultReporter: SCRIPT_PROPS.getProperty('DEFAULT_REPORTER') || 'مدير القسم',
    autoSyncEnabled: SCRIPT_PROPS.getProperty('AUTO_SYNC_ENABLED') === 'true'
  });
}

function extractDocId_(urlOrId) {
  const cleaned = stripNotionWord_(urlOrId);
  if (!cleaned) return '';
  const m = cleaned.match(/\/(?:d|folders)\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : cleaned;
}

/**
 * مزامنة الوثائق: قراءة النقاط الجديدة من مستند اليوميات وترحيلها إلى مستند التوثيق (ADMIN فقط)
 */
function syncDailyLogToSystem(req) {
  const ctx = assertAdmin_(req);
  const settings = getSanitizedSettings_();

  if (!settings.dailyLogDocId || !settings.archiveDocId) {
    throw new Error('يرجى تحديد معرّف مستند اليوميات ومستند التوثيق أولاً من الإعدادات.');
  }

  const logDoc = DocumentApp.openById(settings.dailyLogDocId);
  let logBody = logDoc.getBody();
  const targetTabId = String((req && req.tabId) || DAILY_LOG_TAB_ID).trim();
  if (typeof logDoc.getTabs === 'function') {
    const tabs = logDoc.getTabs();
    const matchedTab = tabs.find(function(t) {
      return t.getId() === targetTabId || /daily\s*log|يوميات/i.test(t.getTitle());
    });
    if (matchedTab && typeof matchedTab.asDocumentTab === 'function') {
      logBody = matchedTab.asDocumentTab().getBody();
    }
  }

  const archiveDoc = DocumentApp.openById(settings.archiveDocId);
  const archiveBody = archiveDoc.getBody();

  const serialMap = buildSerialLookupMap_(archiveBody.getText());
  let currentDate = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd');
  let syncedCount = 0;
  const syncedEntries = [];

  const numChildren = logBody.getNumChildren();
  for (let i = 0; i < numChildren; i++) {
    const child = logBody.getChild(i);

    if (child.getType() === DocumentApp.ElementType.PARAGRAPH) {
      const p = child.asParagraph();
      const heading = p.getHeading();
      if (heading === DocumentApp.ParagraphHeading.HEADING2 || heading === DocumentApp.ParagraphHeading.HEADING1) {
        const dateMatch = p.getText().match(/(\d{4}-\d{2}-\d{2})/);
        if (dateMatch) {
          currentDate = dateMatch[1];
        }
      }
    }

    if (child.getType() === DocumentApp.ElementType.LIST_ITEM) {
      const item = child.asListItem();
      const text = item.getText().trim();

      if (!text.startsWith('[') || text.includes('[تم الترحيل:')) {
        continue;
      }

      const parsed = parseLogEntry_(text, currentDate, serialMap, settings);
      if (!parsed) continue;
      parsed.deviceName = normalizePlasmaDeviceName_(parsed.deviceName);

      const targetSyncDate = String(req.syncDate || '').trim();
      if (targetSyncDate && parsed.reportDate !== targetSyncDate) {
        continue;
      }

      const jobCode = `JOB-${parsed.reportDate}-${getNextJobSequence_()}`;
      const createdAt = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm:ss');

      const formattedRecord = formatForArchiveSystem_(jobCode, createdAt, ctx.name, parsed);
      const addedPara = archiveBody.appendParagraph(formattedRecord);
      addedPara.setAlignment(DocumentApp.HorizontalAlignment.RIGHT);

      item.appendText(` [تم الترحيل: ${jobCode}]`);
      syncedCount++;
      syncedEntries.push({
        date: parsed.reportDate + ' ' + parsed.reportTime,
        category: parsed.taskType,
        location: parsed.client,
        engineer: parsed.assignedEng,
        status: parsed.status,
        notes: parsed.details
      });
    }
  }

  logDoc.saveAndClose();
  if (settings.archiveDocId !== settings.dailyLogDocId) {
    archiveDoc.saveAndClose();
  }

  return {
    ok: true,
    status: 'success',
    tabId: targetTabId,
    syncedCount: syncedCount,
    dailyLogs: syncedEntries,
    message: `تمت مزامنة وترحيل (${syncedCount}) بند من تبويب سجل اليوميات (${targetTabId}) بنجاح بواسطة ${ctx.name}.`,
    jobs: getRecentJobs_(30)
  };
}

function getRecentJobs_(limit) {
  const settings = getSanitizedSettings_();
  if (!settings.archiveDocId) return [];

  try {
    const doc = DocumentApp.openById(settings.archiveDocId);
    const fullText = doc.getBody().getText().replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
    const blocks = fullText.split(/(?==== \[ كود المهمة:)/g).filter(b => b.trim().startsWith('=== [ كود المهمة:'));

    return blocks.slice(-(limit || 30)).reverse().map(function(block) {
      const codeMatch = block.match(/كود المهمة:\s*([^\]]+)\]/);
      const typeMatch = block.match(/- نوع المهمة:\s*(.+)/);
      const statusMatch = block.match(/- حالة المهمة:\s*(.+)/);
      const clientMatch = block.match(/- الجهة المراد تنفيذ المهمة بها:\s*(.+)/);
      const deviceMatch = block.match(/- نوع الجهاز:\s*(.+)/);
      const engMatch = block.match(/- المهندس المكلف:\s*(.+)/);
      const dateMatch = block.match(/- توقيت الإبلاغ:\s*(.+)/);
      const detailsMatch = block.match(/- تفاصيل التنفيذ:\s*(.+)/);

      return {
        code: codeMatch ? codeMatch[1].trim() : '-',
        type: typeMatch ? typeMatch[1].trim() : '-',
        status: statusMatch ? statusMatch[1].trim() : '-',
        client: clientMatch ? clientMatch[1].trim() : '-',
        device: deviceMatch ? deviceMatch[1].trim() : '-',
        engineer: engMatch ? engMatch[1].trim() : '-',
        date: dateMatch ? dateMatch[1].trim() : '-',
        details: detailsMatch ? detailsMatch[1].trim() : '-',
        raw: block.trim()
      };
    });
  } catch (e) {
    return [];
  }
}

function parseLogEntry_(text, defaultDate, serialMap, settings) {
  const bracketMatch = text.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (!bracketMatch) return null;

  const rawMeta = bracketMatch[1].trim();
  let narrative = bracketMatch[2].trim();

  if (!rawMeta || !narrative) {
    return null;
  }

  const metaParts = rawMeta.split('|').map(s => s.trim()).filter(Boolean);
  if (metaParts.length === 0) return null;

  let status = 'قيد التنفيذ';
  if (narrative.includes('✅')) {
    status = 'تم الانتهاء بنجاح';
    narrative = narrative.replace(/✅/g, '').trim();
  } else if (narrative.includes('⏳')) {
    status = 'قيد التنفيذ';
    narrative = narrative.replace(/⏳/g, '').trim();
  } else if (narrative.includes('⚠️')) {
    status = 'يحتاج مراجعة';
    narrative = narrative.replace(/⚠️/g, '').trim();
  }

  if (!narrative || narrative.length < 2) {
    return null;
  }

  const rawTaskType = metaParts[0];
  const taskTypeMap = {
    'فحص': 'فحص جهاز طبي',
    'تجهيز': 'تجهيز جهاز طبي',
    'توريد': 'توريد جهاز طبي',
    'تركيب': 'تركيب جهاز طبي',
    'صيانة': 'صيانة جهاز طبي',
    'سحب ديمو': 'سحب جهاز ديمو',
    'مخازن وعهد': 'حركة مخازن وعهد',
    'مالية وعقود': 'إجراءات مالية وعقود',
    'تقييم أداء': 'متابعة وتقييم أداء'
  };

  if (!taskTypeMap[rawTaskType] && metaParts.length < 2) {
    return null;
  }

  const taskType = taskTypeMap[rawTaskType] || rawTaskType;

  let serial = '-';
  let client = 'غير محدد';
  let deviceName = '';
  let assignedEng = settings.defaultEngineer || 'طارق علام';
  let reporter = settings.defaultReporter || 'مدير القسم';
  let endDate = 'غير محدد';
  let reportTime = '14:00';

  metaParts.slice(1).forEach(part => {
    if (/^SN\s*:/i.test(part)) {
      serial = part.replace(/^SN\s*:/i, '').trim();
    } else if (/^الجهاز\s*:/.test(part)) {
      deviceName = part.replace(/^الجهاز\s*:/, '').trim();
    } else if (/^المهندس\s*:/.test(part)) {
      assignedEng = part.replace(/^المهندس\s*:/, '').trim();
    } else if (/^المبلغ\s*:/.test(part)) {
      reporter = part.replace(/^المبلغ\s*:/, '').trim();
    } else if (/^انتهاء\s*:/.test(part)) {
      endDate = part.replace(/^انتهاء\s*:/, '').trim();
    } else if (/^الساعة\s*:/.test(part)) {
      reportTime = part.replace(/^الساعة\s*:/, '').trim();
    } else if (client === 'غير محدد') {
      client = part;
    }
  });

  if (!deviceName && serial !== '-' && serialMap[serial]) {
    deviceName = serialMap[serial];
  } else if (!deviceName) {
    deviceName = 'غير محدد';
  }

  const accessoriesBlock = extractAccessories_(narrative);
  const cleanNarrative = narrative.replace(/الملحقات\s*:.*$/i, '').trim();

  let results = 'لم تذكر';
  let errors = 'لا توجد أخطاء';
  const resMatch = cleanNarrative.match(/نتيجة\s*:\s*([^.؛]+)/);
  if (resMatch) results = resMatch[1].trim();
  const errMatch = cleanNarrative.match(/خطأ\s*:\s*([^.؛]+)/);
  if (errMatch) errors = errMatch[1].trim();

  return {
    reportDate: defaultDate,
    reportTime: reportTime,
    endDate: endDate,
    taskType: taskType,
    status: status,
    client: client,
    deviceName: deviceName,
    serial: serial,
    reporter: reporter,
    assignedEng: assignedEng,
    accessories: accessoriesBlock,
    details: cleanNarrative,
    results: results,
    errors: errors
  };
}

function extractAccessories_(text) {
  const accMatch = text.match(/الملحقات\s*:\s*(.*)$/i);
  if (!accMatch) return '';

  const rawAcc = accMatch[1];
  let printerStr = 'النوع=- | الموديل=- | S/N=-';
  let upsStr = 'النوع=- | الموديل=- | S/N=-';

  const pMatch = rawAcc.match(/طابعة\s+([^\s،]+)(?:\s+موديل\s+([^\s،]+))?/i);
  if (pMatch) {
    printerStr = `النوع=${pMatch[1] || '-'} | الموديل=${pMatch[2] || '-'} | S/N=-`;
  }

  const uMatch = rawAcc.match(/UPS\s+([^\s،]+)(?:\s+موديل\s+([^،.]+))?/i);
  if (uMatch) {
    upsStr = `النوع=${uMatch[1] || '-'} | الموديل=${uMatch[2] ? uMatch[2].trim() : '-'} | S/N=-`;
  }

  return `[ملحقات الجهاز: الطابعة: ${printerStr} ؛ UPS: ${upsStr}] `;
}

function buildSerialLookupMap_(archiveText) {
  const map = {};
  const regex = /- نوع الجهاز:\s*([^|\n]+)\|\s*S\/N:\s*([^\s\n]+)/g;
  let match;
  while ((match = regex.exec(archiveText)) !== null) {
    const dev = match[1].trim();
    const sn = match[2].trim();
    if (sn && sn !== '-' && dev !== 'غير محدد') {
      map[sn] = dev;
    }
  }
  return map;
}

function formatForArchiveSystem_(jobCode, createdAt, creatorName, d) {
  return [
    `=== [ كود المهمة: ${jobCode} ] (إنشاء بتاريخ: ${createdAt} بواسطة: ${creatorName}) ===`,
    `- نوع المهمة: ${d.taskType}`,
    `- حالة المهمة: ${d.status}`,
    `- الجهة المراد تنفيذ المهمة بها: ${d.client}`,
    `- نوع الجهاز: ${d.deviceName} | S/N: ${d.serial}`,
    `- القائم بالإبلاغ: ${d.reporter}`,
    `- المهندس المسؤول: طارق علام (مدير الصيانة)`,
    `- المهندس المكلف: ${d.assignedEng}`,
    `- توقيت الإبلاغ: ${d.reportDate} (الساعة ${d.reportTime}) | تاريخ الانتهاء: ${d.endDate}`,
    `- تفاصيل التنفيذ: ${d.accessories}${d.details}`,
    `- النتائج والتقييم: ${d.results}`,
    `- الأخطاء والملاحظات: ${d.errors}`,
    ''
  ].join('\n');
}
