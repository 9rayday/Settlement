/* ============ 수요기업 정산 모듈 UI (가정산서 / 오차정산서) ============
 * 정산 > 전기사용자 페이지: 위쪽 업로드 카드(정산 구분 + KPX·사용량 업로드, upload.js 가 onKpxFile 호출) + 가정산서/오차정산서
 * 정산요율관리 > KPX 요율 관리(#tab4): js/kpxrates.js 발전소·전기사용자 등록은 js/registry.js
 * 계산은 js/engine.js, 파일 해석은 js/parsers.js. 여기서는 화면과 저장만 다룬다.
 */
const INVOICE_PREFIX = "200005"; // 수요기업 청구서 번호 접두 (발전사업자 정산서는 BUYER.invoicePrefix)

const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const won = n => (n == null || isNaN(n)) ? "-" : Math.round(n).toLocaleString() + " 원";
const kwhStr = n => (n == null || isNaN(n)) ? "-" : Math.round(n).toLocaleString() + " kWh";
const $ = id => document.getElementById(id);

const billState = { kpx: null, ami: null, amiName: "", result: null };

/* ---------- 요율 ----------
 * 기본값(Engine.DEFAULT_RATES) 위에 KPX 요율 관리의 버전(적용일자 <= 정산월 1일 중 최신) 값을 덮어쓴다 (js/kpxrates.js)
 */
function ratesFor(month) {
  const v = /^\d{6}$/.test(month) && typeof netVersionFor === "function" ? netVersionFor(`${month.slice(0, 4)}-${month.slice(4)}-01`) : null;
  const rates = Object.assign({}, Engine.DEFAULT_RATES, { month });
  return { rates: v ? applyNetVersion(rates, v) : rates, version: v };
}

/* ---------- 정산 구분 (업로드 카드 라디오: 가정산 / 오차정산) ---------- */
const MODE_LABEL = { provisional: "가정산", trueup: "오차정산" };
const custByApp = app => Registry.customerByApp(app);
const monthLabel = m => `${m.slice(0, 4)}.${m.slice(4)}`;
const monthKo = m => `${m.slice(0, 4)}년 ${Number(m.slice(4))}월`;
function prevYm(m) { let y = Number(m.slice(0, 4)), mo = Number(m.slice(4)) - 1; if (!mo) { y--; mo = 12; } return `${y}${String(mo).padStart(2, "0")}`; }
function nextYm(m) { let y = Number(m.slice(0, 4)), mo = Number(m.slice(4)) + 1; if (mo > 12) { y++; mo = 1; } return `${y}${String(mo).padStart(2, "0")}`; }

function getSettleMode() { const r = document.querySelector('input[name="settleMode"]:checked'); return r ? r.value : "provisional"; }

function updateModeHint() {}

// 가정산 파일로 오차정산을 계산하는 실수를 막기 위해, 구분을 바꾸면 수요기업 쪽 업로드를 비우고 다시 올리게 한다.
function onModeChange() {
  billState.kpx = null; billState.ami = null; billState.amiName = ""; billState.result = null;
  $("dataFile").value = ""; $("amiFile").value = "";
  $("kpxStatus").style.display = "none";
  $("amiStatus").textContent = "미선택"; $("amiStatus").className = "status warn";
  updateModeHint(); renderBillingBody();
}

/* ---------- 업로드 (업로드 카드에서 호출) ---------- */
function readFileAsText(file) {
  return file.arrayBuffer().then(buf => {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch (e) { return new TextDecoder("euc-kr").decode(buf); }
  });
}

async function onKpxFile(file) {
  const st = $("kpxStatus"); st.style.display = "inline-flex"; st.textContent = "수요기업: 읽는 중..."; st.className = "status warn";
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: null });
    const parsed = Parsers.parseKpxRows(rows);
    const apps = Object.keys(parsed.groups);
    if (!apps.length) throw new Error("신청번호/발전기명이 있는 행을 찾지 못했습니다. KPX 직접전력거래량 파일이 맞는지 확인하세요.");
    billState.kpx = parsed; billState.result = null;
    const unknown = apps.filter(a => !custByApp(a)).length;
    st.textContent = `수요기업 ${MODE_LABEL[getSettleMode()]}: 그룹(신청번호) ${apps.length}개` + (unknown ? ` · 미등록 ${unknown}개` : "");
    st.className = "status ok";
    renderBillingBody();
    // [그룹화]에서 이 그룹을 열어두었으면 업로드한 달의 집계로 갱신
    if (regState.openGroup && parsed.groups[regState.openGroup]) { regState.month = parsed.groups[regState.openGroup].month; renderGroupPage(); }
  } catch (e) { billState.kpx = null; st.textContent = "수요기업: " + e.message; st.className = "status bad"; renderBillingBody(); }
}

async function onAmiFile(file) {
  const st = $("amiStatus");
  try {
    const buf = await file.arrayBuffer(), b = new Uint8Array(buf.slice(0, 4));
    const isExcel = (b[0] === 0x50 && b[1] === 0x4B) || (b[0] === 0xD0 && b[1] === 0xCF && b[2] === 0x11 && b[3] === 0xE0); // .xlsx(zip) · 엑셀 .xls
    let ami;
    if (isExcel) { // 엑셀에서 값을 고쳐 통합 문서로 저장한 파일
      const wb = XLSX.read(buf, { type: "array", cellDates: true });
      ami = Parsers.parseAmiRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" }));
    } else ami = Parsers.parseAmiHtml(await readFileAsText(file));
    if (!ami.dates.length) throw new Error(ami.warnings[0] || "읽을 수 있는 데이터가 없습니다.");
    billState.ami = ami; billState.amiName = file.name; billState.result = null;
    st.textContent = `${file.name} — ${ami.dates.length}일 (${ami.dates[0]} ~ ${ami.dates[ami.dates.length - 1]})`; st.className = "status ok";
  } catch (e) { billState.ami = null; st.textContent = "오류: " + e.message; st.className = "status bad"; }
  renderBillingBody();
  if (typeof onAmiForGen === "function" && getSettleMode() !== "trueup") onAmiForGen(); // 발전사업자 집계도 사용량 기준으로 다시
}

/* ---------- 전기사용자 정산 화면 #tab5 (구분에 따라 가정산서 / 오차정산서) ---------- */
const fieldHtml = (label, inner) => `<div class="adj-item"><label class="adj-label">${label}</label>${inner}</div>`;
const numField = (label, id, val) => fieldHtml(label, `<input type="number" id="${id}" step="any" value="${val == null ? "" : val}">`);

// 라벨 앞 월 표시 자리: fill*Form 에서 정산월 기준으로 "(8월) " 처럼 채운다 (off 0 = 정산월, -1 = 전월)
const ML = off => `<span class="mlab" data-off="${off}"></span>`;
function setMonthLabels(month) {
  document.querySelectorAll(".mlab").forEach(el => { const t = Number(month.slice(0, 4)) * 12 + Number(month.slice(4)) - 1 + Number(el.dataset.off); el.textContent = `(${t % 12 + 1}월) `; });
}

// 정산서 표 라벨: 끝의 " (과세)" 같은 괄호는 다음 줄 작은 글씨로 (좁은 칸에서 어색하게 줄바꿈되지 않게)
const docLbl = l => String(l).replace(/ \(([^()<>]+)\)$/, "<small>($1)</small>");

function surchargeRowHtml(off) {
  return `<div class="row"><label>${ML(off)}확정 부가정산금 총액</label><input type="number" id="cs_total" style="width:130px"><label>과세 비율</label><input type="number" id="cs_ratio" step="any" style="width:90px"><button class="btn secondary" id="cs_split">분할</button></div>`;
}

function provisionalFormHtml() {
  return `<div class="card"><h2>전월 오차정산 반영</h2>
    <div id="csRowWrap">${surchargeRowHtml(-1)}</div>
    <div class="adj-grid">
      ${numField(ML(-1) + "확정 부가정산금 (과세)", "cs_taxable", 0)}${numField(ML(-1) + "확정 부가정산금 (비과세)", "cs_exempt", 0)}
      ${numField(ML(-1) + "차액 (과세)", "pd_taxable", 0)}${numField(ML(-1) + "차액 (비과세)", "pd_exempt", 0)}
      ${fieldHtml("청구일 (익월 N영업일 이내)", `<input type="number" id="cfg_send" min="1" max="31" step="1">`)}
      ${fieldHtml("검토일 (수령 후 N영업일 이내)", `<input type="number" id="cfg_review" min="1" max="31" step="1">`)}
      ${fieldHtml("납부기한 (매월 N일)", `<input type="number" id="cfg_pay" min="1" max="31" step="1">`)}
      ${fieldHtml("특이사항", `<input id="bill_note">`)}</div>
    <div class="bill-extra"><div class="bill-extra-head"><label>추가 항목</label><button type="button" class="btn secondary bx-add" id="bxAdd" title="추가">+</button></div><div id="bxRows"></div></div>
    <div class="row" style="margin-top:10px"><button class="btn accent" id="calcBtn">가정산서 계산</button><span id="cfgStatus" class="status warn" style="background:none"></span></div></div>`;
}

/* 청구일·검토일·납부일: 전기사용자(신청번호)별 billcfg:<신청번호> 에 저장 → 바꾸기 전까지 기본값.
 * 저장된 값이 없으면 전기사용자 등록 값(청구서송부기한·납부일), 그것도 없으면 8 / 2 / 27. */
function billCfg(app) {
  const s = Store.get(`billcfg:${app}`, null) || {}, c = Registry.customerByApp(app) || {};
  const pick = (a, b, d) => Number(a) > 0 ? Number(a) : (Number(b) > 0 ? Number(b) : d);
  return { sendDays: pick(s.sendDays, c.sendDays, 8), reviewDays: pick(s.reviewDays, null, 2), payDay: pick(s.payDay, c.payDay, 27) };
}
function dueDateFor(month, payDay) { // 정산월 다음 달 N일 (말일 넘으면 말일)
  const nm = nextYm(month), y = Number(nm.slice(0, 4)), m = Number(nm.slice(4)), last = new Date(y, m, 0).getDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(Math.min(payDay, last)).padStart(2, "0")}`;
}
function fillBillCfg(app, month) {
  const cfg = billCfg(app);
  setVal("cfg_send", cfg.sendDays); setVal("cfg_review", cfg.reviewDays); setVal("cfg_pay", cfg.payDay);
  const save = async () => {
    const v = { sendDays: Number($("cfg_send").value) || 8, reviewDays: Number($("cfg_review").value) || 2, payDay: Number($("cfg_pay").value) || 27 };
    const where = await Store.set(`billcfg:${app}`, v);
    if (where !== "denied") $("cfgStatus").textContent = "저장됨";
  };
  ["cfg_send", "cfg_review", "cfg_pay"].forEach(id => { $(id).onchange = save; });
}

function trueUpFormHtml() {
  return `<div class="card"><h2>비교 기준 가정산서</h2><div id="pvSource" class="hint" style="margin:0 0 8px"></div>
      <div class="adj-grid">${numField("공급량 (kWh)", "pv_supply")}${numField("전력량요금 (원)", "pv_energy")}${numField("송배전용 전기설비 이용요금 (원)", "pv_net")}${numField("거래수수료 (원)", "pv_fee")}</div></div>
    <div class="card"><h2>${ML(0)}초과발전량 REC</h2><div id="tuRecList"></div><span id="tuRecStatus" class="status warn" style="background:none;padding-left:0"></span></div>
    <div class="card"><h2>${ML(0)}확정 망이용요금 (한전 청구서, 발전소별)</h2>
      <div class="adj-grid" id="netConfGrid"></div></div>
    <div class="card"><h2>${ML(0)}확정 부가정산금 (다음 달 반영)</h2>
      ${surchargeRowHtml(0)}
      <div class="adj-grid">
        ${numField(ML(0) + "확정 부가정산금 (과세)", "cs_taxable", 0)}${numField(ML(0) + "확정 부가정산금 (비과세)", "cs_exempt", 0)}
        <input type="hidden" id="pd_taxable" value="0"><input type="hidden" id="pd_exempt" value="0">
        ${fieldHtml("특이사항", `<input id="tu_note">`)}</div></div>
    <div class="card"><h2>추가 정산분 (수기)</h2>
      <div class="adj-grid">
        ${fieldHtml("항목명", `<input id="ex_label" placeholder="예: 3월 추가 정산분">`)}${numField("추가 정산분 (과세)", "ex_taxable", 0)}${numField("추가 정산분 (비과세)", "ex_exempt", 0)}</div>
      <div class="row tu-btns"><button class="btn accent" id="calcBtn">오차정산 계산</button></div></div>`;
}

function renderBillingBody() {
  const host = $("billBody"); if (!host) return;
  const mode = getSettleMode(), trueUp = mode === "trueup";
  if (!billState.kpx) {
    host.innerHTML = `<div class="card"><h2>수요기업 ${MODE_LABEL[mode]}서</h2></div>`;
    return;
  }
  const apps = Object.keys(billState.kpx.groups);
  host.innerHTML = `
    <div class="card"><div class="row"><span class="mode-badge ${mode}">${MODE_LABEL[mode]}</span>
      <label>그룹(신청번호)</label><select id="groupSel" style="min-width:380px">${apps.map(a => {
        const g = billState.kpx.groups[a], c = custByApp(a);
        return `<option value="${esc(a)}">${esc(a)} — ${esc(c ? c.name : "미등록")} (${Object.keys(g.plants).length}개 발전소, ${monthLabel(g.month)})</option>`; }).join("")}</select>
      <span id="billMonthBadge" class="badge"></span></div>
      <div id="billFlow" class="bill-flow"></div></div>
    ${trueUp ? trueUpFormHtml() : provisionalFormHtml()}
    <div id="billResult"></div>
    <div class="row no-print" id="billActions" style="display:none; margin-top:10px"><button class="btn secondary" id="billXlsx">Excel 다운</button><button class="btn secondary" id="billPrint">인쇄 / PDF 저장</button>
      <button class="btn accent" id="billSave">${trueUp ? "오차정산서 발행 (다음 달 가정산서로 이월)" : "가정산서 발행 (저장)"}</button><span id="billSaveStatus" class="status warn" style="background:none"></span></div>`;
  $("groupSel").onchange = onGroupChange;
  $("cs_split").onclick = splitConfirmed;
  $("cs_total").oninput = $("cs_ratio").oninput = splitConfirmed;
  $("calcBtn").onclick = trueUp ? runTrueUp : runCalc;
  $("billXlsx").onclick = trueUp ? exportTrueUpExcel : exportBillExcel;
  $("billPrint").onclick = () => { if (!trueUp || renderTrueUpResult()) window.print(); }; // 오차정산은 입력값을 다시 읽어 문서 갱신 후 인쇄
  $("billSave").onclick = trueUp ? saveTrueUp : saveBill;
  onGroupChange();
}

function onGroupChange() {
  const app = $("groupSel").value; if (!app || !billState.kpx) return;
  const g = billState.kpx.groups[app];
  billState.result = null; $("billResult").innerHTML = ""; $("billActions").style.display = "none"; $("billSaveStatus").textContent = "";
  document.querySelectorAll("#billActions .drive-tag").forEach(t => t.remove()); // 다른 그룹의 드라이브 저장 표시 지움
  $("billMonthBadge").textContent = `정산월 ${monthLabel(g.month)}`;
  renderFlow(app, g.month);
  if (getSettleMode() === "trueup") fillTrueUpForm(app, g.month); else fillProvisionalForm(app, g.month);
}

const setVal = (id, v) => { $(id).value = v == null ? "" : v; };

/* ---------- 정산 진행 단계 ----------
 * 실무 순서: ① 가정산서 발행(bill:) → ② 전력대금 수령(bill.paidAt) → ③ 오차정산서 발행(carry:<다음달>) → ④ 다음 달 가정산서에 차액 반영(bill:<다음달>)
 */
const fmtDate = iso => iso ? String(iso).slice(0, 10) : "";
function flowSteps(app, month) {
  const bill = Store.get(`bill:${month}:${app}`, null), carry = Store.get(`carry:${nextYm(month)}:${app}`, null), next = Store.get(`bill:${nextYm(month)}:${app}`, null);
  return [
    { label: "가정산서 발행", done: !!bill, note: bill ? fmtDate(bill.savedAt) + (bill.grandTotal != null ? " · " + won(bill.grandTotal) : "") : "" },
    { label: "전력대금 수령", done: !!(bill && bill.paidAt), note: bill && bill.paidAt ? bill.paidAt + (bill.paidAmount != null ? " · " + won(bill.paidAmount) : "") : "" },
    { label: "오차정산서 발행", done: !!carry, note: carry ? fmtDate(carry.savedAt) + " · 차액 " + won((carry.prevDiff.taxable || 0) + (carry.prevDiff.exempt || 0)) : "" },
    { label: `${Number(nextYm(month).slice(4))}월 가정산서 반영`, done: !!next, note: next ? fmtDate(next.savedAt) : "" }
  ];
}
function renderFlow(app, month) {
  if (typeof renderDashboard === "function") renderDashboard(); // 정산 대시보드 갱신
  const host = $("billFlow"); if (!host) return;
  const steps = flowSteps(app, month), bill = Store.get(`bill:${month}:${app}`, null);
  host.innerHTML = steps.map((x, i) => `<span class="flow-step${x.done ? " done" : ""}"><b>${i + 1}</b> ${x.label}${x.note ? ` <small>${esc(x.note)}</small>` : ""}</span>`).join('<span class="flow-arrow">›</span>');
}

// 가정산: 전월 오차정산(carry:<이번달>:<신청번호>)이 있으면 그대로 채운다
function fillProvisionalForm(app, month) {
  setMonthLabels(month);
  const prevMonth = prevYm(month);
  const carry = Store.get(`carry:${month}:${app}`, null);
  if (carry) {
    setVal("cs_total", carry.confirmedTotal); setVal("cs_ratio", carry.taxableRatio);
    setVal("cs_taxable", carry.confirmed.taxable); setVal("cs_exempt", carry.confirmed.exempt);
    setVal("pd_taxable", carry.prevDiff.taxable); setVal("pd_exempt", carry.prevDiff.exempt);
  } else {
    setVal("cs_total", ""); ["cs_taxable", "cs_exempt", "pd_taxable", "pd_exempt"].forEach(id => setVal(id, 0));
    setVal("cs_ratio", ratesFor(prevMonth).rates.taxableRatio);
  }
  // 전월 오차정산서가 있으면 그 값을 자동으로 쓰고 칸을 숨김 (없을 때만 직접 입력)
  ["cs_taxable", "cs_exempt", "pd_taxable", "pd_exempt"].forEach(id => { $(id).readOnly = !!carry; $(id).closest(".adj-item").style.display = carry ? "none" : ""; });
  $("csRowWrap").style.display = carry ? "none" : "";
  fillBillCfg(app, month);
  const bill = Store.get(`bill:${month}:${app}`, null);
  const items = ((bill && bill.invFull && bill.invFull.extraItems) || []).slice();
  fillBillExtras(items); // 예전에 넣은 REC 줄(recKey)도 그대로 — 새 REC 청구는 오차정산서 "추가 정산분 (자동)"에서
}

/* ---------- 추가 항목 (수기, 과세): 항목 · 금액 · 비고 → 전월 차액 다음, 공급가액(전월 차액 반영 후)에 포함 ---------- */
const bxRowHtml = x => `<div class="bx-row"${x.recKey ? ` data-rec="${esc(x.recKey)}"` : ""}>
  <div class="adj-item"><label class="adj-label">항목</label><input class="bx-label" value="${esc(x.label || "")}"></div>
  <div class="adj-item"><label class="adj-label">원</label><input class="bx-amount" type="number" step="1" value="${x.amount == null || x.amount === "" ? "" : x.amount}"></div>
  <div class="adj-item"><label class="adj-label">비고</label><input class="bx-note" value="${esc(x.note || "")}"></div>
  <button type="button" class="btn secondary bx-del" title="삭제">×</button></div>`;
function fillBillExtras(items) {
  const host = $("bxRows"); if (!host) return;
  host.innerHTML = items.map(bxRowHtml).join("");
  bindBillExtras();
  $("bxAdd").onclick = () => { host.insertAdjacentHTML("beforeend", bxRowHtml({})); bindBillExtras(); };
}
function bindBillExtras() {
  const host = $("bxRows"); if (!host) return;
  host.querySelectorAll(".bx-del").forEach(b => b.onclick = () => {
    const row = b.closest(".bx-row"), k = row.dataset.rec;
    if (k) host.querySelectorAll(".bx-row").forEach(r => { if (r.dataset.rec === k) r.remove(); }); else row.remove(); // REC 정산은 금액·수수료 두 줄을 함께 뺀다
    bindBillExtras(); if (k && billState.recDraw) billState.recDraw();
  });
}
function readBillExtras() {
  return Array.from(document.querySelectorAll("#bxRows .bx-row")).map(r => ({ label: r.querySelector(".bx-label").value.trim(), amount: Math.round(Number(r.querySelector(".bx-amount").value) || 0), note: r.querySelector(".bx-note").value.trim(), recKey: r.dataset.rec || "" }))
    .filter(x => x.label || x.amount);
}
const billRecKeys = () => Array.from(new Set(Array.from(document.querySelectorAll("#bxRows .bx-row[data-rec]")).map(r => r.dataset.rec)));

/* ---------- 초과발전량 REC 청구 (오차정산서 "초과발전량 REC" 카드) ----------
 * 그룹을 고르면 그 달 REC 자동 정산(js/rec.js recAutoSettle) → 청구할 달을 체크 → [발행] 때 REC 관리에 청구 기록(tuMarkRec)
 *   전기사용자: 오차정산서 정정(B)에 "N월 REC 정산 · N월 REC 수수료" 과세 줄 → 차이가 다음 달 가정산서 전월 차액(과세)으로
 *   발전사업자: 따로 발전대금 화면 "추가 정산분 (자동)"에서 [REC 반영] (js/invoice.js genRecApply) */
const REC_NOTE = "초과발전량 REC 엑셀 파일 참조";
function tuRecItems() {
  return (billState.tuRecKeys || []).flatMap(k => { const s = Store.get(k, null); if (!s || !s.totals) return [];
    const per = recPer(s);
    return [{ label: `${per} REC 정산`, amount: s.totals.amount, note: REC_NOTE, recKey: "tu|" + k }].concat(s.fee ? [{ label: `${per} REC 수수료`, amount: s.fee, note: REC_NOTE, recKey: "tu|" + k }] : []); });
}
function renderTuRec(app, month) {
  const host = $("tuRecList"); if (!host || typeof recTrueUpCandidates !== "function") return;
  const cands = recTrueUpCandidates(app, month), keys = billState.tuRecKeys || [];
  const pend = recSettlements(app).filter(s => s.status === "pending" && s.to <= month);
  host.innerHTML = (pend.length ? `<div class="notice bad" style="margin-bottom:8px">${pend.map(s => `${monthLabel(s.from)}: ${(s.issues || []).map(esc).join(" / ")}`).join("<br>")}</div>` : "")
    + (cands.length ? cands.map(s => `<label class="tu-rec"><input type="checkbox" class="tu-rec-chk" value="${esc(s.key)}"${keys.includes(s.key) ? " checked" : ""}>
        <span>${recPer(s)} REC 정산 <b>${won(s.totals.amount)}</b></span><span>${recPer(s)} REC 수수료 <b>${won(s.fee || 0)}</b></span><span class="perf-sub">${s.totals.recQty} REC${s.from.slice(0, 4) !== month.slice(0, 4) ? " · " + s.from.slice(0, 4) + "년" : ""}</span></label>`).join("")
      : `<div class="perf-sub">초과발전량 REC 없음</div>`) + `<div id="tuRecTables">${tuRecTablesHtml(keys)}</div>`;
  host.querySelectorAll(".tu-rec-chk").forEach(i => i.onchange = () => { billState.tuRecKeys = Array.from(host.querySelectorAll(".tu-rec-chk:checked")).map(x => x.value); $("tuRecTables").innerHTML = tuRecTablesHtml(billState.tuRecKeys); });
}
// 체크한 달별 전기사용자 청구표 (발전소별 + 합계, 저장된 REC 정산 값)
function tuRecTablesHtml(keys) {
  const w = n => Math.round(n || 0).toLocaleString(), dec = n => n == null ? "-" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }), carry = u => u == null ? "-" : (u / 1e6).toFixed(3);
  return keys.map(k => { const s = Store.get(k, null); if (!s || !s.totals) return "";
    const ps = Object.values(s.plants || {}), vat = s.vat || { amount: 0, fee: 0 }, fee = s.fee || 0;
    return `<div class="table-wrap" style="margin-top:10px"><table class="grid rec-table"><tr><th>${recPer(s)} 발전소</th><th>REC 수량</th><th>매매단가 (원/REC)</th><th>매매금액 (원)</th><th>용역 수수료 (원)</th><th>이월 REC</th></tr>
      ${ps.map(p => `<tr><td>${esc(p.name)}</td><td class="num">${p.recQty}</td><td class="num">${p.recQty ? dec(p.recPrice) : "-"}</td><td class="num">${w(p.amount)}</td><td class="num">${w(p.fee || 0)}</td><td class="num">${carry(p.carryRecU)}</td></tr>`).join("")}
      <tr class="total"><td>합계</td><td class="num">${s.totals.recQty}</td><td></td><td class="num">${w(s.totals.amount)}</td><td class="num">${w(fee)}</td><td class="num">${carry(s.totals.carryRecU)}</td></tr></table></div>
      <div class="table-wrap" style="margin-top:6px"><table class="grid rec-table rec-bill-sum"><tr><th>청구 (전기사용자)</th><th>공급가액 (원)</th><th>부가세 (원)</th><th>계 (원)</th></tr>
      <tr><td>REC 매매금액</td><td class="num">${w(s.totals.amount)}</td><td class="num">${w(vat.amount)}</td><td class="num">${w(s.totals.amount + vat.amount)}</td></tr>
      <tr><td>REC 거래수수료</td><td class="num">${w(fee)}</td><td class="num">${w(vat.fee)}</td><td class="num">${w(fee + vat.fee)}</td></tr>
      <tr class="total"><td>합계</td><td class="num">${w(s.totals.amount + fee)}</td><td class="num">${w(vat.amount + vat.fee)}</td><td class="num"><b>${w(s.billTotal != null ? s.billTotal : s.totals.amount + fee + vat.amount + vat.fee)}</b></td></tr></table></div>`; }).join("");
}
// 오차정산서 발행 때: 체크한 REC 를 이 달 오차정산서 청구로 기록 (REC 관리 · 청구 현황), 체크 해제한 것은 기록 삭제
async function tuMarkRec(app, month, keys) {
  const marks = [];
  recTrueUpCandidates(app, month).forEach(s => {
    const cur = Store.get(s.key, null); if (!cur) return;
    if (keys.includes(s.key) && cur.tuIn !== month) marks.push([s.key, Object.assign({}, cur, { tuIn: month })]);
    if (!keys.includes(s.key) && cur.tuIn === month) { const c = Object.assign({}, cur); delete c.tuIn; marks.push([s.key, c]); }
  });
  if (marks.length && (await Store.setMany(marks)) === "denied") return;
  if ($("tuRecStatus") && marks.length) $("tuRecStatus").textContent = keys.length ? "REC 관리에 기록됨" : "REC 청구 해제";
}
// 오차정산서 계산 때: 그 달 초과발전량·REC 정산이 아직 없으면 만든다 (발행하면 확정 값으로 다시)
async function tuEnsureRec(R, force) {
  if (typeof recAutoSettle !== "function" || !billState.kpx || !billState.kpx.groups[R.app]) return;
  const cur = Store.get(recSetKey(R.app, R.month), null); // 계산 불가(가중치·단가 없음)였던 달은 다시 계산
  if (!force && Store.get(`recx:${R.month}:${R.app}`, null) && cur && cur.from && cur.status !== "pending") return;
  const byPlant = {};
  settleGroup(billState.kpx.groups[R.app], billState.ami, R.rates, (d, h, m) => {
    Object.keys(m.excess).forEach(p => { if (m.excess[p] > 0) (byPlant[p] || (byPlant[p] = [])).push([Number(d.date.slice(8)), h, m.excess[p]]); });
  });
  if ((await recSaveTrueUpExcess(R.app, R.month, byPlant)) === "denied") return;
  await recAutoSettle(R.app, R.month);
  if ($("groupSel") && $("groupSel").value === R.app) renderTuRec(R.app, R.month);
}

function splitConfirmed() {
  if ($("cs_total").value === "") return;
  const s = Engine.splitSurcharge(Number($("cs_total").value) || 0, { taxableRatio: Number($("cs_ratio").value) || 0 });
  $("cs_taxable").value = s.taxable; $("cs_exempt").value = s.exempt;
}

/* ---------- 계산 공통 ---------- */
function prepareGroup(err, warn) {
  if (!billState.kpx) throw new Error("위 업로드 카드에서 KPX 직접전력거래량 파일을 먼저 올리세요.");
  const app = $("groupSel").value, g = billState.kpx.groups[app];
  const customer = Registry.customerByApp(app, g.month);
  const nContracts = Registry.contractsOfApp(app).length;
  const priceSplits = Registry.priceSplits(app, g.month); // 그 달 유효 계약이 여러 건이면 전력량요금을 계약별 단가로
  if (priceSplits && priceSplits.some(x => !(x.unitPrice > 0))) err.push(`계약단가 없음: ${priceSplits.filter(x => !(x.unitPrice > 0)).map(x => x.id).join(", ")}`);
  if (!customer) err.push(`전기사용자 미등록: ${app}`);
  const unreg = Object.keys(g.plants).filter(p => { const i = Registry.plantInfo(p, app); return !i || !i.region; });
  if (unreg.length) err.push("발전소 미등록·지역 없음: " + unreg.join(", "));
  const { rates, version } = ratesFor(g.month);
  if (!version) warn.push(`KPX 요율 버전 없음 (${g.month}) — 기본값 적용`);
  const plants = {}; Object.keys(g.plants).forEach(p => {
    const i = Registry.plantInfo(p, app);
    plants[p] = i && i.region ? i : Object.assign({ distConnected: false, distLow: false }, i || {}, { region: "비수도권", tempRegion: true }); // 미리보기용 임시값
  });
  const S = settleGroup(g, billState.ami, rates);
  const days = S.days;
  if (S.usage.source === "ami") {
    if (S.usage.amiMissing.length) warn.push(`사용량 파일 누락 ${S.usage.amiMissing.length}일`);
    billState.ami.warnings.filter(w => /합계 불일치|96칸|미수신/.test(w)).forEach(w => warn.push(w));
  } else if (S.usage.amiIgnored) {
    warn.push("확정 파일의 전기사용량 적용 (사용량 파일은 가정산에만 씀)");
  } else if (S.usage.source === "none") {
    warn.push("사용량 없음 — 사용량 = 발전량으로 계산");
  }
  if (S.monthly && !g.hasPpa) warn.push("월간균등 정산 적용");
  if (S.kpxSupply > 0 && Math.abs(S.kpxSupply - S.match.totals.supplyHourly) > 1)
    warn.push(`공급량 차이: KPX ${kwhStr(S.kpxSupply)} / 계산 ${kwhStr(S.match.totals.supplyHourly)}`);
  // 정보가 부족하면 미리보기: 임시값(전기사용자 = 신청번호, 지역 비수도권, 단가 0원)으로 계산하고 저장은 막는다
  const preview = err.length > 0;
  const cust = customer ? Object.assign({}, customer) : { name: `(미등록) ${app}`, bizNo: "", address: "", manager: "", contact: "", demandRegion: "비수도권", unitPrice: 0, appNo: app, contractId: app };
  if (!cust.demandRegion) cust.demandRegion = "비수도권";
  if (!(cust.unitPrice >= 0)) cust.unitPrice = 0;
  return { app, g, customer: cust, rates, plants, days, match: S.match, loss: S.loss, monthly: S.monthly, priceSplits, preview };
}
const previewNotice = err => `<div class="notice bad"><b>미리보기 (저장 불가)</b><br>${err.map(esc).join("<br>")}</div>`;
// 단가가 비어 있는 계약은 0원으로 계산 (미리보기)
const safeSplits = sp => sp ? sp.map(x => Object.assign({}, x, { unitPrice: x.unitPrice > 0 ? x.unitPrice : 0 })) : sp;
/* ---------- 시간별 공통 산정 (발전사업자 정산·전기사용자 정산 공통, 가정산·오차정산 공통) ----------
 * K = KPX PPA발전량 (없으면 발전량, 정산 제외 시간은 0, 정산방식이 월간균등이면 월 균등값)
 * U = 고객 사용량 파일 → KPX 전기사용량(확정 파일) → 없으면 U = K (가정산 간주)
 * L = KPX 손실률(%) 컬럼 → 없으면 요율의 송전손실률
 * S = U > K×(1−L) ? K : U/(1−L), E = K − S (Engine.matchHour)
 * 월간균등: 발전량 전량 구매 → S = K, E = 0 (E-PPA 비용편익과 같은 규칙)
 */
function settleGroup(g, ami, rates, onHour) {
  const cust = Registry.customerByApp(g.app, g.month);
  const days = Parsers.buildDays(g, null);
  const monthly = /월간균등/.test(g.settleMethod || (cust && cust.settleMethod) || ""); // KPX 정산방식 컬럼 → 계약 정산방식
  if (monthly && !g.hasPpa) Engine.equalizeGen(days);
  const usage = Parsers.resolveUsage(days, ami);
  const loss = g.lossRate != null ? g.lossRate : rates.transLossRate;
  const match = Engine.matchMonth(days, Object.assign({}, rates, { transLossRate: loss }), onHour, { fullBuy: monthly });
  const kpxSupply = days.reduce((t, x) => t + Object.values(x.supply || {}).reduce((a, arr) => a + arr.reduce((p, q) => p + (q || 0), 0), 0), 0);
  return { days, match, usage, loss, monthly, kpxSupply };
}
const noticeHtml = (list, cls) => list.length ? `<div class="notice ${cls}">${list.map(esc).join("<br>")}</div>` : "";

/* ---------- 가정산 계산 ---------- */
function runCalc() {
  const out = $("billResult"); const warn = [], err = [];
  try {
    const P = prepareGroup(err, warn);
    const match = P.match;
    const ctx = {
      unitPrice: P.customer.unitPrice, priceSplits: safeSplits(Registry.priceSplits(P.app, P.g.month, match.supplyByPlant)), demandRegion: P.customer.demandRegion, demandGrid: P.customer.demandGrid, demandNode: P.customer.demandNode, plants: P.plants,
      confirmedSurcharge: { taxable: Number($("cs_taxable").value) || 0, exempt: Number($("cs_exempt").value) || 0 },
      prevDiff: { taxable: Number($("pd_taxable").value) || 0, exempt: Number($("pd_exempt").value) || 0 },
      penalty: typeof penaltyDueGroup === "function" ? penaltyDueGroup(P.app, P.g.month) : null,
      recItems: [], // REC 정산은 추가 항목 줄(recKey)로 들어간다
      extraItems: readBillExtras()
    };
    const carry = Store.get(`carry:${P.g.month}:${P.app}`, null);
    if (carry && (ctx.confirmedSurcharge.taxable !== carry.confirmed.taxable || ctx.confirmedSurcharge.exempt !== carry.confirmed.exempt
      || ctx.prevDiff.taxable !== carry.prevDiff.taxable || ctx.prevDiff.exempt !== carry.prevDiff.exempt))
      warn.push("전월 오차정산 값을 직접 수정함");
    const inv = Engine.invoice(match, ctx, P.rates);
    const days = { sendDays: Number($("cfg_send").value) || 8, reviewDays: Number($("cfg_review").value) || 2, payDay: Number($("cfg_pay").value) || 27 };
    billState.result = { mode: "provisional", preview: P.preview, app: P.app, month: P.g.month, customer: Object.assign({}, P.customer, days), rates: P.rates, match, inv, ctx, loss: P.loss, days: P.days, monthly: P.monthly, note: $("bill_note").value.trim(), dueDate: dueDateFor(P.g.month, days.payDay) };
    out.innerHTML = (P.preview ? previewNotice(err) : "") + noticeHtml(warn, "warn") + invoiceHtml(billState.result);
    fitDocs(out);
    $("billActions").style.display = "flex";
    $("billSave").disabled = !!P.preview; // 미리보기는 저장 불가
  } catch (e) { out.innerHTML = `<div class="notice bad">계산 오류: ${esc(e.message)}</div>`; }
}

// 정산서 공통 (실무 엑셀 양식: 한 페이지 A4 — 로고 · 제목 · 고객정보 · 거래내역 · 청구내역 · 청구정보 · 서명)
// A4 한 장 맞춤: 넘치면 글자 크기(--dfs)를 0.25px씩 줄이고(11px → 최소 7.5px), 남으면 행 간격(--dpad)을 늘려 고르게 채운다
function fitDocs(root) {
  (root || document).querySelectorAll(".doc.bill").forEach(doc => {
    if (!doc.offsetWidth) return; // 화면에 안 보이면 건너뜀
    const a4 = doc.offsetWidth * 297 / 210, set = (k, v) => doc.style.setProperty(k, v);
    const natural = () => { doc.style.minHeight = "0"; const h = doc.offsetHeight; doc.style.minHeight = ""; return h; };
    const prev = doc.classList.contains("page2") && doc.previousElementSibling && doc.previousElementSibling.style.getPropertyValue("--dfs");
    let fs = prev ? parseFloat(prev) : 11, pad = 0.26; set("--dfs", fs + "px"); set("--dpad", pad); // 같은 청구서 2쪽은 1쪽 글자 크기로
    while (natural() > a4 + 1 && fs > 7.5) { fs -= 0.25; set("--dfs", fs + "px"); }
    while (pad < 0.55 && natural() < a4 - 40) { pad += 0.03; set("--dpad", pad); }
    if (natural() > a4 + 1) set("--dpad", Math.max(0.26, pad - 0.03));
  });
}
const DOC_COLS = `<colgroup><col style="width:7%"><col style="width:19%"><col><col><col style="width:19%"><col><col></colgroup>`;
const kwh2 = n => (n == null || isNaN(n)) ? "-" : (Math.abs(n) < 0.005 ? 0 : Number(n)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " kWh";
const kwh3 = n => (n == null || isNaN(n)) ? "-" : (Math.abs(n) < 0.0005 ? 0 : Number(n)).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + " kWh";
const pctStr = x => (x == null || isNaN(x)) ? "-" : +(x * 100).toFixed(4) + "%";
const TYPE_MARK = "①②③④⑤⑥⑦⑧";
const invPrefix = c => (c && c.invoicePrefix) || INVOICE_PREFIX;
const docNo = (R, n) => `${invPrefix(R.customer)}-${R.month}-${n}`;
const ymdKo = ymd => { const d = String(ymd || "").replace(/[^0-9]/g, ""); return d.length >= 8 ? `${d.slice(0, 4)}년 ${d.slice(4, 6)}월 ${d.slice(6, 8)}일` : "-"; };
const lastDay = m => new Date(Number(m.slice(0, 4)), Number(m.slice(4)), 0).getDate();

function docHead(title, R, no) {
  return `<div class="doc-header bill-head"><img src="assets/logo.jpg" alt="한화 신한 테라와트아워" class="doc-logo">
      <div class="bill-title"><h1 class="title">${title}</h1><div class="month">(${R.month.slice(0, 4)}년 ${R.month.slice(4)}월 거래분)</div></div>
      <div class="bill-no">${no ? `${title.includes("오차") ? "오차 정산서" : "청구서"} 번호<br><b class="nw">${esc(no)}</b>` : ""}</div></div>`;
}
const docField = (label, val, span) => `<td class="label">${label}</td><td colspan="${span || 2}">${val}</td>`;
function customerInfoTable(c) {
  return `<table class="doc-table">${DOC_COLS}
      <tr><th class="section" rowspan="3">고객<br>정보</th>${docField("사업자명 (대표자명)", esc(c.name) + (c.ceo ? `<br>(${esc(c.ceo)})` : ""))}${docField("사업자등록번호", esc(c.bizNo || "-"))}</tr>
      <tr>${docField("전기사용장소", esc(c.address || "-"), 5)}</tr>
      <tr>${docField("담당자", esc(c.manager || "-"))}${docField("연락처", esc(c.contact || "-") + (c.email ? `<br>${esc(c.email)}` : ""))}</tr></table>`;
}
// 거래내역 요약 (청구서)
function tradeSummaryTable(T, loss, note) {
  const ds = T.deficitSimple, dl = T.deficitLoss;
  return `<table class="doc-table">${DOC_COLS}
      <tr><th class="section" rowspan="5">거래<br>내역</th>${docField("전기사용량 계", kwh2(T.usage))}${docField("발전량 계", kwh2(T.gen))}</tr>
      <tr>${docField("전력손실률", pctStr(loss))}${docField("공급량 계", kwh2(T.supply))}</tr>
      <tr>${docField("초과발전량 계", kwh2(T.excess))}${docField("부족전력량(단순) 계", kwh2(ds))}</tr>
      <tr>${docField("부족전력량(전력손실률) 계", kwh2(dl))}${docField("부족전력량 계", kwh2(ds + dl))}</tr>
      <tr>${docField("특이사항", esc(note || ""), 5)}</tr></table>`;
}
// 부하구분별 (청구서 2쪽)
function usageTable(match, title) {
  const loads = ["경부하", "중간부하", "최대부하"];
  const cell = b => `<td class="num">${kwh2(b.usage)}</td><td class="num">${kwh2(b.supply)}</td><td class="num">${kwh2(b.deficitSimple)}</td><td class="num">${kwh2(b.deficitLoss)}</td><td class="num">${kwh2(b.deficitSimple + b.deficitLoss)}</td>`;
  return `<table class="doc-table">${DOC_COLS}
      <tr><th class="section" rowspan="5">${title}</th><td class="label">구분</td><td class="label">전기사용량</td><td class="label">공급량</td><td class="label">부족전력량(단순)</td><td class="label">부족전력량(전력손실률)</td><td class="label">부족전력량 계</td></tr>
      ${loads.map(l => `<tr><td class="label">${l}</td>${cell(match.byLoad[l] || { usage: 0, supply: 0, deficitSimple: 0, deficitLoss: 0 })}</tr>`).join("")}
      <tr class="total"><td class="label">계</td>${cell(match.totals)}</tr></table>`;
}
function buyerTable(R, no) {
  const c = R.customer;
  return `<table class="doc-table">${DOC_COLS}
      <tr><th class="section" rowspan="4">청구<br>정보</th>${docField("사업자명 (대표자명)", esc(BUYER.bizName).replace(" (", "<br>("))}${docField("사업자등록번호", esc(BUYER.bizRegNo))}</tr>
      <tr>${docField("주소", esc(BUYER.address).replace(/\n/g, "<br>"))}${docField("계좌번호", esc((c && c.payAccount) || BUYER.account || "-"))}</tr>
      <tr>${docField("담당자", esc(BUYER.manager))}${docField("연락처", esc(BUYER.contact).replace(" / ", "<br>"))}</tr>
      <tr>${docField(no.label, esc(no.value))}${docField("납부기한", R.dueDate ? ymdKo(R.dueDate) : "-")}</tr></table>`;
}
function docSignature(R, what, c) {
  return `<div class="doc-date">${ymdKo(R.docDate || todayYmd())}</div>
    <div class="doc-signature">
      <div class="sign-block"><div class="sign-label">위와 같이 ${monthKo(R.month)} 직접PPA 전력거래대금 ${what}을 확인합니다.</div><div class="sign-role">전기사용자</div><div class="sign-name">${esc(c.name)}</div></div>
      <div class="sign-block"><div class="sign-label">위와 같이 ${monthKo(R.month)} 직접PPA 전력거래대금 ${what}을 제출합니다.</div><div class="sign-role">재생에너지전기공급사업자</div><div class="sign-name">${esc(BUYER.bizNameLegal)}</div></div>
    </div>`;
}

/* ---------- 가정산 청구서 ---------- */
const BILL_COLS = `<colgroup><col style="width:3.5%"><col style="width:3.5%"><col style="width:15%"><col style="width:15%"><col style="width:17%"><col></colgroup>`;
function invoiceHtml(R) {
  const { inv, match, customer: c, rates, ctx } = R;
  const prevM = Number(prevYm(R.month).slice(4)), curM = Number(R.month.slice(4));
  const plantsN = Object.keys(inv.netByPlant);
  // 행: 항목(2칸) | 금액 | 산출근거
  const row = (l, a, basis, cls) => `<tr${cls ? ` class="${cls}"` : ""}><td class="label" colspan="2">${docLbl(l)}</td><td class="num">${a}</td><td class="basis">${basis || ""}</td></tr>`;
  const sub = (l, a, basis, cls) => `<td class="label${cls ? " " + cls : ""}">${docLbl(l)}</td><td class="num">${a}</td><td class="basis">${basis || ""}</td>`;
  // 계약이 여러 건이어도 단가가 같으면 한 줄 (다를 때만 계약별)
  const prices = Array.from(new Set(inv.energyParts.map(x => x.unitPrice)));
  const energyBasis = prices.length > 1
    ? inv.energyParts.map(x => `${esc(x.id)} ${kwh2(x.kwh)} × ${x.unitPrice} 원/kWh`).join("<br>")
    : `공급량 계 × ${prices.length ? prices[0] : ctx.unitPrice} 원/kWh`;
  const tempPlants = plantsN.filter(p => ctx.plants[p] && ctx.plants[p].tempRegion); // 지역 미등록 발전소 (상세는 부대비용 보관함)
  const taxRows = [
    row("전력량요금", won(inv.energy), energyBasis),
    `<tr><td class="label" rowspan="2">송배전용<br>전기설비<br>이용요금<br>(망이용요금)</td>${sub("기본요금", "0 원", "0.00 kW (미적용)")}</tr>`,
    `<tr>${sub("사용요금", won(inv.netTotal), `발전소 ${plantsN.length}곳 합계${tempPlants.length ? ' <b class="warn-t">※ 지역 미등록 발전소 임시 비수도권 적용</b>' : ""}`)}</tr>`,
    row("거래수수료", won(inv.fee), `공급량 계 × ${rates.tradeFee} 원/kWh`),
    ...(inv.recTotal ? [row("REC 대금", won(inv.recTotal), inv.recItems.map(x => `${esc(x.label)} 발생 ${x.qty} REC`).join(", "))] : []),
    ...(inv.recFee ? [row("REC 용역 수수료", won(inv.recFee), inv.recItems.filter(x => x.fee).map(x => `${esc(x.label)} 정산 ${(x.mwhU / 1e6).toLocaleString(undefined, { maximumFractionDigits: 3 })} MWh`).join(", "))] : []),
    row(`${prevM}월 확정 부가정산금 (과세)`, won(inv.confirmedSurcharge.taxable), `${prevM}월 직접PPA 전력거래대금 오차 정산서`),
    row("공급가액 (전월 차액 반영 전)", won(inv.supplyBefore), "전력량요금 + 망이용요금 + 거래수수료" + (inv.recTotal ? " + REC 대금" : "") + (inv.recFee ? " + REC 용역 수수료" : "") + " + 확정 부가정산금 (과세)", "total"),
    row("전월 차액 (과세)", won(inv.prevDiff.taxable), `${prevM}월 직접PPA 전력거래대금 오차 정산서`),
    ...(inv.extraItems || []).map(x => row(esc(x.label), won(x.amount), esc(x.note))),
    row("공급가액 (전월 차액 반영 후)", won(inv.supplyAfter), "공급가액 (전월 차액 반영 전) + 전월 차액 (과세)" + ((inv.extraItems || []).length ? " + " + inv.extraItems.map(x => esc(x.label)).join(" + ") : ""), "total"),
    row("부가가치세", won(inv.vatTotal), "공급가액 (전월 차액 반영 후) × 10%"),
    row("세금계산서 계", won(inv.taxInvoice), "공급가액 (전월 차액 반영 후) + 부가가치세", "total")
  ];
  const exRows = [
    row(`${prevM}월 확정 부가정산금 (비과세)`, won(inv.confirmedSurcharge.exempt), `${prevM}월 직접PPA 전력거래대금 오차 정산서`),
    row(`${curM}월 예상 부가정산금`, `<span class="nw">(${won(inv.expectedSurcharge)} 예상)</span>`, `공급량 계 × ${rates.surcharge} 원/kWh, 익월 확정 후 청구`),
    row("전력산업기반기금 (비과세)", won(inv.fund), `( 전력량요금 + 망이용요금 + 거래수수료 + ${curM}월 예상 부가정산금 ) × ${+(rates.fundRate * 100).toFixed(2)}%`),
    row("전월 차액 (비과세)", won(inv.prevDiff.exempt), `${prevM}월 직접PPA 전력거래대금 오차 정산서`)
  ].concat(inv.penalty ? [row("위약금 차감", won(-inv.penalty), `연간보장공급량 ${esc(inv.penaltyLabel)}`)] : [])
   .concat([row("청구서 계", won(inv.exemptSubtotal), `${prevM}월 확정 부가정산금 (비과세) + 전력산업기반기금 + 전월 차액 (비과세)` + (inv.penalty ? " − 위약금" : ""), "total")]);
  const nTax = (taxRows.join("").match(/<tr/g) || []).length, nEx = exRows.length;
  const no = docNo(R, "0001");
  return `<div class="doc bill">
    ${docHead("직접PPA 전력거래대금 청구서", R, "")}
    ${customerInfoTable(c)}
    ${tradeSummaryTable(match.totals, R.loss, R.note)}
    <table class="doc-table bill-table">${BILL_COLS}
      <tr><th class="section" colspan="4">구분</th><th class="section">금액</th><th class="section">산출근거</th></tr>
      <tr><th class="section" rowspan="${nTax + nEx}">청<br>구<br>내<br>역</th><th class="section sub" rowspan="${nTax}">세<br>금<br>계<br>산<br>서</th>${taxRows[0].replace(/^<tr[^>]*>/, "")}
      ${taxRows.slice(1).join("")}
      <tr><th class="section sub" rowspan="${nEx}">청<br>구<br>서</th>${exRows[0].replace(/^<tr[^>]*>/, "")}
      ${exRows.slice(1).join("")}
      <tr class="pay"><th class="section" colspan="4">당월 청구 계</th><td class="num">${won(inv.grandTotal)}</td><td></td></tr></table>
    ${buyerTable(R, { label: "청구서 번호", value: no })}
    ${docSignature(R, "가정산", c)}
  </div>
  ${invoicePage2(R)}`;
}


// 가정산 스냅샷: 오차정산 때 비교 기준이 된다 (bill:YYYYMM:신청번호)
async function saveBill() {
  const R = billState.result; if (!R || R.mode !== "provisional" || R.preview) return; // 미리보기는 저장하지 않음
  const key = `bill:${R.month}:${R.app}`;
  const old = Store.get(key, null);
  if (old && !confirm(`${monthLabel(R.month)} ${R.customer.name} 가정산서가 이미 발행되어 있습니다${old.paidAt ? " (대금 수령 " + old.paidAt + ")" : ""}. 덮어쓸까요?\n(오차정산은 이 가정산서와 비교합니다)`)) return;
  const where = await Store.set(key, billRecord(R, old));
  if (where === "remote" && typeof Drive !== "undefined") Drive.saveCust(R, "bill", "billSaveStatus"); // 구글 드라이브 자동 저장 (js/drive.js)
  // REC 정산에 청구한 달 표시 (빠진 것은 해제)
  const now = billedRecKeys(R.inv), before = (old && old.recBilled) || [];
  const marks = []; // 서버 왕복 한 번에 저장
  before.filter(k => !now.includes(k)).forEach(k => { const s = Store.get(k, null); if (s && s.billedIn === R.month) { delete s.billedIn; marks.push([k, s]); } });
  now.forEach(k => { const s = Store.get(k, null); if (s && s.billedIn !== R.month) marks.push([k, Object.assign(s, { billedIn: R.month })]); });
  if (marks.length) await Store.setMany(marks);
  $("billSaveStatus").textContent = (where === "remote" ? "발행 완료 (구글시트)" : "이 브라우저에만 저장됨") + "";
  renderFlow(R.app, R.month);
}

// 가정산서 기록 (bill:YYYYMM:신청번호). 정산서 보관함에서 고칠 때도 같은 형식으로 저장
// 가정산서에 넣은 REC 정산 키 (예전 REC 대금 줄 + 추가 항목 줄)
const billedRecKeys = inv => Array.from(new Set((inv.recItems || []).map(x => x.key).concat((inv.extraItems || []).filter(x => x.recKey).map(x => x.recKey))));
function billRecord(R, old) {
  const inv = R.inv, netByPlant = {}, supplyByPlant = {};
  Object.keys(inv.netByPlant).forEach(p => { netByPlant[p] = inv.netByPlant[p].fee; supplyByPlant[p] = inv.netByPlant[p].supplyRounded; });
  const T = R.match.totals;
  return Object.assign({
    supplyTotal: inv.supplyTotal, supply: inv.supplyTotal, energy: inv.energy, netTotal: inv.netTotal, netByPlant, supplyByPlant, fee: inv.fee,
    usage: T.usage, gen: T.gen, excess: T.excess, deficit: T.deficitSimple + T.deficitLoss,
    confirmedSurcharge: inv.confirmedSurcharge, prevDiff: inv.prevDiff,
    expectedSurcharge: inv.expectedSurcharge, fund: inv.fund, taxInvoice: inv.taxInvoice, grandTotal: inv.grandTotal,
    unitPrice: R.ctx.unitPrice, customerName: R.customer.name, dueDate: R.dueDate || "", note: R.note || "",
    invFull: R.inv, totals: R.match.totals, loss: R.loss, recBilled: billedRecKeys(R.inv), savedAt: new Date().toISOString(),
    docDate: R.docDate || todayYmd(), snap: archSnap(R)
  }, old && old.paidAt ? { paidAt: old.paidAt, paidAmount: old.paidAmount } : {}, old && old.editedAt ? { editedAt: old.editedAt } : {});
}

/* ---------- 엑셀 내려받기 (가정산서·오차정산서 공통) ----------
 * 탭1 정산서: 화면 정산서 표를 같은 행·열 배치로 (병합 칸 유지, 숫자는 숫자 셀)
 * 탭2 직접전력거래량: 일자 × 시간 × 발전소 발전량·공급량·초과발전량 (정산서 계산과 같은 매칭)
 * 탭3 전기사용량: 일자 × 1~24시 사용량 + 값 출처 (확정 파일 / 사용량 파일 / 발전량으로 채움)
 * 서식(테두리·색)은 넣지 않는다 (SheetJS 무료판). 탭2·3 은 계산 직후에만 (보관함에는 시간별 원자료가 없음)
 */
const XL_NUM = /^[+\-−]?[\d,]+(\.\d+)?$/;
function xlCell(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const bare = t.replace(/\s*(원|kWh|원\/kWh)$/, "").replace(/^([+\-−])\s+/, "$1");
  if (XL_NUM.test(bare)) {
    const v = Number(bare.replace(/,/g, "").replace("−", "-"));
    const dec = (bare.split(".")[1] || "").length;
    return { t: "n", v, z: dec ? "#,##0." + "0".repeat(dec) : "#,##0" };
  }
  return t === "" ? null : { t: "s", v: t };
}
// 정산서 화면(.doc)을 시트 칸으로: 표는 rowspan/colspan 그대로 병합, 표 밖 글(제목·날짜·서명)은 한 줄씩
function docToSheet(root) {
  const rows = [], merges = []; let width = 1;
  const textRow = el => { const t = (el.innerText || el.textContent || "").replace(/\s*\n\s*/g, " ").trim(); if (t) rows.push([{ t: "s", v: t }]); };
  const table = tb => {
    const base = rows.length, taken = {};
    Array.from(tb.rows).forEach((tr, ri) => {
      const r = base + ri; rows[r] = rows[r] || []; let c = 0;
      Array.from(tr.cells).forEach(td => {
        while (taken[r + ":" + c]) c++;
        const rs = td.rowSpan || 1, cs = td.colSpan || 1;
        rows[r][c] = td.querySelector("svg") ? { t: "s", v: "(그래프 생략)" } : xlCell(td.innerText || td.textContent);
        for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) taken[(r + i) + ":" + (c + j)] = true;
        if (rs > 1 || cs > 1) merges.push({ s: { r, c }, e: { r: r + rs - 1, c: c + cs - 1 } });
        c += cs; width = Math.max(width, c);
      });
    });
    for (let r = base; r < base + tb.rows.length; r++) rows[r] = rows[r] || [];
    rows.push([]);
  };
  const walk = el => Array.from(el.children).forEach(ch => {
    if (ch.tagName === "TABLE") table(ch);
    else if (ch.querySelector("table")) walk(ch);
    else if (!/^(IMG|SVG|STYLE|SCRIPT)$/.test(ch.tagName)) textRow(ch);
  });
  root.querySelectorAll(".doc").forEach((d, i) => { if (i) rows.push([], []); walk(d); });
  const ws = {};
  rows.forEach((r, ri) => (r || []).forEach((cell, ci) => { if (cell) ws[XLSX.utils.encode_cell({ r: ri, c: ci })] = cell; }));
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(rows.length - 1, 0), c: width - 1 } });
  ws["!merges"] = merges;
  ws["!cols"] = Array.from({ length: width }, (_, i) => ({ wch: i === 0 ? 10 : 22 }));
  return ws;
}
// 탭2: 정산서와 같은 매칭을 시간마다 다시 돌려 발전소별 값을 적는다
function tradeSheet(R) {
  const days = R.days || [], plants = days.length ? Object.keys(days[0].gen) : [];
  const head = ["날짜", "시간", "부하구분", "전기사용량", "발전량 계", "공급량 계", "초과발전량 계", "부족전력량(단순)", "부족전력량(손실률)"];
  plants.forEach(p => head.push(p + " 발전량", p + " 공급량", p + " 초과발전량"));
  const aoa = [head], sum = new Array(head.length).fill(0);
  Engine.matchMonth(days, { transLossRate: R.loss }, (d, h, m) => {
    const row = [d.date, h + 1, d.load[h], m.usage, m.genTotal, m.supplyTotal, m.excessTotal, m.deficitSimple, m.deficitLoss];
    plants.forEach(p => row.push(d.gen[p][h] || 0, m.supply[p] || 0, m.excess[p] || 0));
    row.forEach((v, i) => { if (i >= 3) { row[i] = Math.round((v || 0) * 1000) / 1000; sum[i] += row[i]; } }); // 부동소수 찌꺼기 제거
    aoa.push(row);
  }, { fullBuy: !!R.monthly });
  aoa.push(["합계", "", ""].concat(sum.slice(3).map(v => Math.round(v * 1000) / 1000)));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) for (let c = 3; c <= range.e.c; c++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && cell.t === "n") cell.z = "#,##0.000"; }
  ws["!cols"] = head.map((h, i) => ({ wch: i < 3 ? 11 : Math.min(28, Math.max(12, h.length + 4)) }));
  ws["!freeze"] = { xSplit: 3, ySplit: 1 }; ws["!views"] = [{ state: "frozen", xSplit: 3, ySplit: 1 }];
  return ws;
}
// 탭3: 정산에 쓴 시간별 전기사용량과 출처
function usageSheet(R) {
  const days = R.days || [], ami = billState.ami;
  const kpxOk = days.some(d => (d.kpxUsage || []).some(v => v > 0));
  const head = ["날짜"].concat(Array.from({ length: 24 }, (_, h) => (h + 1) + "시"), ["합계", "출처"]);
  const aoa = [head], col = new Array(25).fill(0);
  days.forEach(d => {
    const a = ami && ami.usage ? ami.usage[d.date] : null, filled = [];
    let src = kpxOk ? "확정 파일" : a ? "사용량 파일" : "발전량으로 채움";
    const vals = Array.from({ length: 24 }, (_, h) => {
      const fromK = kpxOk && d.kpxUsage && d.kpxUsage[h] != null, fromA = a && a[h] != null;
      if (!fromK && !fromA) filled.push(h + 1);
      const v = d.usage ? d.usage[h] : null; // 비어 있으면 정산과 같게 그 시간 발전량 (Engine.matchHour)
      return Math.round((v == null ? Object.values(d.gen).reduce((t, arr) => t + (arr[h] || 0), 0) : v) * 1000) / 1000;
    });
    const tot = Math.round(vals.reduce((x, y) => x + y, 0) * 1000) / 1000;
    vals.forEach((v, h) => { col[h] += v; }); col[24] += tot;
    if (filled.length && filled.length < 24) src += ` · 발전량으로 채움 ${filled.join(",")}시`;
    else if (filled.length === 24) src = "발전량으로 채움 (하루 전체)";
    aoa.push([d.date].concat(vals, [tot, src]));
  });
  aoa.push(["합계"].concat(col.map(v => Math.round(v * 1000) / 1000), [""]));
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const range = XLSX.utils.decode_range(ws["!ref"]);
  for (let r = 1; r <= range.e.r; r++) for (let c = 1; c <= 25; c++) { const cell = ws[XLSX.utils.encode_cell({ r, c })]; if (cell && cell.t === "n") cell.z = "#,##0.00"; }
  ws["!cols"] = [{ wch: 11 }].concat(Array.from({ length: 24 }, () => ({ wch: 10 })), [{ wch: 13 }, { wch: 40 }]);
  ws["!views"] = [{ state: "frozen", xSplit: 1, ySplit: 1 }];
  return ws;
}
function exportDocExcel(title) {
  const R = billState.result; if (!R) return;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, docToSheet($("billResult")), title);
  if (R.days && R.days.length) {
    XLSX.utils.book_append_sheet(wb, tradeSheet(R), "직접전력거래량");
    XLSX.utils.book_append_sheet(wb, usageSheet(R), "전기사용량");
  }
  XLSX.writeFile(wb, `${title}_${R.customer.name}_${R.month}.xlsx`);
}
function exportBillExcel() { exportDocExcel("청구서"); }

/* ---------- 오차정산 ----------
 * 같은 달을 KPX 확정 파일로 다시 계산해 저장된 가정산(bill:)과 전력량요금·망이용요금·거래수수료를 비교한다.
 * 확정 부가정산금(과세/비과세)과 차액(과세/비과세)을 carry:<다음달>:<신청번호> 로 저장 → 다음 달 가정산서에 자동으로 들어간다.
 * 시스템 밖(엑셀)에서 만든 가정산은 비교 기준 값을 직접 입력한다.
 */
function fillTrueUpForm(app, month) {
  setMonthLabels(month);
  const bill = Store.get(`bill:${month}:${app}`, null);
  const hasBill = !!(bill && bill.energy != null);
  const saved = Store.get(`carry:${nextYm(month)}:${app}`, null);
  const prov = hasBill ? bill : (saved && saved.provisional) || {};
  setVal("pv_supply", prov.supplyTotal); setVal("pv_energy", prov.energy); setVal("pv_net", prov.netTotal); setVal("pv_fee", prov.fee);
  ["pv_supply", "pv_energy", "pv_net", "pv_fee"].forEach(id => { $(id).readOnly = hasBill; });
  // 발전소별 확정 망이용요금 입력 (저장된 오차정산이 있으면 그 값)
  const plantsN = Object.keys(billState.kpx.groups[app].plants), netSaved = (saved && saved.netConfirmed) || {};
  $("netConfGrid").innerHTML = plantsN.map((p, i) => fieldHtml(esc(p), `<input type="number" id="nc_${i}" data-plant="${esc(p)}" step="1" placeholder="계산값" value="${netSaved[p] == null ? "" : netSaved[p]}">`)).join("");
  $("netConfGrid").querySelectorAll("input").forEach(el => { el.onchange = () => { if (billState.result && billState.result.mode === "trueup") runTrueUp(); }; });
  $("pvSource").innerHTML = hasBill
    ? `${monthLabel(month)} 발행 가정산서 (${fmtDate(bill.savedAt)}${bill.grandTotal != null ? ", 당월 청구 계 " + won(bill.grandTotal) : ""}${bill.paidAt ? ", 대금 수령 " + esc(bill.paidAt) : ", <b>대금 수령 전</b>"}) 값을 그대로 비교합니다.`
    : `<span style="color:#c0392b">${monthLabel(month)} 발행된 가정산서가 없습니다.</span> 가정산 모드에서 가정산서를 먼저 발행하거나, 시스템 밖에서 만든 가정산서 값을 직접 입력하세요.`;
  if (saved) {
    setVal("cs_total", saved.confirmedTotal); setVal("cs_ratio", saved.taxableRatio);
    setVal("cs_taxable", saved.confirmed.taxable); setVal("cs_exempt", saved.confirmed.exempt);
    setVal("pd_taxable", saved.prevDiff.taxable); setVal("pd_exempt", saved.prevDiff.exempt); setVal("tu_note", saved.note);
    const ex = saved.extra || {}; setVal("ex_label", ex.label || ""); setVal("ex_taxable", ex.taxable || 0); setVal("ex_exempt", ex.exempt || 0);
    $("billSaveStatus").textContent = `저장된 오차정산 있음 (${new Date(saved.savedAt).toLocaleString()})`;
  } else {
    setVal("cs_total", ""); setVal("cs_ratio", ratesFor(month).rates.taxableRatio); setVal("tu_note", ""); setVal("ex_label", "");
    ["cs_taxable", "cs_exempt", "pd_taxable", "pd_exempt", "ex_taxable", "ex_exempt"].forEach(id => setVal(id, 0));
  }
  // 추가 정산분을 바꾸면 차액(다음 달 반영)을 다시 계산
  ["ex_taxable", "ex_exempt"].forEach(id => { $(id).onchange = () => { if (billState.result && billState.result.mode === "trueup") runTrueUp(); }; });
  // 추가 정산분 (자동): 발행한 오차정산서의 REC, 없으면 이 달로 반영해 둔 REC
  billState.tuRecKeys = saved && saved.recKeys ? saved.recKeys.slice() : (typeof recTrueUpCandidates === "function" ? recTrueUpCandidates(app, month).filter(s => s.tuIn === month).map(s => s.key) : []);
  $("tuRecStatus").textContent = "";
  renderTuRec(app, month);
  // 그룹을 고르면 그 달 초과발전량 REC 를 바로 계산 (SMP·가중치가 없으면 안내)
  if (typeof recAutoSettle === "function" && custByApp(app)) {
    $("tuRecStatus").textContent = "초과발전량 REC 계산 중…";
    tuEnsureRec({ app, month, rates: ratesFor(month).rates })
      .then(() => { if ($("groupSel") && $("groupSel").value === app) { $("tuRecStatus").textContent = ""; renderTuRec(app, month); } })
      .catch(e => { console.warn("[rec]", e); $("tuRecStatus").textContent = ""; });
  }
}

function readProvisional(month, app) {
  const v = id => $(id).value === "" ? NaN : Number($(id).value);
  const p = { supplyTotal: v("pv_supply"), energy: v("pv_energy"), netTotal: v("pv_net"), fee: v("pv_fee") };
  if (Object.values(p).some(isNaN)) return null;
  return provFromBill(Store.get(`bill:${month}:${app}`, null), p);
}
// 오차정산 비교 기준(당초·수령): 발행한 가정산서 기록 → prov (정산서 보관함도 사용)
function provFromBill(bill, p) {
  p = p || (bill ? { supplyTotal: bill.supplyTotal, energy: bill.energy, netTotal: bill.netTotal, fee: bill.fee } : null);
  if (!bill) return p;
  if (bill.netByPlant) p.netByPlant = bill.netByPlant;
  if (bill.expectedSurcharge != null) p.expectedSurcharge = bill.expectedSurcharge;
  if (bill.supplyByPlant) p.supplyByPlant = bill.supplyByPlant;
  p.fromBill = true; p.savedAt = bill.savedAt; p.paidAt = bill.paidAt || ""; p.paidAmount = bill.paidAmount; p.grandTotal = bill.grandTotal;
  p.inv = bill.invFull || null; p.totals = bill.totals || null;
  ["usage", "gen", "excess", "deficit", "confirmedSurcharge", "prevDiff", "fund", "taxInvoice"].forEach(k => { if (bill[k] != null) p[k] = bill[k]; });
  return p;
}

// 발전소별 확정 망이용요금 입력값 { 발전소: 금액 } (빈칸 제외)
function readNetConfirmed() {
  const o = {};
  document.querySelectorAll("#netConfGrid input").forEach(el => { if (el.value !== "" && !isNaN(el.value)) o[el.dataset.plant] = Math.round(Number(el.value)); });
  return o;
}

// 정산서 보관함에서 다시 그리고 수정할 수 있게 저장하는 계산 재료 (요율은 그 달 요율을 다시 적용)
let R_CTX = null;
const _r3 = n => typeof n === "number" ? Math.round(n * 1000) / 1000 : n;
const _roundObj = o => { if (o == null || typeof o !== "object") return _r3(o); if (Array.isArray(o)) return o.map(_roundObj); const out = {}; Object.keys(o).forEach(k => { out[k] = _roundObj(o[k]); }); return out; };
function archSnap(R) {
  const m = R.match || {};
  const ctx = Object.assign({}, R.ctx); delete ctx.priceSplitsRaw;
  return { match: _roundObj({ totals: m.totals, byLoad: m.byLoad, byHour: m.byHour, supplyByPlant: m.supplyByPlant }), ctx, customer: R.customer, loss: R.loss };
}

function readTrueUpFields() {
  const n = id => Number($(id).value) || 0;
  const t = {
    confirmedTotal: n("cs_total"), taxableRatio: Number($("cs_ratio").value),
    confirmed: { taxable: n("cs_taxable"), exempt: n("cs_exempt") },
    prevDiff: { taxable: n("pd_taxable"), exempt: n("pd_exempt") }, note: $("tu_note").value.trim(),
    extra: { label: $("ex_label").value.trim(), taxable: Math.round(n("ex_taxable")), exempt: Math.round(n("ex_exempt")) } // 수기 추가 정산분
  };
  if (t.confirmed.taxable + t.confirmed.exempt !== t.confirmedTotal)
    throw new Error(`확정 부가정산금 과세+비과세(${(t.confirmed.taxable + t.confirmed.exempt).toLocaleString()})가 총액(${t.confirmedTotal.toLocaleString()})과 다릅니다.`);
  return t;
}

function runTrueUp() {
  const out = $("billResult"); const warn = [], err = [];
  try {
    const P = prepareGroup(err, warn);
    const prov = readProvisional(P.g.month, P.app);
    if (!prov) { out.innerHTML = noticeHtml(["가정산 값(공급량·전력량요금·망이용요금·거래수수료)을 모두 입력하세요."], "bad"); return; }
    const match = P.match;
    const A = prov.inv;
    const netOverride = readNetConfirmed();
    const conf = Engine.invoice(match, R_CTX = { netOverride, unitPrice: P.customer.unitPrice, priceSplits: safeSplits(Registry.priceSplits(P.app, P.g.month, match.supplyByPlant)), demandRegion: P.customer.demandRegion, demandGrid: P.customer.demandGrid, demandNode: P.customer.demandNode, plants: P.plants,
      confirmedSurcharge: (A && A.confirmedSurcharge) || prov.confirmedSurcharge || { taxable: 0, exempt: 0 },
      prevDiff: (A && A.prevDiff) || prov.prevDiff || { taxable: 0, exempt: 0 },
      penalty: A && A.penalty ? { amount: A.penalty, label: A.penaltyLabel } : null, recItems: A && A.recItems ? A.recItems : [], extraItems: (A && A.extraItems ? A.extraItems : []).concat(tuRecItems()) }, P.rates); // REC 청구 줄은 정정(B)에만
    const diff = Engine.trueUpDiff(prov, conf);
    // 차액 = 비교 결과 + 수기 추가 정산분 (직접 고친 값은 다시 계산하면 덮어씀) → 다음 달 가정산서의 전월 차액
    const exT = Math.round(Number($("ex_taxable").value) || 0), exE = Math.round(Number($("ex_exempt").value) || 0);
    const recT = tuRecItems().reduce((t, x) => t + x.amount, 0); // REC 청구 (과세) → 다음 달 전월 차액
    setVal("pd_taxable", diff.taxable + exT + recT);
    const aFund = A ? A.fund : prov.fund;
    if (aFund != null) setVal("pd_exempt", conf.fund - aFund + exE); // 비과세 차액 = 전력산업기반기금 차이 + 추가 정산분
    else setVal("pd_exempt", exE);
    billState.result = { mode: "trueup", preview: P.preview, err: err.slice(), app: P.app, month: P.g.month, customer: P.customer, rates: P.rates, loss: P.loss, days: P.days, monthly: P.monthly, match, conf, prov, diff, warn, netOverride, ctx: R_CTX };
    renderTrueUpResult();
    if (!P.preview) tuEnsureRec(billState.result).catch(e => console.warn("[rec]", e)); // 그 달 REC 정산 확인 (청구 기록은 발행 때)
  } catch (e) { out.innerHTML = `<div class="notice bad">계산 오류: ${esc(e.message)}</div>`; }
}

function renderTrueUpResult() {
  const R = billState.result;
  try { R.fields = readTrueUpFields(); } catch (e) { $("billResult").innerHTML = `<div class="notice bad">${esc(e.message)}</div>`; $("billActions").style.display = "none"; return false; }
  $("billResult").innerHTML = (R.preview ? previewNotice(R.err || []) : "") + noticeHtml(R.warn, "warn") + trueUpHtml(R);
  fitDocs($("billResult"));
  $("billActions").style.display = "flex";
  $("billSave").disabled = !!R.preview; // 미리보기는 저장 불가
  return true;
}

/* ---------- 청구서 2쪽: 부하별 거래내역 · 시간대별 누계 그래프 · 연간보장공급량 · 계약 안내 ---------- */
// 시간대별(1~24시) 월 누계 누적 영역 그래프 (SVG, 인쇄 가능)
function hourlyChartSvg(byHour) {
  if (!byHour) return "";
  const layers = [["supply", "공급량", "#D5EFCF"], ["deficitSimple", "부족전력량 (단순)", "#BFD7EE"], ["deficitLoss", "부족전력량 (전력손실률)", "#8DB4E2"], ["excess", "초과발전량", "#F8CBAD"]];
  const W = 720, H = 230, L = 64, Rm = 10, Tm = 10, Bm = 26;
  const cum = byHour.map(b => { let acc = 0; return layers.map(([k]) => (acc += Math.max(0, b[k] || 0))); });
  const max = Math.max(1, ...cum.map(c => c[c.length - 1]));
  const step = Math.pow(10, Math.floor(Math.log10(max / 5))), nice = [1, 2, 2.5, 5, 10].map(x => x * step).find(x => max / x <= 6) || step * 10;
  const top = Math.ceil(max / nice) * nice;
  const x = i => L + (W - L - Rm) * i / 23, y = v => Tm + (H - Tm - Bm) * (1 - v / top);
  let svg = "";
  for (let v = 0; v <= top + 1e-9; v += nice) svg += `<line x1="${L}" x2="${W - Rm}" y1="${y(v)}" y2="${y(v)}" stroke="#E3E6EA"/><text x="${L - 6}" y="${y(v) + 3}" text-anchor="end">${Math.round(v).toLocaleString()}</text>`;
  layers.forEach((ly, li) => {
    const upper = cum.map((c, i) => `${x(i)},${y(c[li])}`), lower = cum.map((c, i) => `${x(i)},${y(li ? c[li - 1] : 0)}`).reverse();
    svg += `<polygon points="${upper.concat(lower).join(" ")}" fill="${ly[2]}" stroke="none"/>`;
  });
  for (let i = 0; i < 24; i++) svg += `<text x="${x(i)}" y="${H - Bm + 14}" text-anchor="middle">${i + 1}</text>`;
  const legend = layers.map(([, n, c]) => `<span><svg class="lg-sw" width="10" height="8" viewBox="0 0 10 8" xmlns="http://www.w3.org/2000/svg"><rect width="10" height="8" fill="${c}"/></svg>${n}</span>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="hour-chart" xmlns="http://www.w3.org/2000/svg">${svg}</svg><div class="chart-legend">${legend}</div>`;
}

// 연간보장공급량: 계약관리 이행현황과 같은 계산 (시트 월별실적 기준), 정산월까지의 실적만
// 정산서용 연간보장공급량: 그룹(신청번호)의 계약을 회차별로 합쳐 한 줄씩 (보장량·실적·미달 합계, 기간은 가장 이른 시작 ~ 가장 늦은 끝)
// 진행 중인 회차까지만 표시 (앞으로 올 회차는 빈 줄이라 A4만 넘김). 계약별 회차 관리는 계약이행현황에서.
function guaranteeRows(app, month) {
  if (typeof contractOf !== "function" || typeof yearSchedule !== "function" || typeof perfByPlant !== "function") return [];
  const byPlant = {}; Object.entries(perfByPlant()).forEach(([p, ms]) => { byPlant[p] = {}; Object.entries(ms).forEach(([ym, v]) => { if (ym <= month) byPlant[p][ym] = v; }); });
  const yy = ymd => `'${ymd.slice(2, 4)}.${ymd.slice(5, 7)}.`, ymOf = ymd => ymd.slice(0, 7).replace("-", "");
  const byN = {};
  Registry.contractsOfApp(app).forEach(raw => {
    const ys = yearSchedule(contractOf("cust", Registry.custKey(raw)), byPlant);
    (ys || []).forEach(y => {
      const g = byN[y.n] || (byN[y.n] = { n: y.n, s: y.s, e: y.e, guar: 0, actual: 0, short: 0, started: false, ended: true });
      if (y.s < g.s) g.s = y.s; if (y.e > g.e) g.e = y.e;
      g.guar += y.guar;
      if (ymOf(y.s) <= month) { g.started = true; g.actual += y.actual; }
      if (y.state === "ended") g.short += y.short; else g.ended = false;
    });
  });
  const all = Object.values(byN).sort((x, y) => x.n - y.n);
  const lastStarted = all.filter(g => g.started).map(g => g.n).pop() || 1;
  return all.filter(g => g.n <= lastStarted).map(g => {
    const lastYm = g.started ? (month < ymOf(g.e) ? month : ymOf(g.e)) : "";
    return { label: `${g.n}회차<br><small>(${yy(g.s)} ~ ${yy(g.e)})</small>`, guar: g.guar, actual: g.started ? g.actual : null,
      short: g.ended && g.short > 0 ? g.short : null, note: g.started ? `${yy(g.s)}~'${lastYm.slice(2, 4)}.${lastYm.slice(4)}. 누계` : "" };
  });
}
function guaranteeTable(app, month) {
  const rows = guaranteeRows(app, month);
  const body = rows.length ? rows.map(r => `<tr><td class="label">${r.label}</td><td class="num">${kwh2(r.guar)}</td><td class="num">${r.actual == null ? "-" : kwh2(r.actual)}</td><td class="num">${r.short ? kwh2(r.short) : "-"}</td><td class="num">${r.short ? kwh2(r.short) : "-"}</td><td class="basis">${r.note}</td></tr>`).join("")
    : `<tr><td colspan="6" class="basis">계약 정보(계약일자·계약기간·연간보장공급량)가 없어 표시할 수 없습니다.</td></tr>`;
  return `<table class="doc-table">${DOC_COLS}
      <tr><th class="section" rowspan="${Math.max(rows.length, 1) + 1}">연간<br>보장<br>공급량</th><td class="label">구분</td><td class="label">예상 공급량</td><td class="label">실제 공급량 누계</td><td class="label">미달 공급량</td><td class="label">미달 구매량</td><td class="label">비고</td></tr>
      ${body}</table>`;
}
function contractNotes(c) {
  const send = c.sendDays || 8, pay = c.payDay || 27, check = c.checkDays || 5;
  return `<div class="bill-notes">
    <p>재생에너지 전기공급사업자는 거래가 종료된 익월 [${esc(send)}]영업일 이내에 전기사용자에게 해당 월 발생한 전력거래 대금 및 전력량을 가정산하여 명시한 청구서를 송부합니다.</p>
    <p>전기사용자는 가정산 청구서를 수령한 후 [${esc(c.reviewDays || 2)}]영업일 이내에 검토하여 재생에너지 전기공급사업자에게 세금계산서 발행을 요청하고, 요청을 받은 재생에너지 전기공급사업자는 세금계산서를 발행합니다.</p>
    <p>전기사용자는 세금계산서를 수령한 후 매월 [${esc(pay)}]일까지 재생에너지 전기공급사업자가 지정한 은행 계좌로 전력거래대금을 지급합니다. 단, 매월 ${esc(pay)}일이 공휴일일 경우 다음 영업일에 지급합니다.</p>
    <p>재생에너지 전기공급사업자는 한국전력공사, 한국전력거래소 등 관계 기관의 개별 청구서 수령 후 [${esc(check)}]영업일 이내에 가정산과의 오차를 확인하여 그 내역을 전기사용자에게 송부합니다.</p>
    <p>당사자가 본 계약에 따른 전력거래대금 계산상 착오가 있음을 발견하거나 기타 추가 정산할 사항이 있는 경우 추가 정산을 요청하는 당사자는 전력거래대금 지급일이 속한 달의 말일까지 상대방 당사자에게 재정산을 요청하여야 하고, 당사자들은 본 항에 따른 다시 정산된 금액을 해당 금액이 발생한 월의 익월에 재정산합니다.</p></div>`;
}
function invoicePage2(R) {
  return `<div class="doc bill page2">
    ${docHead("직접PPA 전력거래대금 청구서", R, "")}
    ${usageTable(R.match, "거래<br>내역")}
    <table class="doc-table">${DOC_COLS}<tr><th class="section">당월<br>시간대별<br>사용량<br>누계</th><td colspan="6" class="chart-cell">${hourlyChartSvg(R.match.byHour)}</td></tr></table>
    ${guaranteeTable(R.app, R.month)}
    ${contractNotes(R.customer)}
  </div>`;
}

/* ---------- 오차 정산서: 당초(가정산서) · 수령(A) · 정정(B, 확정 재계산) · 차이(B−A) ---------- */
function trueUpHtml(R) {
  const { customer: c, prov, conf, match, fields: t, rates } = R;
  const m = Number(R.month.slice(4)), prevM = Number(prevYm(R.month).slice(4)), nm = nextYm(R.month), nmM = Number(nm.slice(4));
  const A = prov.inv || null, PT = prov.totals || null; // 발행한 가정산서 상세 (예전 기록·직접 입력이면 없음)
  const aVal = (k, fb) => A && A[k] != null ? A[k] : (prov[k] != null ? prov[k] : fb);
  const sign = (n, u) => n == null || isNaN(n) ? "-" : (n > 0 ? "+" : n < 0 ? "−" : "") + (u === "kWh" ? Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }) + " kWh" : Math.abs(Math.round(n)).toLocaleString() + " 원");
  const won0 = n => n == null || isNaN(n) ? "-" : won(n);
  // 수기 추가 정산분: 당초·수령 없음, 정정 = 차이 = 금액 (다음 달 전월 차액에 포함)
  const ex = (t && t.extra) || {}, exT = Number(ex.taxable) || 0, exE = Number(ex.exempt) || 0, exLabel = esc(ex.label || "추가 정산분");
  const exLine = (l, amt) => `<tr><td class="label">${docLbl(l)}</td><td class="num">-</td><td class="num">-</td><td class="num">${won(amt)}</td><td class="num">${sign(amt, "")}</td><td class="basis">${nmM}월 거래분 청구서에 반영</td></tr>`;
  // 행: 항목 | 당초 | 수령(A) | 정정(B) | 차이 | 비고  (a: 당초, r: 수령, b: 정정)
  const line = (l, a, b, opt) => { opt = opt || {}; const kwh = opt.kwh, f = kwh ? kwh3 : won0, r = opt.r !== undefined ? opt.r : a;
    const d = (b == null || r == null || isNaN(b) || isNaN(r)) ? null : b - r;
    return `<tr${opt.cls ? ` class="${opt.cls}"` : ""}><td class="label${opt.plant ? " plant-l" : ""}">${docLbl(l)}</td><td class="num">${opt.fa ? opt.fa(a) : f(a)}</td><td class="num">${opt.fa ? opt.fa(r) : f(r)}</td><td class="num">${opt.fa ? opt.fa(b) : f(b)}</td><td class="num">${opt.noDiff ? "-" : sign(d, kwh ? "kWh" : "")}</td><td class="basis">${opt.note || ""}</td></tr>`; };
  const T = match.totals, aDef = PT ? PT.deficitSimple + PT.deficitLoss : prov.deficit;
  const tradeRows = [
    line("전기사용량 계", PT ? PT.usage : prov.usage, T.usage, { kwh: true }),
    line("발전량 계", PT ? PT.gen : prov.gen, T.gen, { kwh: true, note: prov.fromBill ? "" : "가정산 상세 없음" }),
    `<tr><td class="label">전력손실률</td><td class="num">${pctStr(R.loss)}</td><td class="num">${pctStr(R.loss)}</td><td class="num">${pctStr(R.loss)}</td><td class="num">-</td><td></td></tr>`,
    line("공급량 계", aVal("supplyTotal"), conf.supplyTotal, { kwh: true }),
    line("초과발전량 계", PT ? PT.excess : prov.excess, T.excess, { kwh: true }),
    line("부족전력량(단순) 계", PT ? PT.deficitSimple : null, T.deficitSimple, { kwh: true }),
    line("부족전력량(전력손실률) 계", PT ? PT.deficitLoss : null, T.deficitLoss, { kwh: true }),
    line("부족전력량 계", aDef, T.deficitSimple + T.deficitLoss, { kwh: true }),
    `<tr><td class="label">특이사항</td><td colspan="5" class="basis">${esc(t.note || "")}</td></tr>`
  ];
  const plantsN = Object.keys(conf.netByPlant);
  const cs = (A && A.confirmedSurcharge) || prov.confirmedSurcharge || { taxable: 0, exempt: 0 };
  const pd = (A && A.prevDiff) || prov.prevDiff || { taxable: 0, exempt: 0 };
  const paid = prov.paidAmount != null ? prov.paidAmount : aVal("grandTotal");
  const taxRows = [
    line("전력량요금", aVal("energy"), conf.energy, { note: `${conf.energyParts.length > 1 ? conf.energyParts.map(x => `${esc(x.id)} ${x.unitPrice}`).join(" / ") : c.unitPrice} 원/kWh` }),
    line("기본요금", 0, 0, { noDiff: true }),
    line("사용요금", aVal("netTotal"), conf.netTotal, { note: `발전소 ${plantsN.length}곳 합계${plantsN.some(p => conf.netByPlant[p].confirmed) ? " · 한전 확정 반영" : ""}` }),
    line("거래수수료", aVal("fee"), conf.fee),
    ...(conf.recTotal || (A && A.recTotal) ? [line("REC 대금", A ? A.recTotal || 0 : null, conf.recTotal, { note: (conf.recItems || []).map(x => esc(x.label) + " 발생").join(", ") })] : []),
    ...(conf.recFee || (A && A.recFee) ? [line("REC 용역 수수료", A ? A.recFee || 0 : null, conf.recFee)] : []),
    line(`${prevM}월 확정 부가정산금 (과세)`, cs.taxable, conf.confirmedSurcharge.taxable),
    line("공급가액 (전월 차액 반영 전)", aVal("supplyBefore"), conf.supplyBefore, { cls: "total" }),
    line("전월 차액 (과세)", pd.taxable, conf.prevDiff.taxable),
    ...(conf.extraItems || []).map(x => String(x.recKey).startsWith("tu|") ? exLine(esc(x.label), x.amount) : line(esc(x.label), x.amount, x.amount, { note: esc(x.note) })),
    line("공급가액 (전월 차액 반영 후)", aVal("supplyAfter"), conf.supplyAfter, { cls: "total" }),
    ...(exT ? [exLine(`${exLabel} (과세)`, exT)] : []),
    line("부가가치세", aVal("vatTotal"), conf.vatTotal, { note: "공급가액 (전월 차액 반영 후) × 10%" }),
    line("세금계산서 계", aVal("taxInvoice"), conf.taxInvoice + exT, { cls: "total" })
  ];
  const exRows = [
    line(`${prevM}월 확정 부가정산금 (비과세)`, cs.exempt, conf.confirmedSurcharge.exempt),
    line(`${m}월 예상 부가정산금`, aVal("expectedSurcharge"), conf.expectedSurcharge, { noDiff: true, fa: x => x == null ? "-" : `<span class="nw">(${won(x)}</span> <span class="nw">예상)</span>`, note: "기반기금 산정용 (청구 미포함)" }),
    line("전력산업기반기금 (비과세)", aVal("fund"), conf.fund, { note: `${nmM}월 거래분 청구서에 반영` }),
    line("전월 차액 (비과세)", pd.exempt, conf.prevDiff.exempt)
  ].concat(conf.penalty || (A && A.penalty) ? [line("위약금 차감", A ? -A.penalty : null, -conf.penalty)] : [])
   .concat(exE ? [exLine(`${exLabel} (비과세)`, exE)] : [])
   .concat([line("청구서 계", aVal("exemptSubtotal"), conf.exemptSubtotal + exE, { cls: "total" })]);
  const no = docNo(R, "0002");
  const vatRate = rates.vatRate, csVat = Engine.round(t.confirmed.taxable * vatRate);
  const ratio = t.taxableRatio;
  return `<div class="doc bill">
    ${docHead("직접PPA 전력거래대금 오차 정산서", R, no)}
    <table class="doc-table tu-table">${TU_COLS}
      <tr><th class="section" colspan="2">구분</th><th class="section">당초</th><th class="section">수령 (A)</th><th class="section">정정 (B)</th><th class="section">차이 (B−A)</th><th class="section">비고</th></tr>
      <tr><th class="section" rowspan="${tradeRows.length}">거래<br>내역</th>${tradeRows[0].replace(/^<tr[^>]*>/, "")}
      ${tradeRows.slice(1).join("")}
    </table>
    <table class="doc-table tu-table">${TU_COLS}
      <tr><th class="section" rowspan="${taxRows.length}">세<br>금<br>계<br>산<br>서</th>${taxRows[0].replace(/^<tr[^>]*>/, "")}
      ${taxRows.slice(1).join("")}
      <tr><th class="section" rowspan="${exRows.length}">청<br>구<br>서</th>${exRows[0].replace(/^<tr[^>]*>/, "")}
      ${exRows.slice(1).join("")}
      ${line("당월 청구 계", aVal("grandTotal"), conf.grandTotal + exT + exE, { cls: "pay", r: paid, note: prov.paidAt ? `수령 ${esc(prov.paidAt)}` : "" }).replace("<tr class=\"pay\"><td class=\"label\">", "<tr class=\"pay\"><th class=\"section\" colspan=\"2\">").replace("당월 청구 계</td>", "당월 청구 계</th>")}
    </table>
    <table class="doc-table tu-table">${CS_COLS}
      <tr><th class="section" rowspan="4">${m}월<br>확정<br>부가<br>정산금</th><td class="label">구분</td><td class="label">정산기간</td><td class="label">구성비</td><td class="label">공급량</td><td class="label">공급가액</td><td class="label">부가세</td><td class="label">계</td></tr>
      <tr><td class="label">과세</td><td rowspan="3">${R.month.slice(0, 4)}년 ${String(m).padStart(2, "0")}월<br>1~${lastDay(R.month)}일</td><td>${pctStr(ratio)}</td><td rowspan="3">${kwh3(conf.supplyTotal)}</td><td class="num">${won(t.confirmed.taxable)}</td><td class="num">${won(csVat)}</td><td class="num">${won(t.confirmed.taxable + csVat)}</td></tr>
      <tr><td class="label">비과세</td><td>${pctStr(1 - ratio)}</td><td class="num">${won(t.confirmed.exempt)}</td><td class="num">0 원</td><td class="num">${won(t.confirmed.exempt)}</td></tr>
      <tr class="total"><td class="label">계</td><td>100%</td><td class="num">${won(t.confirmedTotal)}</td><td class="num">${won(csVat)}</td><td class="num">${won(t.confirmedTotal + csVat)}</td></tr>
    </table>
    ${docSignature(R, "오차", c)}
  </div>`;
}
const TU_COLS = `<colgroup><col style="width:7%"><col style="width:19%"><col><col><col><col><col style="width:15%"></colgroup>`;
const CS_COLS = `<colgroup><col style="width:7%"><col style="width:8%"><col style="width:15%"><col style="width:9%"><col style="width:15%"><col><col><col></colgroup>`;

async function saveTrueUp() {
  const R = billState.result; if (!R || R.mode !== "trueup" || R.preview) return;
  if (!renderTrueUpResult()) return; // 입력값을 다시 읽어 문서를 갱신하고 검증
  if (R.prov.fromBill && !R.prov.paidAt && !confirm(`${monthLabel(R.month)} 가정산서의 전력대금 수령이 확인되지 않았습니다. 그래도 오차정산서를 발행할까요?`)) return;
  const key = `carry:${nextYm(R.month)}:${R.app}`;
  const pick = o => ({ supplyTotal: o.supplyTotal, energy: o.energy, netTotal: o.netTotal, fee: o.fee });
  const rec = Object.assign({
    sourceMonth: R.month, app: R.app, customerName: R.customer.name,
    provisional: pick(R.prov), confirmedCalc: pick(R.conf),
    diff: { supply: R.diff.supply, energy: R.diff.energy, net: R.diff.net, fee: R.diff.fee, taxable: R.diff.taxable },
    expectedSurcharge: R.prov.expectedSurcharge == null ? null : R.prov.expectedSurcharge,
    netConfirmed: R.netOverride || {}, recKeys: (billState.tuRecKeys || []).slice()
  }, R.fields, { savedAt: new Date().toISOString(), docDate: todayYmd(), snap: archSnap(R) });
  const where = await Store.set(key, rec);
  if (where === "remote" && typeof Drive !== "undefined") Drive.saveCust(R, "trueup", "billSaveStatus"); // 구글 드라이브 자동 저장 (js/drive.js)
  $("billSaveStatus").textContent = (where === "remote" ? "발행 완료 (구글시트)" : "이 브라우저에만 저장됨") + ` → ${monthLabel(nextYm(R.month))} 가정산서에 자동 반영`;
  // 초과발전량 REC: 확정 데이터로 시간별 초과발전량 저장 → 그 달 REC 다시 정산 (js/rec.js, 청구에 넣은 달은 고정)
  if (where !== "denied") { const keys = (billState.tuRecKeys || []).slice(); await tuEnsureRec(R, true); await tuMarkRec(R.app, R.month, keys); }
  renderFlow(R.app, R.month);
}

function exportTrueUpExcel() {
  const R = billState.result; if (!R || R.mode !== "trueup" || !renderTrueUpResult()) return;
  exportDocExcel("오차정산서");
}

/* ---------- 초기화 ---------- */
function renderBillingTabs() {
  $("tab5").innerHTML = `<div id="billBody"></div>`;
}

async function initBilling() {
  renderBillingTabs();
  document.querySelectorAll('input[name="settleMode"]').forEach(r => r.addEventListener("change", onModeChange));
  updateModeHint(); renderBillingBody();
  const ok = await Store.load();
  if (!ok) console.warn("[billing] GAS 앱데이터를 불러오지 못해 이 브라우저의 저장값만 사용합니다.");
  if (typeof renderKpxPage === "function") renderKpxPage(); // KPX 요율 관리 (js/kpxrates.js)
  renderBillingBody();
  if (typeof renderDashboard === "function") renderDashboard(); // 정산 대시보드 (js/dashboard.js)
  if (typeof renderMarketPage === "function") renderMarketPage(); // SMP·REC 가격 (js/market.js)
  if (typeof initTariff === "function") initTariff(); // 시간대별 요금제·공휴일 설정 적용 (js/tariff.js)
}
