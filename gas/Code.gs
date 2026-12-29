/**
 * Settlement 프로젝트 백엔드 (Google Apps Script Web App)
 *
 * 배포 절차:
 * 1. 대상 구글시트(https://docs.google.com/spreadsheets/d/10ulJzwqjxS6Gc-I6HsEtrljYn-OgBJ7q7yuhSY8u4Pg)를 연다.
 * 2. 확장 프로그램 > Apps Script 를 열고, 기본 Code.gs 내용을 이 파일 내용으로 전부 교체한다.
 * 3. 저장 후 상단 실행(▶) 드롭다운에서 setupSheets 함수를 한 번 실행해 필요한 탭(월별정산조정/월별실적로그/대시보드)을 생성한다.
 *    ("발전소 사업자 정보" 탭은 이미 수기로 만들어둔 컬럼 구조를 그대로 쓴다 — 아래 마스터 시트 컬럼 참고.)
 * 4. 코드 수정 후에는 배포 > 배포 관리 > 수정(연필 아이콘) > 새 버전으로 다시 배포해야 반영된다.
 *
 * 마스터 시트("발전소 사업자 정보") 컬럼 (이미 존재하는 시트, 헤더 텍스트는 공백/괄호 유무와 무관하게
 * pickField_() 가 유연하게 매칭한다):
 *   발전소명, 사업자명(대표자명), 사업자등록번호, 사업자주소, 계좌번호, 연락처,
 *   계약용량(kW), 발전보장시간(h/일), 계약단가(원/kWh), 계약일자, 계약해지일
 *   + (등록 화면에서 저장할 때 없으면 맨 끝에 자동 추가) MASTER_FIELDS 의 나머지 컬럼
 *     (배전연결 Y/N = 화면의 "발전망" 배전망/송전망, 계약용량 = 설비용량, 계약일자 = 계약시작일, 연락처 = 전화번호)
 *
 * 전기사용자 시트("전기사용자 정보"): CUSTOMER_FIELDS. 탭0 등록 화면이 행 단위로 저장/삭제한다.
 *
 * 권한(appsscript.json oauthScopes, 저장소 gas/appsscript.json 과 같게):
 *   spreadsheets(시트) · script.scriptapp(편집 트리거) · drive(정산서 PDF 드라이브 저장) · script.external_request(카카오톡 인증번호) · script.send_mail(정산서 메일 발송)
 *   권한을 바꾼 뒤에는 편집기에서 setupDrive · setupKakao · setupMail 을 한 번 실행해 승인하고, 웹앱을 새 버전으로 재배포한다.
 */

const SHEET_ID = "10ulJzwqjxS6Gc-I6HsEtrljYn-OgBJ7q7yuhSY8u4Pg";
const SHEET_MASTER = "발전소 사업자 정보";
const SHEET_ADJUSTMENTS = "월별정산조정";
const SHEET_PERFORMANCE = "월별실적로그";
const SHEET_DASHBOARD = "대시보드";
const SHEET_YEARLY_GRID = "실적그리드";
const SHEET_ADMIN = "관리자";
const SHEET_STORE = "앱데이터";
const SHEET_CUSTOMERS = "전기사용자 정보";

const ADJUSTMENTS_HEADERS = ["정산월","발전소명","전월차액","전월미지급액","기타정산","저장일시"];
const PERFORMANCE_HEADERS = ["정산월","발전소명","발전량","공급량","초과발전량","기록일시"];
const STORE_HEADERS = ["키","값","저장일시"];
const ADMIN_HEADERS = ["아이디","비밀번호","이름","권한","실패횟수","잠금","최근로그인","등록일시"];
const DASHBOARD_YEARS = 20;
const DEFAULT_GUARANTEE_HOURS = 3.4; // 발전보장시간이 비어있을 때 기본값

// 한 요청 안에서는 스프레드시트·시트를 한 번만 연다 (openById 는 호출마다 수백 ms)
let _ss = null, _sheetMemo = {};
function ss_() { return _ss || (_ss = SpreadsheetApp.openById(SHEET_ID)); }

/* ============ Setup ============ */
function setupSheets() {
  const ss = ss_();
  ensureSheet_(ss, SHEET_MASTER, MASTER_FIELDS);
  ensureSheet_(ss, SHEET_ADJUSTMENTS, ADJUSTMENTS_HEADERS);
  ensureSheet_(ss, SHEET_PERFORMANCE, PERFORMANCE_HEADERS);
  ensureSheet_(ss, SHEET_DASHBOARD, ["발전소명","계약용량","발전보장시간","구분"]);
  ensureSheet_(ss, SHEET_ADMIN, ADMIN_HEADERS);
  ensureSheet_(ss, SHEET_STORE, STORE_HEADERS);
  ensureSheet_(ss, SHEET_CUSTOMERS, CUSTOMER_FIELDS);
  getYearlyGridSheet_();
  installEditTrigger_(); // 시트 직접 수정 시 대시보드 자동 갱신
  rebuildDashboard_();
}

function ensureSheet_(ss, name, headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function findSheetFuzzy_(ss, name) {
  const exact = ss.getSheetByName(name);
  if (exact) return exact;
  const target = normalizeKey_(name);
  return ss.getSheets().find(s => normalizeKey_(s.getName()) === target) || null;
}

function getSheet_(name) {
  return _sheetMemo[name] || (_sheetMemo[name] = openSheet_(name));
}
function openSheet_(name) {
  const ss = ss_();
  if (name === SHEET_MASTER) {
    const existing = findSheetFuzzy_(ss, name);
    return existing || ensureSheet_(ss, name, MASTER_FIELDS);
  }
  if (name === SHEET_ADJUSTMENTS) return ensureSheet_(ss, name, ADJUSTMENTS_HEADERS);
  if (name === SHEET_PERFORMANCE) return ensureSheet_(ss, name, PERFORMANCE_HEADERS);
  if (name === SHEET_DASHBOARD) return ensureSheet_(ss, name, ["발전소명","계약용량","발전보장시간","구분"]);
  if (name === SHEET_ADMIN) return ensureSheet_(ss, name, ADMIN_HEADERS);
  if (name === SHEET_STORE) return ensureSheet_(ss, name, STORE_HEADERS);
  if (name === SHEET_CUSTOMERS) return ensureSheet_(ss, name, CUSTOMER_FIELDS);
  const sheet = findSheetFuzzy_(ss, name);
  if (!sheet) {
    const actual = ss.getSheets().map(s => s.getName()).join(", ");
    throw new Error(`시트를 찾을 수 없습니다: "${name}" (실제 탭 목록: ${actual})`);
  }
  return sheet;
}

function sheetToObjects_(sheet) {
  return objectsFromValues_(sheet.getDataRange().getValues());
}
function objectsFromValues_(values) {
  if (values.length < 2) return [];
  const headers = values[0];
  const hdr = {}; // 정규화한 헤더 → 실제 헤더 (pickField_ 가 행마다 헤더를 다시 훑지 않게)
  headers.forEach(h => { const n = normalizeKey_(h); if (!(n in hdr)) hdr[n] = h; });
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    if (row.every(v => v === "" || v === null)) continue;
    const obj = {};
    headers.forEach((h, idx) => obj[h] = row[idx]);
    obj._row = i + 1;
    Object.defineProperty(obj, "_hdr", { value: hdr }); // 열거되지 않음 (JSON·Object.keys 에 안 나옴)
    rows.push(obj);
  }
  return rows;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ============ HTTP entry points ============ */
function doGet(e) {
  try {
    const action = e.parameter.action;
    session_(e.parameter.token); // 모든 조회는 로그인 필요
    if (action === "getMaster") return jsonOut_({ ok: true, data: getMaster_() });
    if (action === "getAdjustments") return jsonOut_({ ok: true, data: getAdjustments_(e.parameter.month, e.parameter.plant) });
    if (action === "getPerformanceHistory") return jsonOut_({ ok: true, data: getPerformanceHistory_(e.parameter.plant) });
    if (action === "getStoreAll") return jsonOut_({ ok: true, data: getStoreAll_(e.parameter.since) });
    if (action === "getStoreRange") return jsonOut_({ ok: true, data: getStoreRange_(e.parameter.from, e.parameter.to) });
    if (action === "getCustomers") return jsonOut_({ ok: true, data: getCustomers_() });
    if (action === "getPerformanceAll") return jsonOut_({ ok: true, data: getPerformanceAll_() });
    if (action === "bootstrap") return jsonOut_({ ok: true, data: { master: getMaster_(), customers: getCustomers_(), store: getStoreAll_(e.parameter.since), performance: getPerformanceAll_() } });
    if (action === "getPerformanceMonth") return jsonOut_({ ok: true, data: getPerformanceMonth_(e.parameter.month) });
    if (action === "getYearlyGrid") return jsonOut_({ ok: true, data: getYearlyGrid_(e.parameter.plant) });
    return jsonOut_({ ok: false, error: "unknown action: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    const action = body.action;
    if (action === "login") return jsonOut_({ ok: true, data: login_(body) });
    if (action === "logout") return jsonOut_({ ok: true, data: logout_(body.token) });
    if (action === "verifyOtp") return jsonOut_({ ok: true, data: verifyOtp_(body) });
    if (action === "resendOtp") return jsonOut_({ ok: true, data: resendOtp_(body) });
    if (action === "kakaoLink") return jsonOut_({ ok: true, data: kakaoLink_(body) });
    const s = session_(body.token);
    if (action === "me") return jsonOut_({ ok: true, data: { id: s.id, role: s.role || "조회", perms: s.perms } });
    if (s.role === "테스터") throw new Error("테스터 계정은 저장할 수 없습니다. (결과 확인 전용)");
    if (action === "listUsers") { need_(s, "admin"); return jsonOut_({ ok: true, data: listUsers_() }); }
    if (action === "saveUser") { need_(s, "admin"); return jsonOut_({ ok: true, data: saveUser_(body, s) }); }
    if (action === "unlockUser") { need_(s, "admin"); return jsonOut_({ ok: true, data: unlockUser_(body) }); }
    if (action === "deleteUser") { need_(s, "admin"); return jsonOut_({ ok: true, data: deleteUser_(body, s) }); }
    if (action === "driveUsage") { need_(s, "admin"); return jsonOut_({ ok: true, data: driveUsage_(false) }); }
    if (action === "kakaoUnlink") { need_(s, "admin"); return jsonOut_({ ok: true, data: kakaoUnlink_(body) }); }
    if (["saveAdjustments", "logPerformance", "savePdfs", "sendMail"].indexOf(action) >= 0) need_(s, "settle");
    if (["savePlant", "deletePlant", "saveCustomer", "deleteCustomer"].indexOf(action) >= 0) need_(s, "contract");
    if (action === "saveStore") storeNeed_(s, body.key);
    if (action === "saveStoreMany") { (body.items || []).forEach(it => storeNeed_(s, it && it.key)); return jsonOut_({ ok: true, data: saveStoreMany_(body.items) }); }
    if (action === "saveAdjustments") return jsonOut_({ ok: true, data: saveAdjustments_(body) });
    if (action === "logPerformance") return jsonOut_({ ok: true, data: logPerformance_(body) });
    if (action === "saveStore") return jsonOut_({ ok: true, data: saveStore_(body) });
    if (action === "savePdfs") return jsonOut_({ ok: true, data: savePdfs_(body) });
    if (action === "sendMail") return jsonOut_({ ok: true, data: sendMail_(body, s) });
    if (action === "savePlant") return jsonOut_({ ok: true, data: upsertRegistryRow_(getSheet_(SHEET_MASTER), MASTER_FIELDS, "발전소명", body.record, body.originalKey, null, body.originalRow) });
    if (action === "deletePlant") return jsonOut_({ ok: true, data: deleteRegistryRow_(getSheet_(SHEET_MASTER), "발전소명", body.key, null, body.row) });
    if (action === "saveCustomer") return jsonOut_({ ok: true, data: upsertRegistryRow_(getSheet_(SHEET_CUSTOMERS), CUSTOMER_FIELDS, "계약ID", body.record, body.originalKey, "KPX신청번호") });
    if (action === "deleteCustomer") return jsonOut_({ ok: true, data: deleteRegistryRow_(getSheet_(SHEET_CUSTOMERS), "계약ID", body.key, "KPX신청번호") });
    return jsonOut_({ ok: false, error: "unknown action: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

/* ============ Master (헤더 공백/괄호 유무에 관계없이 유연하게 매칭) ============ */
function normalizeKey_(s) {
  return String(s).replace(/[\s()（）]/g, "");
}

const _normMemo = {};
function pickField_(row, canonical) {
  if (row[canonical] !== undefined) return row[canonical];
  const target = _normMemo[canonical] || (_normMemo[canonical] = normalizeKey_(canonical));
  if (row._hdr) { const k = row._hdr[target]; return k !== undefined ? row[k] : undefined; }
  const key = Object.keys(row).find(k => normalizeKey_(k) === target);
  return key !== undefined ? row[key] : undefined;
}

const MASTER_FIELDS = ["발전소명","사업자명(대표자명)","사업자등록번호","사업자주소","계좌번호","연락처","계약용량","발전보장시간","계약단가","계약일자","계약해지일",
  "담당자","수수료율","지역(요금구분)","배전연결","KPX신청번호",
  "사업자명","대표자명","이메일","발전기ID","접속점","한전고객번호",
  "정산방식","계약기간","연장가능여부","연장통보기한","연장통보마감일","비고",
  "연간보장공급량","연간효율감소","이행기준","위약금유형","위약금단가","위약금처리방식","해지위약금","계약ID","계약상태","REC가중치","발전소우편번호","발전소소재지","발전소주소"];
const CUSTOMER_FIELDS = ["계약ID","수요기업명","대표자명","사업자등록번호","전기사용장소","담당자","연락처","이메일","수요지지역","계약단가","KPX신청번호","소비계약신청번호","계약일자","계약해지일",
  "정산방식","계약기간","연장가능여부","연장통보기한","연장통보마감일","비고",
  "사용장소명","수요망","한전계약전력","한전고객번호","계약용량","연간보장시간","연간보장공급량","연간효율감소","이행기준","위약금유형","위약금단가","위약금처리방식","해지위약금","계약상태","접속점","입금계좌","청구서번호","청구서송부기한","납부일","오차확인기한","사업자주소"];
// 앞자리 0·하이픈이 숫자/날짜로 바뀌지 않도록 텍스트 서식으로 저장할 컬럼
const TEXT_FIELDS = ["청구서번호","입금계좌","계약ID","사업자등록번호","계좌번호","연락처","담당자","KPX신청번호","소비계약신청번호","발전기ID","한전고객번호"];

// Date 셀은 JSON.stringify가 UTC로 변환하면서 자정 근처 날짜가 하루 밀릴 수 있어
// 스프레드시트 타임존 기준 "yyyy-MM-dd" 문자열로 먼저 고정한다.
function formatDateField_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), "yyyy-MM-dd");
  return v;
}

let _masterMemo = null, _actMemo = null;
function clearMemo_() { _masterMemo = null; _actMemo = null; }
function getMaster_() {
  if (_masterMemo) return _masterMemo;
  return (_masterMemo = readMaster_());
}
function readMaster_() {
  const rows = sheetToObjects_(getSheet_(SHEET_MASTER));
  const byPlant = {}, count = {}, seen = {};
  rows.forEach(r => { const k = String(pickField_(r, "발전소명") || "").trim(); if (k) count[k] = (count[k] || 0) + 1; });
  rows.forEach(r => {
    const out = {};
    MASTER_FIELDS.forEach(f => out[f] = formatDateField_(pickField_(r, f)));
    let key = out["발전소명"] ? String(out["발전소명"]).trim() : "";
    if (!key) return;
    out._row = r._row;
    // 같은 발전소명이 여러 행(용량·전기사용자가 다른 별개 발전소)이면 두 번째부터 "이름 (신청번호)" 로 구분해 각 행 정보를 그대로 쓴다
    if (count[key] > 1 && seen[key]) {
      const tag = String(out["KPX신청번호"] || out["계약ID"] || "").trim();
      key = tag && !byPlant[key + " (" + tag + ")"] ? key + " (" + tag + ")" : key + " (행 " + r._row + ")";
    }
    seen[out["발전소명"]] = true;
    byPlant[key] = out;
  });
  return byPlant;
}
const stripDupKey_ = k => String(k || "").trim().replace(/ \(행 \d+\)$/, "");

/* ============ 등록 정보 (탭0: 발전소 / 전기사용자) ============ */
function getCustomers_() {
  return sheetToObjects_(getSheet_(SHEET_CUSTOMERS)).map(r => {
    const out = {};
    CUSTOMER_FIELDS.forEach(f => out[f] = formatDateField_(pickField_(r, f)));
    return out;
  }).filter(c => String(c["계약ID"] || "").trim() || String(c["소비계약신청번호"] || "").trim() || String(c["KPX신청번호"] || "").trim() || String(c["수요기업명"] || "").trim());
}

// 한 행 저장(upsert). 헤더는 공백/괄호를 무시하고 매칭하고, 없는 컬럼은 맨 끝에 추가한다.
// 시트에 수기로 만든 다른 컬럼 값은 건드리지 않는다. originalKey 가 있으면 그 행을 수정(키 변경 포함), 없으면 새로 추가.
// legacyKeyField: 키 칸이 비어 있는 예전 행은 이 칸 값으로 찾는다 (전기사용자: 계약ID 도입 전 KPX신청번호로 저장된 행)
function upsertRegistryRow_(sheet, fields, keyField, record, originalKey, legacyKeyField, originalRow) {
  clearMemo_();
  const lock = scriptLock_(10000);
  try {
    record = record || {};
    let header = sheet.getLastColumn() ? sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String) : [];
    const colOf = f => header.findIndex(h => normalizeKey_(h) === normalizeKey_(f));
    const missing = fields.filter(f => colOf(f) < 0);
    if (missing.length) {
      const room = sheet.getMaxColumns() - header.length; // 시트 열이 꽉 차 있으면 먼저 늘린다 (범위가 시트 밖이면 저장 오류)
      if (room < missing.length) sheet.insertColumnsAfter(sheet.getMaxColumns(), missing.length - room);
      sheet.getRange(1, header.length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
      header = header.concat(missing);
    }
    const key = String(record[keyField] == null ? "" : record[keyField]).trim();
    if (!key) throw new Error(keyField + "을(를) 입력하세요.");
    record[keyField] = key;
    const keyCol = colOf(keyField) + 1, lastRow = sheet.getLastRow();
    const keys = lastRow > 1 ? sheet.getRange(2, keyCol, lastRow - 1, 1).getValues().map(r => String(r[0]).trim()) : [];
    const rowOf = k => { const i = keys.indexOf(k); return i < 0 ? -1 : i + 2; };
    const origRaw = String(originalKey || "").trim(), oRow = Number(originalRow) || 0;
    // 같은 이름이 여러 행이면 행 번호로 정확히 (목록 키는 "이름 (신청번호)" 일 수 있음)
    let row = oRow >= 2 && oRow <= lastRow && (keys[oRow - 2] === origRaw || origRaw.indexOf(keys[oRow - 2] + " (") === 0) ? oRow : (origRaw ? rowOf(stripDupKey_(origRaw)) : -1);
    const orig = row > 0 ? keys[row - 2] : stripDupKey_(origRaw);
    // 같은 이름은 허용하되(별개 발전소), 같은 신청번호·계약ID까지 같으면 중복
    const groupCols = ["KPX신청번호", "계약ID"].map(f => colOf(f)).filter(c => c >= 0);
    const tagOf = vals => groupCols.map(c => String(vals[c] == null ? "" : vals[c]).trim()).join("|");
    const newTag = groupCols.map(c => { const f = header[c]; const v = record[fields.find(x => normalizeKey_(x) === normalizeKey_(f))]; return String(v == null ? "" : v).trim(); });
    if (key !== orig) {
      const all = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, header.length).getValues() : [];
      const clash = all.findIndex((vals, i) => String(vals[keyCol - 1]).trim() === key && i + 2 !== row && (keyField !== "발전소명" || tagOf(vals) === newTag.join("|")));
      if (clash >= 0) throw new Error("이미 등록된 " + keyField + "입니다: " + key + " (행 " + (clash + 2) + ")" + (keyField === "발전소명" ? ". 같은 이름이면 계약(신청번호)을 다르게 연결하세요." : ""));
    }
    if (row < 0 && orig && legacyKeyField && colOf(legacyKeyField) >= 0 && lastRow > 1) {
      const legacy = sheet.getRange(2, colOf(legacyKeyField) + 1, lastRow - 1, 1).getValues().map(r => String(r[0]).trim());
      const i = legacy.findIndex((v, j) => v === orig && !keys[j]);
      if (i >= 0) row = i + 2;
    }
    if (row < 0) row = lastRow + 1;
    const values = row <= lastRow ? sheet.getRange(row, 1, 1, header.length).getValues()[0] : new Array(header.length).fill("");
    fields.forEach(f => { if (record[f] !== undefined) values[colOf(f)] = record[f]; });
    const textCells = TEXT_FIELDS.filter(f => fields.indexOf(f) >= 0 && colOf(f) >= 0).map(f => colLetter_(colOf(f) + 1) + row);
    if (textCells.length) sheet.getRangeList(textCells).setNumberFormat("@"); // 칸마다 호출하지 않고 한 번에
    sheet.getRange(row, 1, 1, header.length).setValues([values]);
    return { saved: true, key: key };
  } finally {
    lock.releaseLock();
  }
}

function deleteRegistryRow_(sheet, keyField, key, legacyKeyField, rowNo) {
  clearMemo_();
  const lock = scriptLock_(10000);
  try {
    const k0 = String(key || "").trim(), rows = sheetToObjects_(sheet), n = Number(rowNo) || 0;
    const nameOf = r => String(pickField_(r, keyField) || "").trim(), k = stripDupKey_(k0);
    const found = (n ? rows.find(r => r._row === n && (nameOf(r) === k0 || k0.indexOf(nameOf(r) + " (") === 0)) : null)
      || rows.find(r => String(pickField_(r, keyField) || "").trim() === k)
      || (legacyKeyField ? rows.find(r => !String(pickField_(r, keyField) || "").trim() && String(pickField_(r, legacyKeyField) || "").trim() === k) : null);
    if (!found) throw new Error("삭제할 항목을 찾지 못했습니다: " + key);
    sheet.deleteRow(found._row);
    return { deleted: true };
  } finally {
    lock.releaseLock();
  }
}

// 정산월의 발전소별 실적 (탭0 그룹 월별 집계). 초과발전량은 발전량 − 공급량으로 계산한다.
function getPerformanceMonth_(month) {
  const out = {};
  sheetToObjects_(getSheet_(SHEET_PERFORMANCE)).filter(r => String(r["정산월"]) === String(month)).forEach(r => {
    const gen = Number(r["발전량"]) || 0, supply = Number(r["공급량"]) || 0;
    out[String(r["발전소명"]).trim()] = { generation: gen, supply: supply, excess: gen - supply, loggedAt: r["기록일시"] };
  });
  return out;
}

/* ============ 실적 (월별실적로그 + 실적그리드) ============
 * 실적 = 발전량 = 공급량(재생E공급량) + 초과발전량. 실적그리드(시트에서 고친 값 우선)와 월별실적로그를 합쳐 쓴다 — monthlyActuals_ 는 실적그리드 부분에 있다.
 */
// 웹 화면용: 월별 실적 (generation = 실적 합계, supply = 실발전량)
function getPerformanceAll_() {
  const act = monthlyActuals_(), rows = [];
  Object.keys(act).forEach(plant => Object.keys(act[plant]).forEach(ym => {
    rows.push({ month: ym, plant: plant, supply: act[plant][ym].supply, generation: act[plant][ym].total });
  }));
  return rows;
}

/* ============ Performance history (per plant, for 연간보장공급량 회차 계산) ============ */
function getPerformanceHistory_(plant) {
  const rows = sheetToObjects_(getSheet_(SHEET_PERFORMANCE));
  return rows
    .filter(r => r["발전소명"] === plant)
    .map(r => ({ month: String(r["정산월"]), supply: Number(r["공급량"]) || 0 }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

/* ============ Adjustments (upsert by 정산월+발전소명) ============ */
function getAdjustments_(month, plant) {
  const rows = sheetToObjects_(getSheet_(SHEET_ADJUSTMENTS));
  const found = rows.find(r => String(r["정산월"]) === String(month) && r["발전소명"] === plant);
  if (!found) return { 전월차액: 0, 전월미지급액: 0, 기타정산: 0 };
  return { 전월차액: found["전월차액"] || 0, 전월미지급액: found["전월미지급액"] || 0, 기타정산: found["기타정산"] || 0 };
}

function saveAdjustments_(body) {
  const sheet = getSheet_(SHEET_ADJUSTMENTS);
  const rows = sheetToObjects_(sheet);
  const found = rows.find(r => String(r["정산월"]) === String(body.month) && r["발전소명"] === body.plant);
  const now = new Date();
  const values = [body.month, body.plant, Number(body.prevDiff) || 0, Number(body.prevUnpaid) || 0, Number(body.otherSettle) || 0, now];
  if (found) {
    sheet.getRange(found._row, 1, 1, values.length).setValues([values]);
  } else {
    sheet.appendRow(values);
  }
  return { saved: true };
}

/* ============ Performance log (upsert by 정산월+발전소명) + dashboard refresh ============ */
function logPerformance_(body) {
  // 발전소가 수천 개여도 읽기 1번 · 쓰기 1~2번 (행마다 appendRow 하지 않음)
  const act = monthlyActuals_(); // 쓰기 전에 읽어 두고 아래에서 이 달 값만 바꾼다
  const sheet = getSheet_(SHEET_PERFORMANCE), last = sheet.getLastRow();
  const all = last > 1 ? sheet.getRange(2, 1, last - 1, 6).getValues() : [];
  const idx = {}; all.forEach((r, i) => { idx[String(r[0]) + "|" + trimName_(r[1])] = i; });
  const now = new Date(), month = String(body.month), updates = {}, appended = [];
  let firstChanged = all.length;
  (body.rows || []).forEach(r => {
    const plant = trimName_(r.plant); if (!plant) return;
    const gen = Number(r.generation) || 0, supply = Number(r.supply) || 0;
    const excess = r.excess != null ? Number(r.excess) || 0 : gen - supply;
    const values = [month, plant, gen, supply, excess, now], key = month + "|" + plant;
    if (key in idx && idx[key] < all.length) { all[idx[key]] = values; firstChanged = Math.min(firstChanged, idx[key]); }
    else if (key in idx) appended[idx[key] - all.length] = values;
    else { idx[key] = all.length + appended.length; appended.push(values); }
    updates[plant] = { gen: Math.max(gen, supply), supply: supply };
  });
  if (firstChanged < all.length) sheet.getRange(2 + firstChanged, 1, all.length - firstChanged, 6).setValues(all.slice(firstChanged));
  if (appended.length) sheet.getRange(2 + all.length, 1, appended.length, 6).setValues(appended);
  refreshGrid_(month, updates); // 실적그리드: 이 달만 새 값, 시트에서 고친 다른 달은 유지
  if (/^\d{6}$/.test(month)) { // readActuals_ 와 같은 계산 (그리드에 방금 쓴 값)
    Object.keys(updates).forEach(p => { const u = updates[p], total = Math.max(u.gen || 0, u.supply || 0); (act[p] || (act[p] = {}))[month] = { supply: Math.min(u.supply || 0, total), total }; });
    _actMemo = act;
  } else _actMemo = null;
  const cumulative = rebuildDashboard_();
  return { logged: Object.keys(updates).length, cumulative: cumulative, performance: getPerformanceAll_() };
}

/* ============ 정산서 PDF → 구글 드라이브 ============
 * 폴더: [TWh] 정산서 / <연도> / 01. 전기사용자 | 02. 발전사업자 / 001. <사업자명> (연도마다 처음 저장한 순서로 번호) / 파일
 * 올해 이전 연도 폴더는 "[TWh] 정산서 / 백업" 아래로 옮겨 둔다 (지난 연도 문서를 늦게 저장해도 백업/<연도> 로 바로 들어감).
 * 예전 이름(TWh 정산서, 전기사용자, 번호 없는 사업자 폴더)이 있으면 새 이름으로 바꿔 그대로 쓴다.
 * 같은 이름의 파일이 있으면 휴지통으로 보내고 새로 만든다 (다시 발행·수정). 최초 1회 편집기에서 setupDrive 실행 → 권한 승인.
 */
const DRIVE_ROOT_NAME = "[TWh] 정산서", DRIVE_BACKUP_NAME = "백업";
const DRIVE_KIND = { cust: ["01. 전기사용자", "전기사용자"], gen: ["02. 발전사업자", "발전사업자"] }; // [새 이름, 예전 이름]
function childFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function driveRoot_() {
  const props = PropertiesService.getScriptProperties(), id = props.getProperty("DRIVE_ROOT_ID");
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) { if (f.getName() !== DRIVE_ROOT_NAME) f.setName(DRIVE_ROOT_NAME); return f; } } catch (e) { /* 지워졌으면 새로 */ } }
  const f = childFolder_(DriveApp.getRootFolder(), DRIVE_ROOT_NAME);
  props.setProperty("DRIVE_ROOT_ID", f.getId());
  return f;
}
// 올해보다 이전 연도 폴더를 백업 폴더로 옮긴다 (하루 한 번만 확인)
function rollDriveYears_(root) {
  const props = PropertiesService.getScriptProperties(), today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  if (props.getProperty("DRIVE_ROLLED") === today) return;
  const cur = Number(today.slice(0, 4)), backup = childFolder_(root, DRIVE_BACKUP_NAME), it = root.getFolders();
  while (it.hasNext()) { const f = it.next(), y = Number(f.getName()); if (/^\d{4}$/.test(f.getName()) && y < cur) f.moveTo(backup); }
  props.setProperty("DRIVE_ROLLED", today);
}
function yearFolder_(root, year) {
  const cur = Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy"));
  return childFolder_(Number(year) < cur ? childFolder_(root, DRIVE_BACKUP_NAME) : root, String(year));
}
function kindFolder_(year, kind) {
  const [name, old] = DRIVE_KIND[kind === "gen" ? "gen" : "cust"];
  const it = year.getFoldersByName(name); if (it.hasNext()) return it.next();
  const o = year.getFoldersByName(old); if (o.hasNext()) { const f = o.next(); f.setName(name); return f; }
  return year.createFolder(name);
}
// "001. 사업자명" — 같은 이름이 있으면 그 폴더, 없으면 다음 번호로 새로 (번호 없는 예전 폴더는 번호를 붙여 사용)
function ownerFolder_(parent, owner) {
  let max = 0, found = null, plain = null;
  const it = parent.getFolders();
  while (it.hasNext()) {
    const f = it.next(), m = /^(\d{3})\. (.*)$/.exec(f.getName());
    if (m) { max = Math.max(max, Number(m[1])); if (m[2] === owner) found = f; }
    else if (f.getName() === owner) plain = f;
  }
  if (found) return found;
  const name = String(max + 1).padStart(3, "0") + ". " + owner;
  if (plain) { plain.setName(name); return plain; }
  return parent.createFolder(name);
}
const driveName_ = s => String(s == null ? "" : s).replace(/[\/:*?"<>|]/g, "_").trim() || "미지정";
// files: [{ year, kind: "cust"|"gen", owner, name, base64 }]
// 브라우저가 이미 한 번에 하나씩 올리므로 전체 잠금(로그인·저장과 공유) 대신 따로 잠근다
function pdfLock_() {
  let lock = null;
  try { lock = LockService.getDocumentLock(); } catch (e) { /* 시트에 붙은 스크립트가 아님 */ }
  if (!lock) try { lock = LockService.getUserLock(); } catch (e) { /* 무시 */ }
  if (!lock) return scriptLock_(20000);
  if (!lock.tryLock(20000)) throw new Error("다른 정산서 PDF를 저장 중입니다. 잠시 후 다시 시도하세요.");
  return lock;
}
function savePdfs_(body) {
  const lock = pdfLock_();
  try {
    const root = driveRoot_(); rollDriveYears_(root);
    const saved = (body.files || []).map(f => {
      const folder = ownerFolder_(kindFolder_(yearFolder_(root, f.year), f.kind), driveName_(f.owner));
      const name = driveName_(f.name).replace(/(\.pdf)?$/i, ".pdf");
      const old = folder.getFilesByName(name); while (old.hasNext()) old.next().setTrashed(true);
      const file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(f.base64), "application/pdf", name));
      return { name, url: file.getUrl() };
    });
    try { driveUsage_(true); } catch (e) { /* 용량 갱신 실패는 저장에 영향 없음 */ }
    return saved;
  } finally { lock.releaseLock(); }
}
/* ============ 발전사업자 정산서 메일 발송 (정산 > 발전사업자 > 일괄발송) ============
 * body: { month, to, subject, text, plants: [발전소명…], files: [{ name, mime, base64 }] }
 * 보내는 사람 = 이 웹앱을 배포한 구글 계정. 발송 내역은 "메일발송로그" 탭에 남긴다. */
const SHEET_MAIL_LOG = "메일발송로그";
const MAIL_LOG_HEADERS = ["발송일시","정산월","발전소명","받는사람","제목","첨부","발송자"];
function sendMail_(body, s) {
  const to = String(body.to || "").split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
  if (!to.length || to.some(x => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) throw new Error("이메일 주소가 올바르지 않습니다: " + body.to);
  if (MailApp.getRemainingDailyQuota() < to.length) throw new Error("오늘 메일 발송 한도를 다 썼습니다. 내일 다시 시도하세요.");
  const attachments = (body.files || []).map(f => Utilities.newBlob(Utilities.base64Decode(f.base64), f.mime || "application/octet-stream", driveName_(f.name)));
  const text = String(body.text || ""), html = '<div style="font-size:14px;line-height:1.7">' + text.split("\n").map(l => l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;") || "&nbsp;").join("<br>") + "</div>"; // 줄바꿈 그대로 (메일 앱이 임의로 줄을 접지 않게)
  MailApp.sendEmail({ to: to.join(","), subject: String(body.subject || ""), body: text, htmlBody: html, attachments });
  const now = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm:ss");
  try {
    const sh = ensureSheet_(ss_(), SHEET_MAIL_LOG, MAIL_LOG_HEADERS);
    sh.appendRow([now, String(body.month || ""), (body.plants || []).join(", "), to.join(", "), String(body.subject || ""), attachments.map(b => b.getName()).join(", "), s.id]);
  } catch (e) { /* 기록 실패는 발송에 영향 없음 */ }
  return { at: now, remaining: MailApp.getRemainingDailyQuota() };
}
// 편집기에서 최초 1회 실행: 메일 발송 권한 승인
function setupMail() {
  const n = MailApp.getRemainingDailyQuota();
  console.log("오늘 남은 메일 발송 수: " + n);
  return n;
}

// 구글 드라이브 용량 (바이트). 정산서 PDF를 저장할 때마다 갱신해 두고, 권한관리 화면은 저장된 값을 읽는다 (없으면 그때 계산)
function driveUsage_(refresh) {
  const props = PropertiesService.getScriptProperties(), cached = props.getProperty("DRIVE_USAGE");
  if (cached && !refresh) return JSON.parse(cached);
  const u = { used: DriveApp.getStorageUsed(), limit: DriveApp.getStorageLimit(), at: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm") };
  props.setProperty("DRIVE_USAGE", JSON.stringify(u));
  return u;
}
// 편집기에서 최초 1회 실행: 드라이브 권한 승인 + 폴더 만들기
function setupDrive() {
  const root = driveRoot_(); rollDriveYears_(root);
  console.log("드라이브 폴더: " + root.getUrl());
  return root.getUrl();
}

/* ============ 앱데이터 (수요기업 청구 모듈: 월별 요율/발전소/계약/이월값을 JSON 으로 저장) ============
 * 키 예: "rates:202609", "plants", "customers", "carry:202609:<신청번호>". 값은 JSON 문자열.
 * 시트 셀 한 칸은 5만자 제한이므로 값이 커지면 키를 나눠서 저장한다. */
const SHEET_STORE_ARCHIVE = "앱데이터_보관";
// 키의 기준 월 (YYYYMM): 정산 데이터만 해당, 요율·설정 같은 키는 null (항상 불러옴)
function storeYm_(key) {
  key = String(key || "");
  let m = /^(?:bill|carry|recx):(\d{6})/.exec(key) || /^(?:genpay|smp):(\d{6})/.exec(key);
  if (m) return m[1];
  m = /^recset:.*:\d{6}-(\d{6})$/.exec(key);
  return m ? m[1] : null;
}
function storeArchiveSheet_(create) {
  const ss = ss_();
  let sh = ss.getSheetByName(SHEET_STORE_ARCHIVE);
  if (!sh && create) sh = ensureSheet_(ss, SHEET_STORE_ARCHIVE, STORE_HEADERS);
  return sh;
}
function storeValues_(sheet) { const last = sheet ? sheet.getLastRow() : 0; return last > 1 ? sheet.getRange(2, 1, last - 1, 2).getValues() : []; }
// since(YYYYMM) 를 주면 그 달 이후 정산 데이터 + 설정 키만 (로그인 때 전체를 받지 않도록)
function getStoreAll_(since) {
  const out = {};
  storeValues_(getSheet_(SHEET_STORE)).forEach(r => { const k = String(r[0]); if (!k) return; const ym = storeYm_(k); if (!since || ym == null || ym >= since) out[k] = String(r[1]); });
  return out;
}
// 지난 기간 데이터 (보관 시트 포함): from ~ to (YYYYMM)
function getStoreRange_(from, to) {
  const out = {};
  [storeArchiveSheet_(false), getSheet_(SHEET_STORE)].forEach(sh => storeValues_(sh).forEach(r => {
    const k = String(r[0]), ym = storeYm_(k); if (k && ym != null && ym >= from && ym <= to) out[k] = String(r[1]);
  }));
  return out;
}
function saveStore_(body) {
  saveStoreMany_([{ key: body.key, value: body.value }]);
  return { saved: true };
}
// 여러 키를 요청 한 번에: 키 열은 시트마다 한 번만 읽는다 (같은 키가 여러 번이면 마지막 값)
function saveStoreMany_(items) {
  const byKey = {};
  (items || []).forEach(it => {
    const key = String((it && it.key) || "");
    if (!key) throw new Error("key 가 필요합니다.");
    const value = typeof it.value === "string" ? it.value : JSON.stringify(it.value);
    if (value.length > 49000) throw new Error("값이 너무 큽니다(5만자 제한): " + key);
    byKey[key] = [key, value, new Date()];
  });
  const keys = Object.keys(byKey);
  if (!keys.length) return { saved: true, count: 0 };
  const keysOf = sh => { const last = sh ? sh.getLastRow() : 0; return last < 2 ? [] : sh.getRange(2, 1, last - 1, 1).getValues().map(r => String(r[0])); };
  const main = getSheet_(SHEET_STORE), mainKeys = keysOf(main);
  let arch, archKeys = null;
  const added = [];
  keys.forEach(key => {
    const v = byKey[key];
    let i = mainKeys.indexOf(key);
    if (i >= 0) { main.getRange(i + 2, 1, 1, 3).setValues([v]); return; }
    if (!archKeys) { arch = storeArchiveSheet_(false); archKeys = keysOf(arch); }
    i = archKeys.indexOf(key);
    if (i >= 0) { arch.getRange(i + 2, 1, 1, 3).setValues([v]); return; }
    added.push(v);
  });
  if (added.length === 1) main.appendRow(added[0]); // 동시에 저장해도 행이 겹치지 않게 appendRow
  else if (added.length) { // 여러 행(발전소별 칸 등)은 잠그고 한 번에
    const lock = scriptLock_(20000);
    try { main.getRange(main.getLastRow() + 1, 1, added.length, 3).setValues(added); } finally { lock.releaseLock(); }
  }
  return { saved: true, count: keys.length };
}
// 편집기에서 수동 실행(1년에 한 번 정도): 작년 1월보다 오래된 정산 데이터를 "앱데이터_보관" 시트로 옮긴다
function archiveOldData() {
  const now = new Date(), cutoff = String(now.getFullYear() - 1) + "01";
  const main = getSheet_(SHEET_STORE), last = main.getLastRow(); if (last < 2) return 0;
  const rows = main.getRange(2, 1, last - 1, 3).getValues();
  const keep = [], move = [];
  rows.forEach(r => { const ym = storeYm_(r[0]); (ym != null && ym < cutoff ? move : keep).push(r); });
  if (!move.length) return 0;
  const arch = storeArchiveSheet_(true);
  arch.getRange(arch.getLastRow() + 1, 1, move.length, 3).setValues(move);
  main.getRange(2, 1, last - 1, 3).clearContent();
  if (keep.length) main.getRange(2, 1, keep.length, 3).setValues(keep);
  return move.length;
}

/* ============ Date helpers ============ */
function parseYearMonth_(s) {
  if (s instanceof Date) return { y: s.getFullYear(), m: s.getMonth() + 1 };
  const digits = String(s || "").replace(/[^0-9]/g, "");
  if (digits.length < 6) return null;
  return { y: Number(digits.slice(0, 4)), m: Number(digits.slice(4, 6)) };
}
function addMonths_(ym, n) {
  const total = ym.y * 12 + (ym.m - 1) + n;
  return { y: Math.floor(total / 12), m: (total % 12) + 1 };
}
function ymKey_(ym) { return String(ym.y) + String(ym.m).padStart(2, "0"); }

/**
 * 대시보드: 발전소별로 [연간보장공급량 / 실제공급량 / 차이] 3행 블록을 1차년도~20차년도 컬럼으로 구성.
 * 연간보장공급량 = 계약용량 × 발전보장시간 × 365, 이후 매 연차 0.5%씩 감소(원본 엑셀 공식과 동일 가정).
 * 계약해지일이 있으면 그 이후 연차는 비워둔다.
 */
// 대시보드: 발전소별 연차 표 — 연간보장공급량 / 실발전량(재생E공급량) / 초과발전량 / 합계 / 비교(합계−보장) / 이행여부
// 연간보장공급량 = 등록값(없으면 용량 × 보장시간(h/일) × 365), n년차 = 1년차 × (1 − 연간효율감소 × (n−1))  (선형, 정산 엑셀과 동일)
function rebuildDashboard_() {
  const master = getMaster_();
  const act = monthlyActuals_();
  const dashSheet = getSheet_(SHEET_DASHBOARD);
  const now = new Date(), curYm = ymKey_({ y: now.getFullYear(), m: now.getMonth() + 1 });
  const header = ["발전소명", "계약용량", "발전보장시간", "구분"].concat(Array.from({ length: DASHBOARD_YEARS }, (_, i) => (i + 1) + "차년도"));
  const LABELS = ["연간보장공급량", "실발전량(재생E공급량)", "초과발전량", "합계", "비교(합계−보장)", "이행여부"];
  const out = [header], bgs = [header.map(() => "#D9D9D9")], cumulativeByPlant = {};
  Object.keys(master).forEach(plant => {
    const m = master[plant];
    const capacity = Number(m["계약용량"]) || 0;
    const hours = Number(m["발전보장시간"]) || DEFAULT_GUARANTEE_HOURS;
    const decline = (m["연간효율감소"] === "" || m["연간효율감소"] == null) ? 0.5 : Number(m["연간효율감소"]) || 0;
    const mv = m["이행기준"], mn = Number(mv), meet = mv === "" || mv == null || !isFinite(mn) || mn < 0 ? 1 : mn / 100; // 이행기준(보장량 대비 %, 빈칸 = 100%, 0 = 이행 의무 없음)
    const startYm = parseYearMonth_(m["계약일자"]);
    let years = Math.round(Number(m["계약기간"]) || 0);
    const endYm = parseYearMonth_(m["계약해지일"]);
    if (!years && startYm && endYm) years = Math.max(1, Math.round(((endYm.y - startYm.y) * 12 + (endYm.m - startYm.m) + 1) / 12));
    if (!years) years = DASHBOARD_YEARS;
    const g1 = Number(m["연간보장공급량"]) > 0 ? Number(m["연간보장공급량"]) : capacity * hours * 365;
    const monthly = act[plant] || {};
    cumulativeByPlant[plant] = Object.keys(monthly).reduce((t, ym) => t + monthly[ym].total, 0);
    const rowsOut = LABELS.map(() => []);
    for (let y = 1; y <= DASHBOARD_YEARS; y++) {
      if (!startYm || !g1 || y > years) { rowsOut.forEach(r => r.push("")); continue; }
      const guar = g1 * Math.max(0, 1 - decline / 100 * (y - 1));
      const ws = ymKey_(addMonths_(startYm, (y - 1) * 12)), we = ymKey_(addMonths_(startYm, y * 12 - 1));
      let supply = 0, total = 0, has = false;
      Object.keys(monthly).forEach(ym => { if (ym >= ws && ym <= we) { supply += monthly[ym].supply; total += monthly[ym].total; has = true; } });
      const state = we < curYm ? "ended" : (ws > curYm ? "future" : "current");
      let status = "예정";
      if (state === "ended") status = total >= guar * meet ? "달성" : "미달";
      else if (state === "current") status = total >= guar * meet ? "달성" : "진행중";
      rowsOut[0].push(Math.round(guar));
      rowsOut[1].push(has ? Math.round(supply) : "");
      rowsOut[2].push(has ? Math.round(total - supply) : "");
      rowsOut[3].push(has ? Math.round(total) : "");
      rowsOut[4].push(has ? Math.round(total - guar) : "");
      rowsOut[5].push(status);
    }
    LABELS.forEach((l, i) => {
      out.push((i === 0 ? [plant, capacity, hours, l] : [plant, "", "", l]).concat(rowsOut[i]));
      bgs.push(header.map((h, c) => i === 5 && c >= 4 ? (rowsOut[5][c - 4] === "달성" ? "#E3F3EA" : rowsOut[5][c - 4] === "미달" ? "#FBE3E1" : null) : (i === 5 ? "#F7F7F7" : null)));
    });
  });
  dashSheet.getCharts().forEach(c => dashSheet.removeChart(c)); // 예전 버전의 발전소별 차트 정리
  dashSheet.clear();
  const rng = dashSheet.getRange(1, 1, out.length, header.length);
  rng.setValues(out); rng.setBackgrounds(bgs);
  dashSheet.getRange(1, 1, 1, header.length).setFontWeight("bold");
  dashSheet.setFrozenRows(1); dashSheet.setFrozenColumns(4);
  return cumulativeByPlant;
}

// 시트를 직접 고치면 대시보드를 다시 만든다 (setupSheets 실행 시 설치되는 편집 트리거)
// 칸마다 다시 그리면 그동안 전체 잠금이 잡혀 웹이 멈추므로, 마지막 수정 1분 뒤 한 번만 그린다
const DASH_DELAY_MS = 60 * 1000;
function onSheetEdit(e) {
  const name = e && e.range ? e.range.getSheet().getName() : "";
  if ([SHEET_YEARLY_GRID, SHEET_PERFORMANCE, SHEET_MASTER].indexOf(name) < 0) return;
  PropertiesService.getScriptProperties().setProperty("DASH_DIRTY", String(Date.now()));
  try { scheduleDashboard_(); }
  catch (err) { // 트리거를 못 만들면 예전처럼 바로
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return;
    try { rebuildDashboard_(); } finally { lock.releaseLock(); }
  }
}
function scheduleDashboard_() {
  if (ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === "rebuildDashboardLater")) return;
  ScriptApp.newTrigger("rebuildDashboardLater").timeBased().after(DASH_DELAY_MS).create();
}
// 시간 트리거로 실행됨 (직접 실행해도 됨)
function rebuildDashboardLater() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "rebuildDashboardLater").forEach(t => ScriptApp.deleteTrigger(t));
  const props = PropertiesService.getScriptProperties(), t = Number(props.getProperty("DASH_DIRTY")) || 0;
  if (!t) return;
  if (Date.now() - t < DASH_DELAY_MS - 5000) { scheduleDashboard_(); return; } // 아직 고치는 중
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) { scheduleDashboard_(); return; }
  try { props.deleteProperty("DASH_DIRTY"); rebuildDashboard_(); } finally { lock.releaseLock(); }
}
// appsscript.json 에 script.scriptapp 권한이 없으면 트리거 설치만 건너뛴다 (대시보드는 업로드 때 갱신)
function installEditTrigger_() {
  try {
    const exists = ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === "onSheetEdit");
    if (!exists) ScriptApp.newTrigger("onSheetEdit").forSpreadsheet(SHEET_ID).onEdit().create();
  } catch (err) {
    console.warn("편집 트리거 설치 건너뜀 (appsscript.json oauthScopes 에 https://www.googleapis.com/auth/script.scriptapp 추가 필요): " + err);
  }
}

// 편집기에서 수동 실행: 정산 테스트 결과만 지운다 — 발전소·전기사용자 등록, 계정, 요율·설정은 남긴다.
// 삭제: 앱데이터의 가정산서(bill)·오차정산 이월(carry)·발전대금(genpay)·초과발전량(recx)·REC 정산(recset), 앱데이터_보관,
//       월별실적로그, 월별정산조정, 실적그리드 → 대시보드는 빈 실적으로 다시 계산
// 유지: KPX 요율(netrate), 시간대별 요금제(touver)·휴일, SMP·REC 가격(market·smp), 청구일 설정(billcfg), REC 가중치(recw)
function resetTestData() {
  const ss = ss_();
  const isResult = k => /^(bill|carry|genpay|recx|recset):/.test(String(k));
  const main = getSheet_(SHEET_STORE), last = main.getLastRow();
  let removed = 0;
  if (last > 1) {
    const rows = main.getRange(2, 1, last - 1, 3).getValues(), keep = rows.filter(r => r[0] !== "" && !isResult(r[0]));
    removed = rows.length - keep.length;
    main.getRange(2, 1, last - 1, 3).clearContent();
    if (keep.length) main.getRange(2, 1, keep.length, 3).setValues(keep);
  }
  const arch = ss.getSheetByName(SHEET_STORE_ARCHIVE);
  if (arch && arch.getLastRow() > 1) { removed += arch.getLastRow() - 1; arch.deleteRows(2, arch.getLastRow() - 1); }
  [SHEET_PERFORMANCE, SHEET_ADJUSTMENTS].forEach(name => { const sh = getSheet_(name), n = sh.getLastRow(); if (n > 1) sh.deleteRows(2, n - 1); });
  const grid = ss.getSheetByName(SHEET_YEARLY_GRID); if (grid) { grid.getRange(1, 1, Math.max(1, grid.getLastRow()), Math.max(1, grid.getLastColumn())).breakApart(); grid.clear(); }
  rebuildDashboard_();
  return "정산 테스트 데이터 " + removed + "건 삭제 (발전소·전기사용자·요율·설정은 유지)";
}

// 편집기에서 수동 실행: 모든 데이터를 지운다 (발전소·전기사용자 등록까지). 헤더 행·관리자(로그인) 탭은 남김.
// 대상: 발전소 사업자 정보, 전기사용자 정보, 월별실적로그, 월별정산조정, 앱데이터, 실적그리드, 대시보드
function resetAllData() {
  const ss = ss_();
  [SHEET_MASTER, SHEET_CUSTOMERS, SHEET_PERFORMANCE, SHEET_ADJUSTMENTS, SHEET_STORE].forEach(name => {
    const sh = getSheet_(name), last = sh.getLastRow();
    if (last > 1) sh.deleteRows(2, last - 1);
  });
  const grid = ss.getSheetByName(SHEET_YEARLY_GRID);
  if (grid) grid.clear();
  rebuildDashboard_();
}

/* ============ 실적그리드 (발전소 × 월: 발전량 · 공급량 · 초과발전량) ============
 * 1행 = 헤더: 발전소 | 구분 | 2025-11 | 2025-12 | …  (월 열은 시간순, 새 달이 오면 그 자리에 열 추가)
 * 발전소마다 3행: 발전량 / 공급량(재생E공급량) / 초과발전량(= 발전량 − 공급량 수식). A열에 발전소명을 모든 행에 둔다.
 * 업로드하면 그 달 열 하나만 한 번에 쓴다 (발전소가 수천 개여도 호출 몇 번). 시트에서 고친 다른 달 값은 그대로.
 * 연차 기준(계약일자)은 대시보드·정산서가 계산하므로 계약일자가 바뀌어도 그리드는 다시 그릴 필요가 없다.
 * 예전 형식(발전소별 연차 블록)은 처음 갱신할 때 자동으로 새 형식으로 옮긴다.
 */
const GRID_YEARS_MAX = 20;
const GRID_TITLE_RE = /^(.+) \| 시작 (\d{4})-(\d{2}) \| (\d+)년차/; // 예전 형식 (연차 블록)
const GRID_OLD_RE = /^(.+) \(계약용량 /;                             // 더 예전 형식 (실적 합계 한 줄)
const GRID_KINDS = ["발전량", "공급량", "초과발전량"];

function getYearlyGridSheet_() {
  const ss = ss_();
  let sheet = ss.getSheetByName(SHEET_YEARLY_GRID);
  if (!sheet) sheet = ss.insertSheet(SHEET_YEARLY_GRID);
  return sheet;
}
const gridNum_ = v => (v === "" || v === null || v === undefined || isNaN(Number(v))) ? null : Number(v);
const trimName_ = s => String(s == null ? "" : s).trim();
const isMonthGrid_ = sheet => sheet.getLastRow() >= 1 && String(sheet.getRange(1, 1).getValue()).trim() === "발전소";
function colLetter_(n) { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function gridMonthKey_(v) { // 헤더 셀 → "YYYYMM" (문자열 "2025-11" 또는 날짜로 바뀐 셀)
  if (v instanceof Date) return ymKey_({ y: v.getFullYear(), m: v.getMonth() + 1 });
  const m = /(\d{4})\D+(\d{1,2})/.exec(String(v)); return m ? m[1] + String(m[2]).padStart(2, "0") : "";
}
const gridMonthLabel_ = ym => ym.slice(0, 4) + "-" + ym.slice(4);
const excessFormula_ = (col, genRow) => { const c = colLetter_(col); return `=IF(AND(${c}${genRow}="",${c}${genRow + 1}=""),"",N(${c}${genRow})-N(${c}${genRow + 1}))`; };

// 시트에 적힌 값(수동 보정 포함): { 발전소: { YYYYMM: { gen, supply } } } — 새 형식·예전 형식 모두 읽는다
function readGrid_(sheet, master) {
  const out = {};
  const last = sheet.getLastRow(), lastCol = Math.max(14, sheet.getLastColumn());
  if (last < 1) return out;
  const values = sheet.getRange(1, 1, last, lastCol).getValues();
  const put = (plant, ym, k, v) => { if (v == null || !ym) return; const p = out[plant] || (out[plant] = {}); (p[ym] || (p[ym] = {}))[k] = v; };
  if (String(values[0][0]).trim() === "발전소") { // 새 형식
    const months = values[0].map((h, i) => i >= 2 ? gridMonthKey_(h) : "");
    for (let i = 1; i < values.length; i++) {
      const plant = trimName_(values[i][0]), kind = String(values[i][1]).trim();
      if (!plant || (kind !== "발전량" && kind !== "공급량")) continue;
      for (let c = 2; c < months.length; c++) put(plant, months[c], kind === "발전량" ? "gen" : "supply", gridNum_(values[i][c]));
    }
    return out;
  }
  for (let i = 0; i < values.length; i++) { // 예전 형식 블록
    const a = String(values[i][0]);
    const nw = GRID_TITLE_RE.exec(a);
    if (nw) {
      const plant = trimName_(nw[1]), start = { y: Number(nw[2]), m: Number(nw[3]) }, years = Number(nw[4]);
      for (let k = 0; k < years; k++) {
        const g = values[i + 2 + 3 * k], s = values[i + 3 + 3 * k];
        if (!g || !s) break;
        for (let pos = 0; pos < 12; pos++) { const ym = ymKey_(addMonths_(start, k * 12 + pos)); put(plant, ym, "gen", gridNum_(g[2 + pos])); put(plant, ym, "supply", gridNum_(s[2 + pos])); }
      }
      i += 1 + 3 * years; continue;
    }
    const old = GRID_OLD_RE.exec(a);
    if (old) {
      const plant = trimName_(old[1]), start = master[plant] ? parseYearMonth_(master[plant]["계약일자"]) : null;
      if (start) for (let k = 0; k < 20; k++) { const row = values[i + 2 + k]; if (!row) break; for (let pos = 0; pos < 12; pos++) put(plant, ymKey_(addMonths_(start, k * 12 + pos)), "gen", gridNum_(row[1 + pos])); }
      i += 21;
    }
  }
  return out;
}

// 월별실적로그: { 발전소: { YYYYMM: { gen, supply } } }
function readLog_() {
  const out = {};
  sheetToObjects_(getSheet_(SHEET_PERFORMANCE)).forEach(r => {
    const plant = trimName_(r["발전소명"]), ym = String(r["정산월"]);
    if (!plant || !/^\d{6}$/.test(ym)) return;
    (out[plant] || (out[plant] = {}))[ym] = { gen: Number(r["발전량"]) || 0, supply: Number(r["공급량"]) || 0 };
  });
  return out;
}

// 그리드 값 우선, 비어 있는 칸은 로그 값으로
function mergeActuals_(grid, log) {
  const out = {};
  [grid, log].forEach(src => Object.keys(src).forEach(p => { out[p] = out[p] || {}; }));
  Object.keys(out).forEach(p => {
    const yms = {}; Object.keys(grid[p] || {}).forEach(y => yms[y] = 1); Object.keys(log[p] || {}).forEach(y => yms[y] = 1);
    Object.keys(yms).forEach(ym => {
      const g = (grid[p] || {})[ym] || {}, l = (log[p] || {})[ym] || {};
      const gen = g.gen != null ? g.gen : (l.gen != null ? l.gen : null), supply = g.supply != null ? g.supply : (l.supply != null ? l.supply : null);
      if (gen == null && supply == null) return;
      out[p][ym] = { gen: gen == null ? supply : gen, supply: supply == null ? 0 : supply };
    });
  });
  return out;
}

// 전체 다시 쓰기 (예전 형식 이전 · refillYearlyGrid). 한 번에 쓰고 서식도 몇 번의 호출로 끝낸다.
function writeGridFull_(sheet, master, data) {
  _actMemo = null;
  const plants = Object.keys(master).filter(p => data[p]).concat(Object.keys(data).filter(p => !master[p]).sort());
  const months = Array.from(new Set(plants.reduce((a, p) => a.concat(Object.keys(data[p])), []))).sort();
  const header = ["발전소", "구분"].concat(months.map(gridMonthLabel_));
  const rows = [header], excessRows = [];
  plants.forEach(p => {
    const r = rows.length + 1; // 이 발전소 발전량 행 번호
    rows.push([p, "발전량"].concat(months.map(ym => data[p][ym] ? data[p][ym].gen : "")));
    rows.push([p, "공급량"].concat(months.map(ym => data[p][ym] ? data[p][ym].supply : "")));
    rows.push([p, "초과발전량"].concat(months.map((ym, i) => data[p][ym] ? excessFormula_(3 + i, r) : "")));
    excessRows.push(r + 2);
  });
  const old = sheet.getLastRow(), oldCols = sheet.getLastColumn();
  if (old > 0) { sheet.getRange(1, 1, old, Math.max(1, oldCols)).breakApart(); sheet.clear(); }
  sheet.getRange(1, 3, 1, Math.max(1, months.length)).setNumberFormat("@"); // "2025-11" 이 날짜로 바뀌지 않게
  sheet.getRange(1, 1, rows.length, header.length).setValues(rows);
  sheet.getRange(1, 1, 1, header.length).setFontWeight("bold").setBackground("#D9D9D9");
  if (rows.length > 1 && months.length) sheet.getRange(2, 3, rows.length - 1, months.length).setNumberFormat("#,##0.000");
  if (excessRows.length) sheet.getRangeList(excessRows.map(r => `A${r}:${colLetter_(header.length)}${r}`)).setBackground("#FFF8EC");
  sheet.setFrozenRows(1); sheet.setFrozenColumns(2);
}

// 업로드한 달(updates: {발전소: {gen, supply}})의 열만 쓴다 — 발전소 수와 상관없이 몇 번의 호출
function refreshGrid_(month, updates) {
  _actMemo = null;
  const sheet = getYearlyGridSheet_();
  if (!isMonthGrid_(sheet)) { // 비어 있거나 예전 형식 → 새 형식으로 한 번 전체 작성
    const master = getMaster_(), data = mergeActuals_(readGrid_(sheet, master), readLog_());
    Object.keys(updates || {}).forEach(p => { (data[p] || (data[p] = {}))[month] = updates[p]; });
    writeGridFull_(sheet, master, data);
    return;
  }
  const names = Object.keys(updates || {}); if (!names.length || !/^\d{6}$/.test(month)) return;
  let lastCol = sheet.getLastColumn(), lastRow = sheet.getLastRow();
  const header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  let col = header.findIndex((h, i) => i >= 2 && gridMonthKey_(h) === month) + 1;
  if (!col) { // 새 달: 시간순 자리에 열 추가
    const after = header.findIndex((h, i) => i >= 2 && gridMonthKey_(h) > month);
    if (after >= 0) { sheet.insertColumnBefore(after + 1); col = after + 1; } else { col = lastCol + 1; }
    sheet.getRange(1, col).setNumberFormat("@").setValue(gridMonthLabel_(month)).setFontWeight("bold").setBackground("#D9D9D9");
    lastCol = Math.max(lastCol + 1, col);
  }
  const ab = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, 2).getValues() : [];
  const rowOf = {}; ab.forEach((r, i) => { if (String(r[1]).trim() === "발전량") rowOf[trimName_(r[0])] = i + 2; });
  const missing = names.filter(p => !rowOf[p]);
  if (missing.length) { // 새 발전소: 맨 아래에 3행 추가
    const start = lastRow + 1, add = [];
    missing.forEach((p, i) => { rowOf[p] = start + 3 * i; GRID_KINDS.forEach(k => add.push([p, k])); });
    sheet.getRange(start, 1, add.length, 2).setValues(add);
    sheet.getRangeList(missing.map((p, i) => `A${start + 3 * i + 2}:${colLetter_(lastCol)}${start + 3 * i + 2}`)).setBackground("#FFF8EC");
    lastRow = start + add.length - 1;
  }
  // 그 달 열 전체를 읽어서 업로드한 발전소만 바꾸고 한 번에 쓴다 (초과발전량은 수식)
  const n = lastRow - 1, colVals = sheet.getRange(2, col, n, 1).getFormulas().map((f, i) => [f[0] || ""]);
  const raw = sheet.getRange(2, col, n, 1).getValues();
  for (let i = 0; i < n; i++) if (!colVals[i][0]) colVals[i][0] = raw[i][0];
  names.forEach(p => {
    const r = rowOf[p] - 2, u = updates[p];
    colVals[r][0] = u.gen; colVals[r + 1][0] = u.supply; colVals[r + 2][0] = excessFormula_(col, rowOf[p]);
  });
  const rng = sheet.getRange(2, col, n, 1);
  rng.setValues(colVals); rng.setNumberFormat("#,##0.000");
}

// 웹·대시보드용 실적: {발전소: {YYYYMM: {supply, total}}}  (total = 발전량 = 공급량 + 초과발전량)
function monthlyActuals_() {
  if (_actMemo) return _actMemo;
  return (_actMemo = readActuals_());
}
function readActuals_() {
  const data = mergeActuals_(readGrid_(getYearlyGridSheet_(), getMaster_()), readLog_());
  const out = {};
  Object.keys(data).forEach(p => Object.keys(data[p]).forEach(ym => {
    const v = data[p][ym], total = Math.max(v.gen || 0, v.supply || 0);
    (out[p] || (out[p] = {}))[ym] = { supply: Math.min(v.supply || 0, total), total };
  }));
  return out;
}

// 정산서 연간보장공급량용: {연차: [12달 실적 합계]} (계약일자 기준)
function getYearlyGrid_(plant) {
  const master = getMaster_(), m = master[plant];
  const start = m ? parseYearMonth_(m["계약일자"]) : null;
  if (!start) return {};
  const act = monthlyActuals_()[plant] || {};
  const out = {};
  for (let k = 0; k < GRID_YEARS_MAX; k++) {
    out[String(k + 1)] = Array.from({ length: 12 }, (_, pos) => { const v = act[ymKey_(addMonths_(start, k * 12 + pos))]; return v ? v.total : null; });
  }
  return out;
}

// 편집기에서 수동 실행: 실적그리드를 새 형식으로 다시 그린다 (시트에 고친 값 유지, 빈 칸은 월별실적로그로 채움)
function refillYearlyGrid() {
  const sheet = getYearlyGridSheet_(), master = getMaster_();
  writeGridFull_(sheet, master, mergeActuals_(readGrid_(sheet, master), readLog_()));
  rebuildDashboard_();
}
function backfillYearlyGrid() { refillYearlyGrid(); }

/* ============ 로그인 · 계정 · 권한 (구글시트 "관리자" 탭) ============
 * 권한: 관리자(전체 + 계정관리) / 정산담당자(정산 발행·대금 수령·발전사업자 정산) / 실무담당자(계약 등록·수정 + 정산). 빈칸 = 조회만.
 *   시트 "권한" 칸을 직접 고치거나, 웹의 [정산관리 > 권한관리]에서 관리자가 바꾼다. MASTER_ADMIN_ID 는 항상 관리자.
 * 비밀번호: 시트에 평문으로 넣어도 되고(첫 로그인 때 해시로 바뀜), 웹에서 바꾸면 해시로 저장된다.
 * 잠금: 5회 틀리면 "잠금" = Y. 관리자가 웹에서 [잠금 해제]하거나 시트에서 잠금·실패횟수 칸을 비우면 풀린다.
 * 세션: 로그인하면 토큰(6시간, 사용할 때마다 연장)을 주고, 모든 요청은 토큰과 권한을 서버에서 확인한다.
 */
const MASTER_ADMIN_ID = "9rayday";
const ROLE_PERMS = { "관리자": ["admin", "rates", "contract", "settle"], "정산담당자": ["settle"], "실무담당자": ["contract", "settle"], "테스터": [] }; // 테스터: 화면에서는 모든 기능을 돌려 보지만 서버 저장은 전부 막음 (doPost)
const AUTH_COLS = ["아이디", "비밀번호", "이름", "권한", "실패횟수", "잠금", "최근로그인", "등록일시", "카카오", "2단계"];
const SESSION_TTL = 21600; // 초 (CacheService 최대 6시간)
const MAX_FAIL = 5;

function hex_(bytes) { return bytes.map(b => ((b + 256) % 256).toString(16).padStart(2, "0")).join(""); }
function hashPw_(pw, salt) {
  salt = salt || Utilities.getUuid().replace(/-/g, "").slice(0, 16);
  return "sha256:" + salt + ":" + hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ":" + pw, Utilities.Charset.UTF_8));
}
function checkPw_(stored, pw) {
  stored = String(stored == null ? "" : stored);
  if (stored.indexOf("sha256:") === 0) return hashPw_(pw, stored.split(":")[1]) === stored;
  return stored !== "" && stored === pw;
}
function roleOf_(row) {
  if (String(row["아이디"]).trim() === MASTER_ADMIN_ID) return "관리자";
  const r = String(row["권한"] || "").trim();
  return ROLE_PERMS[r] ? r : "";
}
// 관리자 탭 + 필요한 칸 보장 (없는 칸은 오른쪽에 추가)
function authSheet_() {
  const sheet = getSheet_(SHEET_ADMIN);
  const values = sheet.getDataRange().getValues();
  let h = (values[0] || []).map(String);
  const missing = AUTH_COLS.filter(c => h.indexOf(c) < 0);
  if (missing.length) {
    sheet.getRange(1, h.filter(Boolean).length + 1, 1, missing.length).setValues([missing]).setFontWeight("bold");
    h = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  }
  const col = name => h.indexOf(name) + 1;
  // 시트에 직접 넣은 비밀번호가 숫자로 바뀌지 않게 (001234 → 1234). 이미 텍스트 서식이면 건너뜀 (맨 아래 칸으로 확인)
  const pc = col("비밀번호"), maxR = Math.max(sheet.getMaxRows(), 2);
  if (pc && (missing.length || sheet.getRange(maxR, pc).getNumberFormat() !== "@")) sheet.getRange(1, pc, maxR, 1).setNumberFormat("@");
  return { sheet, col, rows: missing.length ? sheetToObjects_(sheet) : objectsFromValues_(values) };
}
function setCell_(A, row, name, v) { const c = A.col(name); if (c) A.sheet.getRange(row, c).setValue(v); }

// 스크립트 잠금. 못 잡으면 GAS 기본 "잠금 시간 초과" 대신 안내 문구로
function scriptLock_(ms) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(ms)) throw new Error("다른 작업(대시보드 갱신·PDF 저장 등)을 처리 중입니다. 잠시 후 다시 시도하세요.");
  return lock;
}
const sameId_ = (a, b) => String(a == null ? "" : a).trim().toLowerCase() === String(b == null ? "" : b).trim().toLowerCase(); // 아이디는 대소문자 구분 없이
function login_(body) {
  const id = String(body.id || "").trim(), pw = String(body.pw || "");
  if (!id || !pw) throw new Error("아이디/비밀번호를 입력하세요.");
  let A, found;
  const lock = scriptLock_(20000);
  try {
    A = authSheet_();
    found = A.rows.find(r => sameId_(r["아이디"], id));
    if (!found) throw new Error("아이디 또는 비밀번호가 올바르지 않습니다.");
    const fails = Number(found["실패횟수"]) || 0;
    if (String(found["잠금"]).trim().toUpperCase() === "Y" || fails >= MAX_FAIL)
      throw new Error(`비밀번호를 ${MAX_FAIL}회 이상 틀려 잠긴 계정입니다. 관리자에게 잠금 해제를 요청하세요.`);
    if (!checkPw_(found["비밀번호"], pw)) {
      const n = fails + 1;
      setCell_(A, found._row, "실패횟수", n);
      if (n >= MAX_FAIL) { setCell_(A, found._row, "잠금", "Y"); throw new Error(`비밀번호를 ${MAX_FAIL}회 틀려 계정이 잠겼습니다. 관리자에게 잠금 해제를 요청하세요.`); }
      throw new Error(`아이디 또는 비밀번호가 올바르지 않습니다. (${n}/${MAX_FAIL})`);
    }
    if (fails) setCell_(A, found._row, "실패횟수", 0); // 바뀐 칸만 쓴다
    if (String(found["잠금"] == null ? "" : found["잠금"]).trim()) setCell_(A, found._row, "잠금", "");
    if (String(found["비밀번호"]).indexOf("sha256:") !== 0) setCell_(A, found._row, "비밀번호", hashPw_(pw)); // 평문 → 해시
  } finally { lock.releaseLock(); }
  // 카카오 인증번호 발송(외부 호출)은 잠금 밖에서 — 다른 로그인·저장을 막지 않게
  const cfg = kakaoCfg_();
  if (cfg && String(found["2단계"] || "").trim().toUpperCase() !== "N") return startSecondStep_(cfg, found, body.redirect);
  return finishLogin_(A, found);
}
// 비밀번호(+카카오 인증)까지 끝나면 로그인 토큰 발급
function finishLogin_(A, found) {
  const id = String(found["아이디"]).trim(), role = roleOf_(found);
  setCell_(A, found._row, "최근로그인", Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"));
  if (id === MASTER_ADMIN_ID && String(found["권한"]).trim() !== "관리자") setCell_(A, found._row, "권한", "관리자");
  const token = Utilities.getUuid();
  CacheService.getScriptCache().put("tok:" + token, JSON.stringify({ id, role, t: Date.now() }), SESSION_TTL);
  return { name: found["이름"] || id, id, role: role || "조회", perms: ROLE_PERMS[role] || [], token };
}
function kickUser_(id) { CacheService.getScriptCache().put("kick:" + String(id).trim().toLowerCase(), String(Date.now()), SESSION_TTL); }
function logout_(token) { if (token) CacheService.getScriptCache().remove("tok:" + token); return true; }

// 토큰 확인 (없거나 만료 → AUTH 오류, 화면은 로그인으로 돌아간다)
function session_(token) {
  const cache = CacheService.getScriptCache();
  const raw = token ? cache.get("tok:" + token) : null;
  if (!raw) throw new Error("AUTH: 로그인이 필요합니다. 다시 로그인하세요.");
  const s = JSON.parse(raw);
  // 관리자가 권한·비밀번호를 바꾸거나 계정을 지우면 그 전에 받은 로그인은 끊는다 (다시 로그인하면 새 권한)
  const kick = cache.get("kick:" + String(s.id).toLowerCase());
  if (kick && Number(kick) > (s.t || 0)) { cache.remove("tok:" + token); throw new Error("AUTH: 계정 정보가 바뀌었습니다. 다시 로그인하세요."); }
  cache.put("tok:" + token, raw, SESSION_TTL); // 사용할 때마다 연장
  s.perms = ROLE_PERMS[s.role] || [];
  return s;
}
function storeNeed_(s, key) { const p = storePerm_(key); if (p) need_(s, p); else if (!s.perms.length) throw new Error("권한이 없습니다. (조회 전용 계정)"); }
function need_(s, perm) {
  if (s.perms.indexOf(perm) < 0) throw new Error(`권한이 없습니다. (${({ admin: "계정 관리", rates: "요율 관리", contract: "계약 등록·수정", settle: "정산" })[perm] || perm} 권한 필요)`);
}
// 앱데이터 키별 쓰기 권한
function storePerm_(key) {
  key = String(key || "");
  if (/^(netrate:|touver:|holidays|market:|rates:|recw$|reccfg$|smp:)/.test(key)) return "rates";
  if (/^(bill:|carry:|genpay:|recx:|recset:)/.test(key)) return "settle";
  if (/^recgrp:/.test(key)) return "contract";
  return null; // 그 밖의 키는 쓰기 권한이 하나라도 있으면 허용
}

/* ---- 계정 관리 (관리자) ---- */
function listUsers_() {
  return authSheet_().rows.map(r => ({ id: String(r["아이디"]).trim(), name: r["이름"] || "", role: roleOf_(r) || "", fails: Number(r["실패횟수"]) || 0,
    locked: String(r["잠금"]).trim().toUpperCase() === "Y" || (Number(r["실패횟수"]) || 0) >= MAX_FAIL, lastLogin: r["최근로그인"] ? String(r["최근로그인"]) : "",
    master: String(r["아이디"]).trim() === MASTER_ADMIN_ID, kakao: String(r["카카오"] || "").trim(), otpOff: String(r["2단계"] || "").trim().toUpperCase() === "N" })).filter(u => u.id);
}
function saveUser_(body, s) {
  const u = body.user || {}, id = String(u.id || "").trim();
  if (!/^[A-Za-z0-9_.@-]{3,40}$/.test(id)) throw new Error("아이디는 영문·숫자 3~40자로 입력하세요.");
  if (u.role && !ROLE_PERMS[u.role]) throw new Error("권한 값이 올바르지 않습니다: " + u.role);
  if (id === MASTER_ADMIN_ID && u.role && u.role !== "관리자") throw new Error("마스터 관리자의 권한은 바꿀 수 없습니다.");
  const lock = scriptLock_(10000);
  try {
    const A = authSheet_();
    let found = A.rows.find(r => sameId_(r["아이디"], id));
    if (body.isNew && found) throw new Error("이미 있는 아이디입니다: " + id);
    if (u.password && String(u.password).length < 6) throw new Error("비밀번호는 6자 이상으로 입력하세요.");
    if (!found) {
      if (!u.password) throw new Error("새 계정은 초기 비밀번호가 필요합니다.");
      const row = A.sheet.getLastRow() + 1;
      setCell_(A, row, "아이디", id);
      setCell_(A, row, "등록일시", Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd HH:mm"));
      found = { _row: row };
    }
    const prevRole = roleOf_(found);
    if (u.name != null) setCell_(A, found._row, "이름", String(u.name));
    if (u.role != null) setCell_(A, found._row, "권한", id === MASTER_ADMIN_ID ? "관리자" : u.role);
    if (u.password) {
      if (String(u.password).length < 6) throw new Error("비밀번호는 6자 이상으로 입력하세요.");
      setCell_(A, found._row, "비밀번호", hashPw_(String(u.password)));
      setCell_(A, found._row, "실패횟수", 0); setCell_(A, found._row, "잠금", "");
    }
    if (u.password || (u.role != null && u.role !== prevRole)) kickUser_(id); // 바뀐 사람은 다시 로그인해야 반영
    return listUsers_();
  } finally { lock.releaseLock(); }
}
function unlockUser_(body) {
  const A = authSheet_(), found = A.rows.find(r => String(r["아이디"]).trim() === String(body.id || "").trim());
  if (!found) throw new Error("계정을 찾을 수 없습니다.");
  setCell_(A, found._row, "실패횟수", 0); setCell_(A, found._row, "잠금", "");
  return listUsers_();
}
function deleteUser_(body, s) {
  const id = String(body.id || "").trim();
  if (id === MASTER_ADMIN_ID) throw new Error("마스터 관리자 계정은 삭제할 수 없습니다.");
  if (id === s.id) throw new Error("자기 계정은 삭제할 수 없습니다.");
  const A = authSheet_(), found = A.rows.find(r => String(r["아이디"]).trim() === id);
  if (!found) throw new Error("계정을 찾을 수 없습니다.");
  A.sheet.deleteRow(found._row);
  kakaoRevoke_(id);
  kickUser_(id);
  return listUsers_();
}

/* ============ 카카오톡 2단계 인증 ============
 * 스크립트 속성 KAKAO_REST_KEY · KAKAO_CLIENT_SECRET 이 있으면 켜진다 (없으면 비밀번호만으로 로그인).
 * 비밀번호가 맞으면 → 카카오 연결된 사람: 카톡 "나와의 채팅"으로 6자리 인증번호 (3분, 5회까지, 재전송 2번)
 *                  → 연결 안 된 사람: 카카오 로그인·메시지 전송 동의(연결) 후 바로 로그인
 * 카카오 토큰은 스크립트 속성 "kakao:<아이디>" 에 (시트에는 연결된 카카오 이름만). 시트 "카카오" 칸을 지우면 연결 해제 → 다음 로그인 때 다시 연결.
 * 시트 "2단계" 칸 = N 이면 그 사람은 비밀번호만 (카카오 장애 때 비상용).
 */
const OTP_TTL = 180, OTP_TRIES = 5, OTP_SENDS = 3, LINK_TTL = 600;
function kakaoCfg_() {
  const p = PropertiesService.getScriptProperties(), key = String(p.getProperty("KAKAO_REST_KEY") || "").trim();
  return key ? { key, secret: String(p.getProperty("KAKAO_CLIENT_SECRET") || "").trim() } : null;
}
function kakaoProp_(id) { return "kakao:" + String(id).trim().toLowerCase(); }
function kakaoLinked_(found) {
  return !!String(found["카카오"] || "").trim() && !!PropertiesService.getScriptProperties().getProperty(kakaoProp_(found["아이디"]));
}
function kakaoFetch_(url, payload, accessToken) {
  const opt = { method: payload ? "post" : "get", muteHttpExceptions: true };
  if (payload) opt.payload = payload;
  if (accessToken) opt.headers = { Authorization: "Bearer " + accessToken };
  const r = UrlFetchApp.fetch(url, opt);
  let j = {}; try { j = JSON.parse(r.getContentText() || "{}"); } catch (e) { /* 무시 */ }
  if (r.getResponseCode() >= 300) {
    const err = new Error("카카오 오류: " + (j.error_description || j.msg || j.error || r.getResponseCode()) + (j.error_code ? " (" + j.error_code + ")" : j.code ? " (" + j.code + ")" : ""));
    err.kakao = j; throw err;
  }
  return j;
}
const pendGet_ = k => { const v = k ? CacheService.getScriptCache().get("pend:" + k) : null; return v ? JSON.parse(v) : null; };
const pendPut_ = (k, p) => CacheService.getScriptCache().put("pend:" + k, JSON.stringify(p), Math.max(1, Math.ceil((p.exp - Date.now()) / 1000)));
const pendDel_ = k => { if (k) CacheService.getScriptCache().remove("pend:" + k); };
const newCode_ = () => String(Math.floor(Math.random() * 1000000)).padStart(6, "0");

function authUrl_(cfg, redirect, state) {
  return "https://kauth.kakao.com/oauth/authorize?response_type=code&scope=talk_message&client_id=" + encodeURIComponent(cfg.key)
    + "&redirect_uri=" + encodeURIComponent(redirect) + "&state=" + encodeURIComponent(state);
}
// 비밀번호 확인 뒤 두 번째 단계: 인증번호 보내기 또는 카카오 연결 안내
function startSecondStep_(cfg, found, redirect) {
  const id = String(found["아이디"]).trim(), pending = Utilities.getUuid();
  if (!String(found["카카오"] || "").trim()) kakaoRevoke_(id); // 시트에서 카카오 칸을 지운 경우도 해제와 같게
  if (kakaoLinked_(found)) {
    const p = { id, mode: "otp", code: newCode_(), tries: 0, sends: 1, exp: Date.now() + OTP_TTL * 1000 };
    try { sendOtp_(cfg, id, p.code); pendPut_(pending, p); return { otp: true, pending, ttl: OTP_TTL }; }
    catch (e) { if (!e.kakao) throw e; } // 카카오 연결이 끊김(토큰 만료·동의 철회) → 다시 연결
  }
  if (!/^https?:\/\/[^\s?#]+\/kakao\.html$/.test(String(redirect || ""))) throw new Error("카카오 연결 주소가 올바르지 않습니다. 화면을 새로고침(Ctrl+F5)하세요.");
  pendPut_(pending, { id, mode: "link", redirect, exp: Date.now() + LINK_TTL * 1000 });
  return { link: true, pending, authUrl: authUrl_(cfg, redirect, pending) };
}
function kakaoAccess_(cfg, id) {
  const props = PropertiesService.getScriptProperties(), k = props.getProperty(kakaoProp_(id));
  if (!k) { const e = new Error("카카오 연결 없음"); e.kakao = {}; throw e; }
  const info = JSON.parse(k);
  const t = kakaoFetch_("https://kauth.kakao.com/oauth/token", { grant_type: "refresh_token", client_id: cfg.key, client_secret: cfg.secret, refresh_token: info.rt });
  if (t.refresh_token) { info.rt = t.refresh_token; props.setProperty(kakaoProp_(id), JSON.stringify(info)); } // 만료 1개월 전부터 새로 준다
  return { at: t.access_token, info };
}
function kakaoMemo_(at, site, text) {
  return kakaoFetch_("https://kapi.kakao.com/v2/api/talk/memo/default/send",
    { template_object: JSON.stringify({ object_type: "text", text, link: { web_url: site, mobile_web_url: site } }) }, at);
}
function sendOtp_(cfg, id, code) {
  const a = kakaoAccess_(cfg, id);
  kakaoMemo_(a.at, a.info.site, `[TWh 정산시스템] 로그인 인증번호\n\n${code}\n\n3분 안에 입력하세요. 본인이 로그인한 것이 아니면 비밀번호를 바꾸세요.`);
}
function verifyOtp_(body) {
  const lock = scriptLock_(10000);
  try {
    const p = pendGet_(body.pending);
    if (!p || p.mode !== "otp" || p.exp < Date.now()) { pendDel_(body.pending); throw new Error("인증번호 시간이 지났습니다. 다시 로그인하세요."); }
    if (String(body.code || "").trim() !== p.code) {
      p.tries++;
      if (p.tries >= OTP_TRIES) { pendDel_(body.pending); throw new Error(`인증번호를 ${OTP_TRIES}회 틀렸습니다. 다시 로그인하세요.`); }
      pendPut_(body.pending, p);
      throw new Error(`인증번호가 맞지 않습니다. (${p.tries}/${OTP_TRIES})`);
    }
    pendDel_(body.pending);
    const A = authSheet_(), found = A.rows.find(r => sameId_(r["아이디"], p.id));
    if (!found) throw new Error("계정을 찾을 수 없습니다.");
    return finishLogin_(A, found);
  } finally { lock.releaseLock(); }
}
function resendOtp_(body) {
  const cfg = kakaoCfg_(), p = pendGet_(body.pending);
  if (!cfg || !p || p.mode !== "otp" || p.exp < Date.now()) throw new Error("인증 시간이 지났습니다. 다시 로그인하세요.");
  if (p.sends >= OTP_SENDS) throw new Error(`재전송은 ${OTP_SENDS - 1}번까지입니다. 다시 로그인하세요.`);
  p.code = newCode_(); p.sends++; p.tries = 0; p.exp = Date.now() + OTP_TTL * 1000;
  sendOtp_(cfg, p.id, p.code); pendPut_(body.pending, p);
  return { sent: true, ttl: OTP_TTL };
}
// 카카오 동의 화면에서 돌아옴 (kakao.html → index.html?code=&state=) → 토큰 받아 연결하고 로그인 완료
function kakaoLink_(body) {
  const cfg = kakaoCfg_(), p = pendGet_(body.state);
  if (!cfg || !p || p.mode !== "link" || p.exp < Date.now()) throw new Error("카카오 연결 시간이 지났습니다. 다시 로그인하세요.");
  const t = kakaoFetch_("https://kauth.kakao.com/oauth/token", { grant_type: "authorization_code", client_id: cfg.key, client_secret: cfg.secret, redirect_uri: p.redirect, code: String(body.code || "") });
  if (String(t.scope || "").split(/[\s,]+/).indexOf("talk_message") < 0) throw new Error("카카오톡 메시지 전송에 동의해야 합니다. 다시 로그인해 동의하세요.");
  const me = kakaoFetch_("https://kapi.kakao.com/v2/user/me", null, t.access_token);
  const nick = ((me.kakao_account && me.kakao_account.profile && me.kakao_account.profile.nickname) || (me.properties && me.properties.nickname) || "카카오") + " #" + me.id;
  const site = p.redirect.replace(/kakao\.html$/, "");
  PropertiesService.getScriptProperties().setProperty(kakaoProp_(p.id), JSON.stringify({ rt: t.refresh_token, kid: me.id, site }));
  try { kakaoMemo_(t.access_token, site, "[TWh 정산시스템] 카카오 연결이 완료되었습니다.\n다음 로그인부터 인증번호를 이 채팅으로 보냅니다."); } catch (e) { /* 안내 메시지 실패는 무시 */ }
  pendDel_(body.state);
  const lock = scriptLock_(10000);
  try {
    const A = authSheet_(), found = A.rows.find(r => sameId_(r["아이디"], p.id));
    if (!found) throw new Error("계정을 찾을 수 없습니다.");
    setCell_(A, found._row, "카카오", nick);
    return finishLogin_(A, found);
  } finally { lock.releaseLock(); }
}
// 카카오 쪽 연결까지 끊는다 (앱 연결 끊기 → 다음 연결 때 동의 화면이 다시 나옴). 실패해도 이쪽 연결 정보는 지움
function kakaoRevoke_(id) {
  const props = PropertiesService.getScriptProperties(), cfg = kakaoCfg_();
  if (cfg && props.getProperty(kakaoProp_(id))) {
    try { kakaoFetch_("https://kapi.kakao.com/v1/user/unlink", { id: "" }, kakaoAccess_(cfg, id).at); } catch (e) { /* 이미 끊김 */ }
  }
  props.deleteProperty(kakaoProp_(id));
}
// 관리자: 카카오 연결 해제 (휴대폰 바뀜 등) → 다음 로그인 때 다시 연결
function kakaoUnlink_(body) {
  const id = String(body.id || "").trim(), A = authSheet_(), found = A.rows.find(r => sameId_(r["아이디"], id));
  if (!found) throw new Error("계정을 찾을 수 없습니다.");
  setCell_(A, found._row, "카카오", "");
  kakaoRevoke_(id);
  kickUser_(id);
  return listUsers_();
}
// 편집기에서 한 번 실행: 외부 호출 권한 승인 + 키 확인 (실행 로그에 결과)
function setupKakao() {
  const cfg = kakaoCfg_();
  if (!cfg) { Logger.log("스크립트 속성에 KAKAO_REST_KEY 가 없습니다 (2단계 인증 꺼짐)."); return; }
  try { kakaoFetch_("https://kauth.kakao.com/oauth/token", { grant_type: "authorization_code", client_id: cfg.key, client_secret: cfg.secret, redirect_uri: "https://9rayday.github.io/Settlement/kakao.html", code: "check" }); }
  catch (e) {
    const c = (e.kakao || {}).error_code;
    Logger.log(c === "KOE320" ? "정상: REST 키와 Client Secret 확인됨 (2단계 인증 켜짐)" : c === "KOE010" ? "Client Secret 이 틀렸거나 비어 있습니다." : c === "KOE101" ? "REST API 키가 틀렸습니다." : "확인 결과: " + e.message);
  }
}

/* ============ 텔레그램 알림 (화면 🔔 알림과 같은 판정: js/header.js collectAlerts, js/performance.js perfAlerts) ============
 * 스크립트 속성: TELEGRAM_TOKEN (BotFather 토큰), TELEGRAM_CHAT_ID (setupTelegram 이 자동 저장)
 * 처음 1회: 편집기에서 setupTelegram 실행 → 방 ID 저장 + 테스트 메시지 + 평일 오전 9시 트리거 설치
 * 같은 알림은 한 번만 보낸다 (보낸 알림 ID 는 스크립트 속성 TG_SENT)
 */
const TG_NOTICE_DAYS = 7, TG_PERF_DAYS = 30;
function tgToken_() {
  const t = String(PropertiesService.getScriptProperties().getProperty("TELEGRAM_TOKEN") || "").trim();
  if (!t) throw new Error("스크립트 속성 TELEGRAM_TOKEN 이 없습니다.");
  return t;
}
function tgApi_(method, payload) {
  const r = UrlFetchApp.fetch("https://api.telegram.org/bot" + tgToken_() + "/" + method, payload
    ? { method: "post", contentType: "application/json", payload: JSON.stringify(payload), muteHttpExceptions: true }
    : { muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || "{}");
  if (!j.ok) throw new Error("텔레그램 오류: " + (j.description || r.getResponseCode()));
  return j.result;
}
function tgSend_(text) {
  const chat = String(PropertiesService.getScriptProperties().getProperty("TELEGRAM_CHAT_ID") || "").trim();
  if (!chat) throw new Error("방 ID가 없습니다. setupTelegram 을 먼저 실행하세요.");
  for (let i = 0; i < text.length; i += 4000) tgApi_("sendMessage", { chat_id: chat, text: text.slice(i, i + 4000), disable_web_page_preview: true });
}

// 편집기에서 1회 실행: 봇이 들어간 방 ID 찾기 → 저장 → 테스트 메시지 → 트리거 설치
function setupTelegram() {
  const props = PropertiesService.getScriptProperties();
  const me = tgApi_("getMe");
  console.log("봇: @" + me.username + " (" + me.first_name + ")");
  try { const wh = tgApi_("getWebhookInfo"); if (wh && wh.url) { tgApi_("deleteWebhook"); console.log("웹훅이 걸려 있어 해제했습니다: " + wh.url); } } catch (e) { /* 무시 */ }
  const ups = tgApi_("getUpdates");
  console.log("받은 업데이트: " + ups.length + "건");
  const chats = {};
  ups.forEach(u => { const m = u.message || u.channel_post || u.my_chat_member || {}; const c = m.chat; if (c) chats[c.id] = c; });
  const list = Object.values(chats);
  list.forEach(c => console.log(`방: ${c.title || c.username || c.first_name} (${c.type}) id=${c.id}`));
  const pick = list.filter(c => c.type === "group" || c.type === "supergroup").pop() || list.pop();
  if (pick) props.setProperty("TELEGRAM_CHAT_ID", String(pick.id));
  else if (!props.getProperty("TELEGRAM_CHAT_ID")) throw new Error("방을 찾지 못했습니다. 그룹방에서 /start@" + me.username + " 을 보낸 뒤 바로 다시 실행하세요.");
  console.log("알림 방 ID: " + props.getProperty("TELEGRAM_CHAT_ID"));
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === "dailyTelegramAlerts").forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("dailyTelegramAlerts").timeBased().everyDays(1).atHour(9).inTimezone("Asia/Seoul").create();
  console.log("트리거 설치: 매일 오전 9시 (주말은 건너뜀)");
  testTelegramAlerts();
}
// 지금 알림 목록을 그대로 보내 본다 (보낸 기록에 남기지 않음 → 평일 9시에 정상 발송)
function testTelegramAlerts() {
  const list = collectAlertsServer_();
  tgSend_("[테스트] Settlement 알림 " + list.length + "건\n\n" + (list.length ? tgFormat_(list) : "현재 알림이 없습니다."));
  console.log("테스트 발송: " + list.length + "건");
}
// 트리거: 평일 오전 9시, 아직 안 보낸 알림만
function dailyTelegramAlerts() {
  const tz = "Asia/Seoul", dow = Number(Utilities.formatDate(new Date(), tz, "u")); // 1=월 … 7=일
  if (dow >= 6) return;
  const props = PropertiesService.getScriptProperties();
  let sent = []; try { sent = JSON.parse(props.getProperty("TG_SENT") || "[]"); } catch (e) { sent = []; }
  const all = collectAlertsServer_(), fresh = all.filter(a => sent.indexOf(a.id) < 0);
  if (!fresh.length) return;
  tgSend_("Settlement 알림 " + fresh.length + "건\n\n" + tgFormat_(fresh));
  const now = all.map(a => a.id); // 지금 살아 있는 알림 + 새로 보낸 것만 남긴다 (속성 크기 제한)
  props.setProperty("TG_SENT", JSON.stringify(sent.filter(id => now.indexOf(id) >= 0).concat(fresh.map(a => a.id)).slice(-500)));
}

const tgFormat_ = list => list.map(a => a.lines.join("\n")).join("\n\n");
function collectAlertsServer_() {
  clearMemo_();
  const tz = "Asia/Seoul", today = Utilities.formatDate(new Date(), tz, "yyyy-MM-dd");
  const str = v => String(v == null ? "" : v).trim(), YMD = /^\d{4}-\d{2}-\d{2}$/;
  const days = (a, b) => Math.round((new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 86400000);
  const addM = (ymd, months, off) => { const p = ymd.split("-").map(Number), t = new Date(Date.UTC(p[0], p[1] - 1 + months, 1)); const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(p[2], last) + (off || 0)); return t.toISOString().slice(0, 10); };
  const mOff = (ym, n) => { const t = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(4)) - 1 + n; return Math.floor(t / 12) + String(t % 12 + 1).padStart(2, "0"); };
  const plants = getMaster_(), customers = getCustomers_(), act = monthlyActuals_();
  const groupOf = c => c ? (str(c["소비계약신청번호"]) || str(c["KPX신청번호"])) : "";
  const custKey = c => str(c["계약ID"]) || groupOf(c);
  const contractsOfApp = app => customers.filter(x => groupOf(x) === str(app) || (str(app) && str(x["KPX신청번호"]) === str(app)));
  const customerByKey = key => customers.filter(x => custKey(x) === str(key))[0] || null;
  const plantGroup = m => { if (!m) return ""; const k = str(m["계약ID"]), c = k ? customerByKey(k) : null; if (c) return groupOf(c); const s = str(m["KPX신청번호"]); if (!s) return ""; const b = customers.filter(x => groupOf(x) === s || str(x["KPX신청번호"]) === s)[0]; return b ? groupOf(b) : s; };
  const plantContract = n => { const m = plants[n]; if (!m) return ""; const k = str(m["계약ID"]); if (k && customerByKey(k)) return k; const l = contractsOfApp(plantGroup(m)); return l.length === 1 ? custKey(l[0]) : ""; };
  const names = Object.keys(plants);
  const out = [];

  // 연장통보 마감 · 계약 만료
  const check = (kind, name, rec) => {
    if (str(rec["계약상태"]) === "해지") return;
    const label = kind === "plant" ? "발전소" : "전기사용자", notice = str(rec["연장통보마감일"]), end = str(rec["계약해지일"]);
    if (YMD.test(notice)) { const d = days(today, notice); if (d >= 0 && d <= TG_NOTICE_DAYS) out.push({ id: `${label}|${name}|연장통보마감일|${notice}`, d, lines: [`[${label}] ${name}`, `연장통보 마감 임박 (${d === 0 ? "오늘" : "D-" + d})`, `마감일 : ${notice}`] }); }
    if (YMD.test(end) && days(today, end) <= 0) { const d = days(today, end); out.push({ id: `expire|${kind}|${name}|${end}`, d, lines: [`[${label}] ${name}`, `계약 만료${d < 0 ? ` (${-d}일 지남)` : " (오늘)"} · 연장 또는 해지를 선택하세요`, `만료일 : ${end}`] }); }
  };
  names.forEach(n => check("plant", n, plants[n]));
  customers.forEach(r => { const k = custKey(r); check("cust", `${r["수요기업명"]}${k && k !== str(r["수요기업명"]) ? " (" + k + ")" : ""}`, r); });

  // 진행 연차 종료 30일 이내 미달 위험
  const meetRate = v => { if (v === "" || v == null) return 1; const n = Number(v); return isFinite(n) && n >= 0 ? n / 100 : 1; };
  const hoursPerDay = v => { v = Number(v); return v > 24 ? v / 365 : v; };
  const perf = (kind, key, raw) => {
    const cap = Number(raw["계약용량"]) || 0; let g1 = Number(raw["연간보장공급량"]);
    if (!(g1 > 0)) { const hrs = (kind === "gen" ? (Number(raw["발전보장시간"]) || DEFAULT_GUARANTEE_HOURS) : hoursPerDay(raw["연간보장시간"])) * 365; g1 = cap > 0 && hrs > 0 ? cap * hrs : 0; }
    const start = str(raw["계약일자"]), end = str(raw["계약해지일"]);
    let years = Math.round(Number(raw["계약기간"]) || 0);
    if (!years && YMD.test(start) && YMD.test(end)) years = Math.max(1, Math.round(days(start, end) / 365.25));
    if (!YMD.test(start) || !(years > 0) || !(g1 > 0)) return;
    const decline = raw["연간효율감소"] === "" || raw["연간효율감소"] == null ? 0.5 : Number(raw["연간효율감소"]) || 0, meet = meetRate(raw["이행기준"]);
    let ps = [key], direct = [key], share = () => 1;
    if (kind === "cust") {
      const app = groupOf(raw);
      ps = names.filter(p => plantGroup(plants[p]) === app && (!plantContract(p) || plantContract(p) === key));
      direct = names.filter(p => plantContract(p) === key);
      const endOf = r => str(r["계약해지일"]) || (YMD.test(str(r["계약일자"])) && Number(r["계약기간"]) > 0 ? addM(str(r["계약일자"]), 12 * Math.round(Number(r["계약기간"])), -1) : "");
      const sibs = contractsOfApp(app).map(r => ({ key: custKey(r), cap: Number(r["계약용량"]) || 0, start: str(r["계약일자"]), end: endOf(r) }));
      if (sibs.length > 1) share = ym => { const ms = `${ym.slice(0, 4)}-${ym.slice(4)}-01`, me = `${ym.slice(0, 4)}-${ym.slice(4)}-31`; const a = sibs.filter(x => x.cap > 0 && (!x.start || x.start <= me) && (!x.end || x.end >= ms)); const tot = a.reduce((t, x) => t + x.cap, 0); return tot > 0 && a.some(x => x.key === key) ? cap / tot : 0; };
    }
    for (let i = 1; i <= years; i++) {
      const s = addM(start, 12 * (i - 1), 0), e = addM(start, 12 * i, -1);
      if (!(s <= today && e >= today)) continue;
      const remain = days(today, e); if (remain > TG_PERF_DAYS) return;
      const guar = g1 * Math.max(0, 1 - decline / 100 * (i - 1)), sm = start.slice(0, 4) + start.slice(5, 7), lo = mOff(sm, 12 * (i - 1)), hi = mOff(sm, 12 * i - 1);
      let actual = 0; const seen = {};
      ps.forEach(p => Object.keys(act[p] || {}).forEach(ym => { if (ym >= lo && ym <= hi) { actual += (Number(act[p][ym].total) || 0) * (direct.indexOf(p) >= 0 ? 1 : share(ym)); seen[ym] = 1; } }));
      if (actual >= guar * meet) return;
      const label = kind === "gen" ? "발전소" : "전기사용자", name = kind === "gen" ? key : str(raw["수요기업명"]);
      // 평균 발전시간 = 실적 ÷ 계약용량 ÷ 실적 있는 달의 날수 (화면 계약이행현황과 같은 기준), 보장 = 보장량 ÷ 계약용량 ÷ 연차 날수
      const dataDays = Object.keys(seen).reduce((t, ym) => t + new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(4)), 0)).getUTCDate(), 0);
      const hrs = cap > 0 && dataDays > 0 ? actual / cap / dataDays : null, gh = cap > 0 ? guar / cap / (days(s, e) + 1) : null;
      const hrsTxt = hrs == null ? "-" : hrs.toFixed(1) + "시간" + (gh ? ` (보장 ${gh.toFixed(1)}시간, ${hrs / gh >= 1 ? "정상" : hrs / gh >= 0.9 ? "경고" : "비정상"})` : "");
      out.push({ id: `perf|${kind}|${key}|${i}`, d: remain, lines: [`[${label}] ${name}`, `${i}년차 미달 위험 (D-${remain})`, `종료일 : ${e}`, `달성률 : ${Math.round((guar ? actual / guar : 0) * 100)}%`, `평균 발전시간 : ${hrsTxt}`] });
      return;
    }
  };
  customers.forEach(r => { const k = custKey(r); if (k) perf("cust", k, r); });
  names.forEach(n => perf("gen", n, plants[n]));
  return out.sort((a, b) => a.d - b.d);
}
