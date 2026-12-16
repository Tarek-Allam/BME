const SCRIPT_PROPS = PropertiesService.getScriptProperties();

// المعرّفات الافتراضية للمستندات (يمكن تعديلها من واجهة الإعدادات بواسطة ADMIN)
const DEFAULT_DAILY_LOG_DOC_ID = '1lRtJn33qK8Ozlv0C7zCtmJpBU-N4VXqvyYnQEnj-aGk';
const DEFAULT_ARCHIVE_DOC_ID   = '1lRtJn33qK8Ozlv0C7zCtmJpBU-N4VXqvyYnQEnj-aGk';
const DAILY_LOG_TAB_ID         = 't.wvtpd5mzkruy';

// تعريف المستخدمين وصلاحياتهم
const USERS_ROLES = {
  'tarekallam.bme@gmail.com': { name: 'Tarek', role: 'ADMIN' }
};

function createJsonResponse_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function parseIncomingPayload_(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return {};
  }
  const raw = String(e.postData.contents).trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_) {
    // دعم استلام بيانات مرسلة بصيغة URL-encoded مثل payload=... أو data=...
    const params = e.parameter || {};
    if (params.payload) return JSON.parse(params.payload);
    if (params.data) return JSON.parse(params.data);
    throw new Error('تعذر تحليل جسم الطلب إلى JSON صالح.');
  }
}

function dispatchApiAction_(payload) {
  const req = payload || {};
  const action = String(req.action || req.actionType || '').trim().toUpperCase();

  if (!action || action === 'BOOTSTRAP' || action === 'GET_BOOTSTRAP') {
    return getSystemBootstrap();
  }
  if (action === 'SAVE_SETTINGS' || action === 'UPDATE_SETTINGS') {
    return saveSystemSettings(req.settings || req.patch || req);
  }
  if (action === 'CREATE_JOB' || action === 'ADD_JOB') {
    return createManualJob(req.formData || req.data || req.patch || req);
  }
  if (action === 'SYNC_LOG' || action === 'SYNC_DAILY_LOG') {
    return syncDailyLogToSystem();
  }
  if (action === 'GET_JOBS' || action === 'FETCH_ALL' || action === 'LIST_JOBS') {
    return {
      ok: true,
      jobs: getRecentJobs_(Number(req.limit) || 30)
    };
  }
  if (action === 'LOGIN' || action === 'PING') {
    const boot = getSystemBootstrap();
    return Object.assign({ ok: true, status: 'ok' }, boot);
  }

  throw new Error('إجراء غير معروف في الخادم: ' + action);
}

/**
 * نقطة الدخول لتطبيق الويب (واجهة HTML أو طلبات GET/JSONP)
 */

function buildAnalyticsSummary_(casesMap) {
  var keys = Object.keys(casesMap || {});
  var total = keys.length;
  var byStatus = {};
  var byEngineer = {};
  var byDevice = {};
  var withErrors = 0;

  keys.forEach(function(id) {
    var rec = casesMap[id] || {};
    var st = (rec.status || "غير محدد").trim();
    byStatus[st] = (byStatus[st] || 0) + 1;

    var dev = (rec.device || "غير محدد").trim();
    byDevice[dev] = (byDevice[dev] || 0) + 1;

    var engs = (rec.engineer || "غير محدد").split(/\s*\+\s*|\s*,\s*/);
    engs.forEach(function(e) {
      var cleanE = (e || "").trim();
      if (cleanE) byEngineer[cleanE] = (byEngineer[cleanE] || 0) + 1;
    });

    if (rec.errors && rec.errors !== "لا توجد أخطاء" && rec.errors.trim() !== "") {
      withErrors++;
    }
  });

  return {
    totalTasks: total,
    withErrors: withErrors,
    byStatus: byStatus,
    byEngineer: byEngineer,
    byDevice: byDevice
  };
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

/**
 * معالجة طلبات POST وإرجاع JSON صريح دائماً (بدون أي تغليف مثل handleJSON)
 */
function doPost(e) {
  try {
    cleanupLegacyNotionProps_();
    const payload = parseIncomingPayload_(e);
    const result = dispatchApiAction_(payload);
    if (result && typeof result === 'object' && !result.status) {
      result.status = result.ok === false ? 'error' : 'ok';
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
 * التحقق من هوية وصلاحية المستخدم الحالي
 */
function getCurrentUserContext_() {
  const email = (Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  const matched = USERS_ROLES[email] || {
    name: email ? email.split('@')[0] : 'مستخدم',
    role: 'USER'
  };
  return {
    email: email,
    name: matched.name,
    role: matched.role.toUpperCase()
  };
}

function assertAdmin_() {
  const ctx = getCurrentUserContext_();
  if (ctx.role !== 'ADMIN') {
    throw new Error('غير مسموح: هذه الصلاحية متاحة لمدير النظام (ADMIN) فقط.');
  }
  return ctx;
}

/**
 * تهيئة البيانات عند فتح التطبيق (مع عزل صلاحيات المستند والمزامنة لـ ADMIN فقط)
 */
function getSystemBootstrap() {
  const ctx = getCurrentUserContext_();
  const isAdmin = ctx.role === 'ADMIN';

  cleanupLegacyNotionProps_();
  const settings = getSanitizedSettings_();
  const recentJobs = getRecentJobs_(30);

  return {
    ok: true,
    status: 'ok',
    user: {
      name: ctx.name,
      email: ctx.email,
      role: ctx.role,
      isAdmin: isAdmin
    },
    docAccess: isAdmin ? {
      canViewDocument: true,
      canSyncDocuments: true,
      dailyLogDocId: settings.dailyLogDocId,
      archiveDocId: settings.archiveDocId,
      dailyLogDocUrl: settings.dailyLogDocId ? `https://docs.google.com/document/d/${settings.dailyLogDocId}/edit?tab=${DAILY_LOG_TAB_ID}` : '',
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
 * حفظ الإعدادات وتنظيف أي بقايا لكلمة NOTION نهائياً
 */
function saveSystemSettings(inputSettings) {
  const ctx = assertAdmin_();
  cleanupLegacyNotionProps_();

  const cleanData = sanitizeSettingsPayload_(inputSettings || {});

  SCRIPT_PROPS.setProperty('DAILY_LOG_DOC_ID', cleanData.dailyLogDocId);
  SCRIPT_PROPS.setProperty('ARCHIVE_DOC_ID', cleanData.archiveDocId);
  SCRIPT_PROPS.setProperty('DEFAULT_ENGINEER', cleanData.defaultEngineer);
  SCRIPT_PROPS.setProperty('DEFAULT_REPORTER', cleanData.defaultReporter);
  SCRIPT_PROPS.setProperty('AUTO_SYNC_ENABLED', String(cleanData.autoSyncEnabled));

  // تنظيف شامل لأي خصائص قديمة تحتوي على NOTION
  const allProps = SCRIPT_PROPS.getProperties();
  Object.keys(allProps).forEach(function(key) {
    if (/notion/i.test(key)) {
      SCRIPT_PROPS.deleteProperty(key);
    } else if (typeof allProps[key] === 'string' && /\bnotion\b/i.test(allProps[key])) {
      SCRIPT_PROPS.setProperty(key, stripNotionWord_(allProps[key]));
    }
  });

  return {
    ok: true,
    status: 'ok',
    message: 'تم حفظ الإعدادات بنجاح وتحديث بيانات النظام.',
    updatedBy: ctx.name,
    docAccess: {
      canViewDocument: true,
      canSyncDocuments: true,
      dailyLogDocId: cleanData.dailyLogDocId,
      archiveDocId: cleanData.archiveDocId,
      dailyLogDocUrl: cleanData.dailyLogDocId ? `https://docs.google.com/document/d/${cleanData.dailyLogDocId}/edit` : '',
      archiveDocUrl: cleanData.archiveDocId ? `https://docs.google.com/document/d/${cleanData.archiveDocId}/edit` : ''
    }
  };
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

function sanitizeSettingsPayload_(raw) {
  const rawDaily = stripNotionWord_(String(raw.dailyLogDocId || ''));
  const rawArchive = stripNotionWord_(String(raw.archiveDocId || ''));

  const dailyId = extractDocId_(rawDaily) || stripNotionWord_(DEFAULT_DAILY_LOG_DOC_ID);
  const archiveId = extractDocId_(rawArchive) || stripNotionWord_(DEFAULT_ARCHIVE_DOC_ID);

  return {
    dailyLogDocId: dailyId,
    archiveDocId: archiveId,
    defaultEngineer: stripNotionWord_(String(raw.defaultEngineer || 'طارق علام (مدير الصيانة)')) || 'طارق علام (مدير الصيانة)',
    defaultReporter: stripNotionWord_(String(raw.defaultReporter || 'مدير القسم')) || 'مدير القسم',
    autoSyncEnabled: Boolean(raw.autoSyncEnabled)
  };
}

function getSanitizedSettings_() {
  return sanitizeSettingsPayload_({
    dailyLogDocId: SCRIPT_PROPS.getProperty('DAILY_LOG_DOC_ID') || DEFAULT_DAILY_LOG_DOC_ID,
    archiveDocId: SCRIPT_PROPS.getProperty('ARCHIVE_DOC_ID') || DEFAULT_ARCHIVE_DOC_ID,
    defaultEngineer: SCRIPT_PROPS.getProperty('DEFAULT_ENGINEER') || 'طارق علام (مدير الصيانة)',
    defaultReporter: SCRIPT_PROPS.getProperty('DEFAULT_REPORTER') || 'مدير القسم',
    autoSyncEnabled: SCRIPT_PROPS.getProperty('AUTO_SYNC_ENABLED') === 'true'
  });
}

function extractDocId_(urlOrId) {
  const cleaned = stripNotionWord_(urlOrId);
  if (!cleaned) return '';
  const m = cleaned.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : cleaned;
}

/**
 * إنشاء مهمة جديدة يدوياً من الواجهة وحفظها في مستند التوثيق
 */
function createManualJob(formData) {
  const ctx = getCurrentUserContext_();
  const settings = getSanitizedSettings_();

  if (!settings.archiveDocId) {
    throw new Error('لم يتم ضبط معرّف مستند التوثيق بعد. يرجى التواصل مع مدير النظام (ADMIN).');
  }

  const reportDate = (formData.reportDate || Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd')).trim();
  const reportTime = (formData.reportTime || Utilities.formatDate(new Date(), 'Africa/Cairo', 'HH:mm')).trim();
  const endDate = (formData.endDate || 'غير محدد').trim();
  const randomSeq = Math.floor(1000 + Math.random() * 9000);
  const jobCode = `JOB-${reportDate}-${randomSeq}`;
  const createdAt = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm:ss');

  const printerPart = `النوع=${formData.printerType || '-'} | الموديل=${formData.printerModel || '-'} | S/N=${formData.printerSn || '-'}`;
  const upsPart = `النوع=${formData.upsType || '-'} | الموديل=${formData.upsModel || '-'} | S/N=${formData.upsSn || '-'}`;
  const hasAcc = (formData.printerType || formData.printerModel || formData.upsType || formData.upsModel);
  const accPrefix = hasAcc ? `[ملحقات الجهاز: الطابعة: ${printerPart} ؛ UPS: ${upsPart}] ` : '';

  const recordData = {
    reportDate: reportDate,
    reportTime: reportTime,
    endDate: endDate,
    taskType: formData.taskType || 'مهمة فنية',
    status: formData.status || 'قيد التنفيذ',
    client: formData.client || 'غير محدد',
    deviceName: formData.deviceName || 'غير محدد',
    serial: formData.serial || '-',
    reporter: formData.reporter || settings.defaultReporter,
    assignedEng: formData.assignedEng || settings.defaultEngineer,
    accessories: accPrefix,
    details: formData.details || '',
    results: formData.results || 'لم تذكر',
    errors: formData.errors || 'لا توجد أخطاء'
  };

  const formattedRecord = formatForArchiveSystem_(jobCode, createdAt, ctx.name, recordData);
  const archiveDoc = DocumentApp.openById(settings.archiveDocId);
  archiveDoc.getBody().appendParagraph(formattedRecord);
  archiveDoc.saveAndClose();

  return {
    ok: true,
    status: 'ok',
    jobCode: jobCode,
    message: `تم تسجيل المهمة بنجاح بكود: ${jobCode}`,
    jobs: getRecentJobs_(30)
  };
}

/**
 * مزامنة الوثائق: قراءة النقاط الجديدة من مستند اليوميات وترحيلها إلى مستند التوثيق (ADMIN فقط)
 */
function syncDailyLogToSystem() {
  const ctx = assertAdmin_();
  const settings = getSanitizedSettings_();

  if (!settings.dailyLogDocId || !settings.archiveDocId) {
    throw new Error('يرجى تحديد معرّف مستند اليوميات ومستند التوثيق أولاً من الإعدادات.');
  }

  const logDoc = DocumentApp.openById(settings.dailyLogDocId);
  let logBody = logDoc.getBody();
  if (typeof logDoc.getTabs === 'function') {
    const tabs = logDoc.getTabs();
    const matchedTab = tabs.find(function(t) {
      return t.getId() === DAILY_LOG_TAB_ID || /daily\s*log|يوميات/i.test(t.getTitle());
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

      const randomSeq = Math.floor(1000 + Math.random() * 9000);
      const jobCode = `JOB-${parsed.reportDate}-${randomSeq}`;
      const createdAt = Utilities.formatDate(new Date(), 'Africa/Cairo', 'yyyy-MM-dd HH:mm:ss');

      const formattedRecord = formatForArchiveSystem_(jobCode, createdAt, ctx.name, parsed);
      archiveBody.appendParagraph(formattedRecord);

      item.appendText(` [تم الترحيل: ${jobCode}]`);
      syncedCount++;
    }
  }

  logDoc.saveAndClose();
  if (settings.archiveDocId !== settings.dailyLogDocId) {
    archiveDoc.saveAndClose();
  }

  return {
    ok: true,
    status: 'ok',
    syncedCount: syncedCount,
    message: `تمت مزامنة وترحيل (${syncedCount}) مهمة بنجاح بواسطة ${ctx.name}.`,
    jobs: getRecentJobs_(30)
  };
}

/**
 * قراءة أحدث المهام من مستند التوثيق لعرضها في الواجهة
 */
function getRecentJobs_(limit) {
  const settings = getSanitizedSettings_();
  if (!settings.archiveDocId) return [];

  try {
    const doc = DocumentApp.openById(settings.archiveDocId);
    const fullText = doc.getBody().getText();
    const blocks = fullText.split(/(?==== \[ كود المهمة:)/g).filter(b => b.trim().startsWith('=== [ كود المهمة:'));

    const parsedBlocks = blocks.slice(-(limit || 30)).reverse().map(function(block) {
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

    return parsedBlocks;
  } catch (e) {
    return [];
  }
}

function parseLogEntry_(text, defaultDate, serialMap, settings) {
  const bracketMatch = text.match(/^\[([^\]]+)\]\s*(.*)$/);
  if (!bracketMatch) return null;

  const metaParts = bracketMatch[1].split('|').map(s => s.trim());
  let narrative = bracketMatch[2].trim();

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

  const rawTaskType = metaParts[0] || 'مهمة فنية';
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
