/* ============ GAS Web App API wrapper ============ */
// GAS_WEBAPP_URL이 비어있으면(js/config.js) 배포 전 상태이므로 경고만 남기고 조용히 실패한다.
// -> 로컬 상태만으로 나머지 기능(업로드/집계/미리보기/개별 다운로드)은 계속 동작한다.

// 로그인 토큰 (js/auth.js 가 저장). 서버가 "AUTH:" 오류를 주면 세션 만료 → 로그인 화면으로
const authToken_ = () => { try { return sessionStorage.getItem("settlement_token") || ""; } catch (e) { return ""; } };
function authFailed_(msg){
  if(!/AUTH:/.test(String(msg || ""))) return false;
  if(typeof logout === "function") logout("로그인 세션이 만료되었습니다. 다시 로그인하세요.");
  return true;
}

function gasConfigured_(){
  return typeof GAS_WEBAPP_URL === "string" && GAS_WEBAPP_URL.trim() !== "";
}

async function gasGet(action, params){
  if(!gasConfigured_()){
    console.warn(`[api] GAS_WEBAPP_URL이 설정되지 않아 ${action} 호출을 건너뜁니다.`);
    return null;
  }
  const url = new URL(GAS_WEBAPP_URL);
  url.searchParams.set("action", action);
  url.searchParams.set("token", authToken_());
  Object.entries(params||{}).forEach(([k,v])=> url.searchParams.set(k, v));
  try{
    const res = await fetch(url.toString());
    const json = await res.json();
    if(!json.ok){ authFailed_(json.error); throw new Error(json.error || "unknown GAS error"); }
    return json.data;
  }catch(err){
    console.error(`[api] ${action} 실패:`, err);
    return null;
  }
}

// 테스터 계정: 저장·발송 요청은 서버로 보내지 않고 성공한 것처럼 돌려준다 (화면 결과만 확인, 새로고침하면 사라짐)
const TESTER_PASS_ = ["me", "driveUsage"];
function testerFake_(action){
  if(typeof isTester !== "function" || !isTester() || TESTER_PASS_.includes(action)) return undefined;
  console.info(`[테스트 모드] ${action} 저장하지 않음`);
  if(action === "sendMail") return { at: new Date().toISOString().slice(0, 19).replace("T", " ") + " (테스트, 발송 안 함)", remaining: 0 };
  if(action === "savePdfs") return [];
  if(action === "logPerformance") return { performance: typeof perfState !== "undefined" ? perfState.rows : null };
  return { test: true };
}
async function gasPost(action, body){
  const fake = testerFake_(action); if(fake !== undefined) return fake;
  if(!gasConfigured_()){
    console.warn(`[api] GAS_WEBAPP_URL이 설정되지 않아 ${action} 호출을 건너뜁니다.`);
    return null;
  }
  try{
    // Apps Script doPost는 CORS preflight(OPTIONS)를 처리하지 못하므로
    // text/plain으로 보내 브라우저가 preflight를 생략하게 한다.
    const res = await fetch(GAS_WEBAPP_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, token: authToken_(), ...body })
    });
    const json = await res.json();
    if(!json.ok){ authFailed_(json.error); throw new Error(json.error || "unknown GAS error"); }
    return json.data;
  }catch(err){
    console.error(`[api] ${action} 실패:`, err);
    return null;
  }
}

// 로그인 직후 발전소·전기사용자·앱데이터·실적을 한 번에 (서버 왕복 4번 → 1번). 예전 서버면 null → 각자 따로 받음
const BOOT_SINCE = String(new Date().getFullYear() - 1) + "01";
let _bootPromise = null;
function bootData(){
  if(!_bootPromise) _bootPromise = gasGet("bootstrap", { since: BOOT_SINCE });
  return _bootPromise;
}
// 처음 한 번만 bootstrap 결과를 쓰고, 이후(저장 후 다시 받기 등)는 각자 요청
const _bootUsed = {};
async function bootPart(name){
  if(_bootUsed[name]) return null;
  _bootUsed[name] = true;
  const b = await bootData();
  return b && b[name] !== undefined ? b[name] : null;
}

async function fetchMaster(){
  const data = await gasGet("getMaster");
  masterData = data || {};
  return masterData;
}

async function fetchPerformanceHistory(plant){
  const data = await gasGet("getPerformanceHistory", { plant });
  return data || [];
}

// 연차별 월 실적 {연차: [12달 실적 합계]} — 이미 받은 실적(계약이행현황 perfState)으로 바로 계산, 없으면 서버
async function fetchYearlyGrid(plant){
  if(typeof perfState !== "undefined" && perfState.loaded && masterData && masterData[plant]){
    const ym = parseYm(masterData[plant]["계약일자"]); if(!ym) return {};
    const byM = {}; (perfState.rows || []).forEach(r => { if(r.plant === plant) byM[r.month] = r.generation; });
    const out = {};
    for(let k = 0; k < 20; k++) out[String(k + 1)] = Array.from({ length: 12 }, (_, pos) => { const t = ym.y * 12 + ym.m - 1 + k * 12 + pos, key = `${Math.floor(t / 12)}${String(t % 12 + 1).padStart(2, "0")}`; return key in byM ? byM[key] : null; });
    return out;
  }
  const data = await gasGet("getYearlyGrid", { plant });
  return data || {};
}

// 로그인은 실패 사유(아이디 없음/비밀번호 틀림/잠김)를 화면에 그대로 보여줘야 해서
// 실패 시 null로 뭉개버리는 gasPost 대신 직접 처리해 {ok, data, error}를 그대로 반환한다.
// 카카오 2단계 인증(verifyOtp/resendOtp/kakaoLink)도 로그인 전 단계라 같은 방식으로 보낸다
// redirect: 카카오 동의 후 돌아올 주소 (카카오 콘솔에 등록한 리다이렉트 URI 와 같아야 함)
function kakaoRedirect(){ return new URL("kakao.html", location.href.split(/[?#]/)[0]).href; }
async function login(id, pw){ return authPost({ action:"login", id, pw, redirect: kakaoRedirect() }); }
async function authPost(payload){
  if(!gasConfigured_()){
    return { ok:false, error:"GAS 연결이 설정되지 않았습니다." };
  }
  try{
    const res = await fetch(GAS_WEBAPP_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const json = await res.json();
    if(!json.ok) return { ok:false, error: String(json.error || "로그인 실패").replace(/^Error:\s*/, "") };
    return { ok:true, data: json.data };
  }catch(err){
    return { ok:false, error:"서버에 연결할 수 없습니다." };
  }
}

// 저장/삭제처럼 실패 사유(중복 키 등)를 화면에 보여줘야 하는 POST 용. {ok, data, error} 를 그대로 돌려준다.
async function gasCall(action, body){
  const fake = testerFake_(action); if(fake !== undefined) return { ok:true, data: fake };
  if(!gasConfigured_()) return { ok:false, error:"GAS 연결이 설정되지 않았습니다." };
  try{
    const res = await fetch(GAS_WEBAPP_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action, token: authToken_(), ...body })
    });
    const json = await res.json();
    if(!json.ok){ authFailed_(json.error); return { ok:false, error: String(json.error || "저장 실패").replace(/^Error:\s*/, "") }; }
    return { ok:true, data: json.data };
  }catch(err){
    return { ok:false, error:"서버에 연결할 수 없습니다." };
  }
}

async function fetchAdjustments(month, plant){
  const data = await gasGet("getAdjustments", { month, plant });
  return data || { 전월차액:0, 전월미지급액:0, 기타정산:0 };
}

async function saveAdjustments(month, plant, prevDiff, prevUnpaid, otherSettle){
  return gasPost("saveAdjustments", { month, plant, prevDiff, prevUnpaid, otherSettle });
}

async function logPerformance(month, rows){
  const data = await gasPost("logPerformance", { month, rows });
  if(data && data.cumulative) cumulativeSupplyByPlant = data.cumulative;
  return data;
}
