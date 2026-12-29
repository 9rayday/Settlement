/* ============ 권한관리 (#page-admin-users, 관리자만) ============
 * 계정 목록 · 권한 변경 · 잠금 해제 · 비밀번호 초기화 · 계정 추가/삭제. 저장은 GAS "관리자" 탭 (gas/Code.gs listUsers_/saveUser_/…).
 * 시트 "관리자" 탭의 "권한" 칸을 직접 고쳐도 된다 (다음 로그인부터 반영).
 */
const USER_ROLES = ["관리자", "정산담당자", "실무담당자", "테스터"];
const usersState = { list: null, msg: "", drive: null };

// 구글 드라이브 용량 바 (정산서 PDF를 저장하면 서버가 갱신, gas/Code.gs driveUsage_)
const fmtBytes = b => { const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; b = Number(b) || 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return (i ? b.toFixed(b < 10 ? 2 : 1) : b) + " " + u[i]; };
function driveUsageHtml(d) {
  if (!d) return `<div class="drive-usage-head"><span>구글 드라이브 용량</span><span class="perf-sub">불러오는 중...</span></div><div class="drive-bar"><span style="width:0"></span></div>`;
  if (d.error) return `<div class="drive-usage-head"><span>구글 드라이브 용량</span><span class="perf-sub">${uEsc(d.error)}</span></div>`;
  const unlimited = !(d.limit > 0), pct = unlimited ? 0 : Math.min(100, d.used / d.limit * 100);
  const lvl = pct >= 90 ? " bad" : pct >= 75 ? " warn" : "";
  return `<div class="drive-usage-head"><span>구글 드라이브 용량</span>
      <span><b>${unlimited ? "무제한" : pct.toFixed(1) + "%"}</b> · ${fmtBytes(d.used)}${unlimited ? "" : " / " + fmtBytes(d.limit)}${d.at ? ` <span class="perf-sub">(${uEsc(d.at)} 기준)</span>` : ""}</span></div>
    <div class="drive-bar${lvl}"><span style="width:${pct.toFixed(2)}%"></span></div>`;
}
async function loadDriveUsage() {
  const r = await gasCall("driveUsage", {});
  usersState.drive = r.ok ? r.data : { error: /unknown action/.test(r.error) ? "Apps Script를 새 버전으로 재배포하면 표시됩니다." : r.error };
  const el = document.getElementById("driveUsage"); if (el) el.innerHTML = driveUsageHtml(usersState.drive);
}
// 정산서가 드라이브에 저장되면 다시 읽는다
if (typeof Drive !== "undefined") Drive.onStatus(s => { if (s.state === "done" && typeof can === "function" && can("admin")) loadDriveUsage(); });
const uEsc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function usersCall(action, body) {
  const r = await gasCall(action, body || {});
  if (!r.ok) { usersState.msg = "⚠ " + r.error; renderUsersPage(true); return null; }
  usersState.list = r.data; return r.data;
}

async function renderUsersPage(keep) {
  const host = document.getElementById("usersPage"); if (!host) return;
  if (!can("admin")) { host.innerHTML = `<div class="card"><div class="empty">관리자 전용</div></div>`; return; }
  if (!usersState.list && !keep) { host.innerHTML = `<div class="card"><div class="empty">불러오는 중...</div></div>`; await usersCall("listUsers"); }
  const list = usersState.list || [];
  const roleSel = (u) => `<select class="u-role" data-id="${uEsc(u.id)}"${u.master ? " disabled" : ""}>
      <option value=""${!u.role ? " selected" : ""}>조회 (권한 없음)</option>${USER_ROLES.map(r => `<option${u.role === r ? " selected" : ""}>${r}</option>`).join("")}</select>`;
  host.innerHTML = `
    <div class="card drive-usage" id="driveUsage">${driveUsageHtml(usersState.drive)}</div>
    <div class="card">
      <h2>계정 · 권한</h2>
      ${usersState.msg ? `<div class="notice ${usersState.msg.startsWith("⚠") ? "bad" : "warn"}">${uEsc(usersState.msg)}</div>` : ""}
      <div class="table-wrap"><table class="grid users-table">
        <tr><th>아이디</th><th>이름</th><th>권한</th><th>상태</th><th>카카오</th><th>최근 로그인</th><th></th></tr>
        ${list.map(u => `<tr>
          <td>${uEsc(u.id)}${u.master ? ' <span class="tag">마스터</span>' : ""}</td>
          <td><input class="u-name" data-id="${uEsc(u.id)}" value="${uEsc(u.name)}"></td>
          <td>${roleSel(u)}</td>
          <td>${u.locked ? '<span class="tag bad">잠김</span>' : (u.fails ? `정상 <span class="perf-sub">오류 ${u.fails}/5</span>` : "정상")}</td>
          <td>${u.otpOff ? '<span class="tag">2단계 끔</span>' : u.kakao ? uEsc(u.kakao.replace(/ #[0-9]+$/, "")) : "-"}</td>
          <td>${uEsc(u.lastLogin || "-")}</td>
          <td class="u-actions"><button class="btn secondary u-save" data-id="${uEsc(u.id)}">저장</button>
            ${u.locked ? `<button class="btn accent u-unlock" data-id="${uEsc(u.id)}">잠금 해제</button>` : ""}
            ${u.kakao ? `<button class="btn secondary u-kakao" data-id="${uEsc(u.id)}">카카오 해제</button>` : ""}
            <button class="btn secondary u-pw" data-id="${uEsc(u.id)}">비밀번호 초기화</button>
            ${u.master ? "" : `<button class="btn secondary u-del" data-id="${uEsc(u.id)}">삭제</button>`}</td></tr>`).join("")}
      </table></div>
    </div>
    <div class="card">
      <h2>계정 추가</h2>
      <div class="adj-grid">
        <div class="adj-item"><label class="adj-label">아이디</label><input id="nuId" placeholder="영문·숫자 3자 이상"></div>
        <div class="adj-item"><label class="adj-label">이름</label><input id="nuName"></div>
        <div class="adj-item"><label class="adj-label">권한</label><select id="nuRole"><option value="">조회 (권한 없음)</option>${USER_ROLES.map(r => `<option${r === "실무담당자" ? " selected" : ""}>${r}</option>`).join("")}</select></div>
        <div class="adj-item"><label class="adj-label">초기 비밀번호</label><input id="nuPw" type="password" placeholder="6자 이상"></div>
      </div>
      <div class="row" style="margin-top:10px"><button class="btn accent" id="nuAdd">계정 추가</button></div>
    </div>`;
  if (!usersState.drive) loadDriveUsage();
  const val = (cls, id) => { const el = host.querySelector(`.${cls}[data-id="${CSS.escape(id)}"]`); return el ? el.value : undefined; };
  host.querySelectorAll(".u-save").forEach(b => b.onclick = async () => {
    const id = b.dataset.id;
    if (await usersCall("saveUser", { user: { id, name: val("u-name", id), role: val("u-role", id) } })) { usersState.msg = `${id} 저장 완료 (해당 사용자는 다시 로그인하면 반영)`; renderUsersPage(true); }
  });
  host.querySelectorAll(".u-unlock").forEach(b => b.onclick = async () => {
    if (await usersCall("unlockUser", { id: b.dataset.id })) { usersState.msg = `${b.dataset.id} 잠금 해제 완료`; renderUsersPage(true); }
  });
  host.querySelectorAll(".u-pw").forEach(b => b.onclick = async () => {
    const pw = prompt(`${b.dataset.id} 의 새 비밀번호 (6자 이상)`); if (!pw) return;
    if (await usersCall("saveUser", { user: { id: b.dataset.id, password: pw } })) { usersState.msg = `${b.dataset.id} 비밀번호 초기화 완료 (잠금도 해제됨)`; renderUsersPage(true); }
  });
  host.querySelectorAll(".u-kakao").forEach(b => b.onclick = async () => {
    if (!confirm(`${b.dataset.id} 의 카카오 연결을 해제할까요? (다음 로그인 때 다시 연결)`)) return;
    if (await usersCall("kakaoUnlink", { id: b.dataset.id })) { usersState.msg = `${b.dataset.id} 카카오 연결 해제 완료`; renderUsersPage(true); }
  });
  host.querySelectorAll(".u-del").forEach(b => b.onclick = async () => {
    if (!confirm(`${b.dataset.id} 계정을 삭제할까요?`)) return;
    if (await usersCall("deleteUser", { id: b.dataset.id })) { usersState.msg = `${b.dataset.id} 삭제 완료`; renderUsersPage(true); }
  });
  document.getElementById("nuAdd").onclick = async () => {
    const user = { id: document.getElementById("nuId").value.trim(), name: document.getElementById("nuName").value.trim(), role: document.getElementById("nuRole").value, password: document.getElementById("nuPw").value };
    if (await usersCall("saveUser", { isNew: true, user })) { usersState.msg = `${user.id} 계정 추가 완료`; renderUsersPage(true); }
  };
}
