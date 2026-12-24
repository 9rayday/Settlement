/* ============ 발전사업자 정산서 메일 일괄발송 (서버: gas/Code.gs sendMail_) ============
 * 일정 6칸은 genpay:YYYYMM 의 mail 에 저장 → 같은 달 다른 발전사업자 작업 때 기본값
 * 받는 사람 = 발전소 등록 정보의 이메일. 같은 이메일의 발전소는 한 통으로 묶어 PDF·엑셀을 첨부
 */
const MAIL_FIELDS = [["claim", "4차 청구일"], ["send", "정산서 송부일"], ["review", "검토 승인일"], ["issue", "세금계산서 역발행일"], ["approve", "세금계산서 승인일"], ["pay", "전력거래대금 지급일"]];

function mailCfgHtml() {
  return `<div class="mail-grid">${MAIL_FIELDS.map(([k, l]) => `<div class="adj-item"><label class="adj-label">${l}</label><input type="date" id="mail_${k}"></div>`).join("")}</div>`;
}
function mailCfgSaved() {
  return (typeof Store !== "undefined" && settleMonth && (Store.get(`genpay:${settleMonth}`, null) || {}).mail) || {};
}
function mailCfgFill() {
  const host = document.getElementById("mailCfg"); if (!host) return;
  host.style.display = plants.length ? "" : "none";
  if (!host.innerHTML) host.innerHTML = mailCfgHtml();
  const saved = mailCfgSaved();
  MAIL_FIELDS.forEach(([k]) => { document.getElementById("mail_" + k).value = saved[k] || ""; });
}
function mailCfgRead() {
  const out = {};
  MAIL_FIELDS.forEach(([k]) => { const el = document.getElementById("mail_" + k); out[k] = el ? el.value : ""; });
  return MAIL_FIELDS.some(([k]) => out[k]) ? out : mailCfgSaved();
}

const mailMD = v => { const [, m, d] = v.split("-"); return `${+m}월 ${+d}일`; };
const mailOwner = p => String((masterData[p] || {})["사업자명"] || (masterData[p] || {})["사업자명(대표자명)"] || p).split("(")[0].trim() || p;
const mailTo = p => String((masterData[p] || {})["이메일"] || "").trim();

function mailText(owner, cfg) {
  const y = settleMonth.slice(0, 4), m = +settleMonth.slice(4, 6), [cy] = cfg.claim.split("-");
  return `${owner} 대표님, 안녕하십니까

${cy}년 ${mailMD(cfg.claim)} 전력거래소 4차 청구일에 전력거래량이 확정되었습니다
(거래량은 일전에 회원가입하신 전력거래소 플랫폼에서 가져온 정보로 송부드리는 파일과 비교하시어 확인 가능합니다)

확정된 전력거래량을 바탕으로 ${y}년 ${m}월 직접 PPA 정산서를 송부드리오니 검토하시어 승인 부탁드립니다

승인은 문자 또는 메일로 회신 주시오면 확인하겠습니다

${m}월 전력거래량 정산 일정은 아래와 같이 하고자 합니다
${mailMD(cfg.send)} : 정산서 송부
${mailMD(cfg.review)} : 검토 승인 (별도 회신이 없을실 경우 다음 단계 진행)
${mailMD(cfg.issue)} : 세금계산서 역발행 (당사에서 역발행 예정이기에 발행 완료 알림이 가면 승인만 해주시면 됩니다)
${mailMD(cfg.approve)} : 세금계산서 승인
${mailMD(cfg.pay)} : 전력거래대금 지급

살펴보시어 추가 내용 또는 확인 필요한 사항 말씀해 주시오면 확인하여 재송부드리겠습니다

감사합니다`;
}

async function mailSendAll() {
  if (!genCalcDone || !plants.length || !settleMonth) return;
  if (typeof requirePerm === "function" && !requirePerm("settle")) return;
  const cfg = mailCfgRead(), empty = MAIL_FIELDS.filter(([k]) => !cfg[k]).map(([, l]) => l);
  if (empty.length) { alert("일정을 모두 입력하세요: " + empty.join(", ")); return; }
  const list = plants.filter(p => calcInvoice(p));
  const noMail = list.filter(p => !mailTo(p));
  const groups = {};
  list.filter(p => mailTo(p)).forEach(p => { const k = mailTo(p).toLowerCase() + "|" + mailOwner(p); (groups[k] = groups[k] || { to: mailTo(p), owner: mailOwner(p), plants: [] }).plants.push(p); });
  const gs = Object.values(groups);
  if (!gs.length) { alert("이메일이 등록된 발전소가 없습니다."); return; }
  const ym = `${settleMonth.slice(0, 4)}년 ${settleMonth.slice(4, 6)}월`;
  if (!confirm(`${ym} 정산서를 ${gs.length}곳에 메일로 발송합니다.\n\n${gs.map(g => `${g.owner} <${g.to}>`).join("\n")}${noMail.length ? `\n\n이메일 없음(제외): ${noMail.join(", ")}` : ""}`)) return;

  const btn = document.getElementById("mailAllBtn"), st = document.getElementById("exportAllStatus");
  btn.disabled = true;
  const toB64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1]); r.onerror = rej; r.readAsDataURL(blob); });
  const sent = {}, failed = [];
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    st.textContent = `발송 중... (${i + 1}/${gs.length}) ${g.owner}`;
    try {
      const files = [];
      for (const p of g.plants) {
        const base = sanitizeFilename(`${ym} 직접PPA 전력거래대금 정산서_${p}`);
        const [pdf, wb] = await Promise.all([buildPdfBlobForPlant(p), buildWorkbookForPlant(p)]);
        const xlsx = new Blob([await wb.xlsx.writeBuffer()]);
        files.push({ name: base + ".pdf", mime: "application/pdf", base64: await toB64(pdf) });
        files.push({ name: base + ".xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", base64: await toB64(xlsx) });
      }
      const r = await gasCall("sendMail", { month: settleMonth, to: g.to, subject: `[${ym}] 직접 PPA 정산서 송부 (${g.owner})`, text: mailText(g.owner, cfg), plants: g.plants, files });
      if (!r.ok) throw new Error(/unknown action/.test(r.error) ? "Apps Script를 새 버전으로 재배포해야 합니다." : /permission|권한|MailApp/i.test(r.error) ? "메일 권한이 없습니다. 편집기에서 setupMail 을 실행해 승인하세요. (" + r.error + ")" : r.error);
      g.plants.forEach(p => { sent[p] = r.data && r.data.at || new Date().toISOString(); });
    } catch (e) { failed.push(`${g.owner}: ${e.message}`); }
  }
  if (Object.keys(sent).length) {
    const key = `genpay:${settleMonth}`, cur = Store.get(key, null);
    if (cur) await Store.set(key, Object.assign({}, cur, { mail: cfg, sent: Object.assign({}, cur.sent, sent) }));
  }
  st.textContent = `발송 완료 ${gs.length - failed.length}곳` + (failed.length ? ` · 실패 ${failed.length}곳` : "") + (noMail.length ? ` · 이메일 없음 ${noMail.length}곳` : "");
  if (failed.length) alert("발송 실패\n\n" + failed.join("\n"));
  btn.disabled = false;
}
