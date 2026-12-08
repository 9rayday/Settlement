/* ============ 부대비용 보관함: 전기사용자별 월 망이용요금 (발전소별 상세) ============
 * 가정산: bill:YYYYMM:신청번호 의 invFull.netByPlant (예전 기록은 netByPlant 금액만)
 * 오차정산: carry:<다음달>:신청번호 (sourceMonth = 정산월) 의 snap 으로 확정 망이용요금을 다시 계산 (arcTrueUpR)
 * 정산서에는 망이용요금 합계만 싣고, 발전소별 내역은 여기서 본다.
 */
const exState = { app: null, year: null, open: null }; // open: { doc: "bill"|"trueup", month }

function exApps() {
  const apps = {};
  Store.keys("bill:").forEach(k => { const app = k.split(":").slice(2).join(":"); const r = Store.get(k, null); apps[app] = apps[app] || (r && r.customerName) || ""; });
  Store.keys("carry:").forEach(k => { const app = k.split(":").slice(2).join(":"); const r = Store.get(k, null); if (r && r.sourceMonth) apps[app] = apps[app] || r.customerName || ""; });
  return Object.keys(apps).map(app => ({ app, name: custName(app) || apps[app] || app })).sort((a, b) => a.name.localeCompare(b.name, "ko"));
}

// 그 달 망이용요금: { total, plants: [{ plant, type, supply, basis, fee, prov, confirmed }] } | null
function exBillNet(app, ym) {
  const b = Store.get(`bill:${ym}:${app}`, null); if (!b) return null;
  const full = b.invFull && b.invFull.netByPlant;
  const names = Object.keys(full || b.netByPlant || {});
  return { total: b.netTotal, plants: names.map(p => full ? { plant: p, type: full[p].type, supply: full[p].supplyRounded, basis: full[p].basis, fee: full[p].fee }
    : { plant: p, supply: (b.supplyByPlant || {})[p], fee: b.netByPlant[p] }) };
}
function exTrueUpNet(app, ym) {
  const rec = Store.get(`carry:${nextYm(ym)}:${app}`, null); if (!rec) return null;
  const R = arcTrueUpR(app, ym, rec);
  if (!R) return { total: rec.confirmedCalc ? rec.confirmedCalc.netTotal : null, plants: [] };
  const pn = R.prov && R.prov.netByPlant || {};
  return { total: R.conf.netTotal, provTotal: R.prov ? R.prov.netTotal : null, plants: Object.keys(R.conf.netByPlant).map(p => { const n = R.conf.netByPlant[p];
    return { plant: p, type: n.type, supply: n.supplyRounded, basis: n.basis, fee: n.fee, calcFee: n.calcFee, prov: pn[p] != null ? pn[p] : null, confirmed: !!n.confirmed }; }) };
}

function renderExtrasPage() {
  const host = document.getElementById("extrasPage"); if (!host) return;
  const apps = exApps(), years = arcYears();
  if (!exState.app || !apps.some(a => a.app === exState.app)) exState.app = apps.length ? apps[0].app : null;
  if (!exState.year || !years.includes(exState.year)) exState.year = years[years.length - 1];
  const y = exState.year, app = exState.app, o = exState.open;
  const chip = (doc, ym, v) => v == null ? '<span class="arc-none">·</span>'
    : `<button type="button" class="arc-chip ${doc}${o && o.doc === doc && o.month === ym ? " active" : ""}" data-doc="${doc}" data-m="${ym}">${arcWon(v)}</button>`;
  const rows = app ? Array.from({ length: 12 }, (_, i) => {
    const ym = arcYm(y, i), b = exBillNet(app, ym), t = exTrueUpNet(app, ym);
    const d = b && t && b.total != null && t.total != null ? t.total - b.total : null;
    return `<tr><td>${i + 1}월</td><td>${chip("bill", ym, b && b.total)}</td><td>${chip("trueup", ym, t && t.total)}</td><td class="num-t">${d == null ? "-" : (d > 0 ? "+" : "") + d.toLocaleString() + " 원"}</td></tr>`;
  }).join("") : `<tr><td colspan="4" class="empty">발행한 정산서가 없습니다.</td></tr>`;
  host.innerHTML = `<div class="card"><div class="reg-head"><h2>망이용요금</h2>
      <div class="row"><select id="exApp" style="min-width:220px">${apps.map(a => `<option value="${rEsc(a.app)}"${a.app === app ? " selected" : ""}>${rEsc(a.name)}${a.name !== a.app ? ` (${rEsc(a.app)})` : ""}</option>`).join("")}</select>
        <button type="button" class="btn secondary" id="exPrev"${years.indexOf(y) <= 0 ? " disabled" : ""}>‹</button><b class="arc-year">${y}년</b><button type="button" class="btn secondary" id="exNext"${years.indexOf(y) >= years.length - 1 ? " disabled" : ""}>›</button></div></div>
      <div class="grid-wrap"><table class="grid ex-table"><tr><th>월</th><th>가정산</th><th>오차정산</th><th>차이</th></tr>${rows}</table></div></div>
    <div id="exViewer"></div>`;
  const sel = document.getElementById("exApp");
  if (sel) sel.onchange = () => { exState.app = sel.value; exState.open = null; renderExtrasPage(); };
  const go = async d => { const i = years.indexOf(y) + d; if (i < 0 || i >= years.length) return; exState.year = years[i]; exState.open = null; await Store.ensureYear(exState.year); renderExtrasPage(); };
  document.getElementById("exPrev").onclick = () => go(-1);
  document.getElementById("exNext").onclick = () => go(1);
  host.querySelectorAll(".ex-table .arc-chip").forEach(b => b.onclick = () => {
    exState.open = o && o.doc === b.dataset.doc && o.month === b.dataset.m ? null : { doc: b.dataset.doc, month: b.dataset.m };
    renderExtrasPage();
    if (exState.open) { const v = document.getElementById("exViewer"); if (v) v.scrollIntoView({ behavior: "smooth", block: "start" }); }
  });
  if (o && app) renderExViewer(app, o);
}

function renderExViewer(app, o) {
  const host = document.getElementById("exViewer"); if (!host) return;
  const trueUp = o.doc === "trueup", d = trueUp ? exTrueUpNet(app, o.month) : exBillNet(app, o.month);
  if (!d) { host.innerHTML = ""; return; }
  const kwh = v => v == null ? "-" : Number(v).toLocaleString() + " kWh";
  const typ = t => t ? TYPE_MARK[t - 1] : "-";
  const sgn = v => v == null ? "-" : (v > 0 ? "+" : "") + v.toLocaleString() + " 원";
  const sum = k => d.plants.reduce((t, x) => t + (Number(x[k]) || 0), 0);
  const head = trueUp ? "<th>발전소</th><th>유형</th><th>공급량</th><th>당초</th><th>정정</th><th>차이</th><th>한전 확정</th><th>산출근거</th>"
    : "<th>발전소</th><th>유형</th><th>공급량</th><th>망이용요금</th><th>산출근거</th>";
  const body = d.plants.map(x => trueUp
    ? `<tr><td>${rEsc(x.plant)}</td><td>${typ(x.type)}</td><td class="num-t">${kwh(x.supply)}</td><td class="num-t">${arcWon(x.prov)}</td><td class="num-t">${arcWon(x.fee)}</td><td class="num-t">${x.prov == null ? "-" : sgn(x.fee - x.prov)}</td><td>${x.confirmed ? `<span class="tag ok">확정</span>` : "-"}</td><td class="basis">${rEsc(x.basis || "")}</td></tr>`
    : `<tr><td>${rEsc(x.plant)}</td><td>${typ(x.type)}</td><td class="num-t">${kwh(x.supply)}</td><td class="num-t">${arcWon(x.fee)}</td><td class="basis">${rEsc(x.basis || "")}</td></tr>`).join("");
  const provSum = d.plants.some(x => x.prov != null) ? sum("prov") : (d.provTotal != null ? d.provTotal : null);
  const foot = trueUp
    ? `<tr class="total"><td>합계</td><td></td><td class="num-t">${kwh(sum("supply"))}</td><td class="num-t">${arcWon(provSum)}</td><td class="num-t">${arcWon(d.total)}</td><td class="num-t">${provSum == null ? "-" : sgn(d.total - provSum)}</td><td></td><td></td></tr>`
    : `<tr class="total"><td>합계</td><td></td><td class="num-t">${kwh(sum("supply"))}</td><td class="num-t">${arcWon(d.total)}</td><td></td></tr>`;
  host.innerHTML = `<div class="card arc-view"><div class="reg-head"><h2>${monthLabel(o.month)} ${rEsc(custName(app) || app)} ${trueUp ? "오차정산" : "가정산"} 망이용요금</h2>
      <div class="row"><button type="button" class="btn secondary" id="exClose">닫기</button></div></div>
    <div class="grid-wrap"><table class="grid ex-detail"><tr>${head}</tr>${body || `<tr><td colspan="${trueUp ? 8 : 5}" class="empty">발전소별 기록이 없습니다.</td></tr>`}${foot}</table></div></div>`;
  document.getElementById("exClose").onclick = () => { exState.open = null; renderExtrasPage(); };
}
