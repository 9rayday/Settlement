let _appInited = false;

function initApp(){
  if(_appInited) return; // 로그인 성공 시 checkAuth()가 다시 부를 수 있어 중복 초기화 방지
  _appInited = true;

  initNav(); // 사이드 메뉴 (js/nav.js)
  initHeader(); // 헤더: 정산월·사용자·알림·로그아웃·자동 로그아웃 (js/header.js)

  initUploadZone();
  document.getElementById("mailAllBtn").addEventListener("click", mailSendAll); // 정산서 메일 일괄발송 (js/mail.js)
  document.getElementById("genCalcBtn").addEventListener("click", genCalculate); // 발전대금 계산 (js/invoice.js)
  document.getElementById("exportBtn").addEventListener("click", exportSinglePlantExcel);
  document.getElementById("pdfBtn").addEventListener("click", exportSinglePlantPdf);
  document.getElementById("exportAllBtn").addEventListener("click", exportAllPlants);

  initBilling().catch(err=> console.error("[main] 수요기업 청구 모듈 초기화 실패:", err));
  // 발전소(마스터 = masterData)와 전기사용자 등록 정보를 함께 불러온다 (탭0)
  initRegistry().then(()=> initPerformance()).catch(err=> console.error("[main] 등록 정보/계약이행현황 조회 실패:", err)); // 계약이행현황은 등록 정보가 있어야 계산
}

document.addEventListener("DOMContentLoaded", ()=>{
  document.getElementById("loginBtn").addEventListener("click", handleLogin);
  document.getElementById("loginPw").addEventListener("keydown", e=>{ if(e.key==="Enter") handleLogin(); });
  document.getElementById("pwToggleBtn").addEventListener("click", togglePasswordVisibility);
  document.getElementById("otpBtn").addEventListener("click", handleOtp);
  document.getElementById("otpCode").addEventListener("keydown", e=>{ if(e.key==="Enter") handleOtp(); });
  document.getElementById("otpCode").addEventListener("input", e=>{ e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6); if(e.target.value.length === 6) handleOtp(); });
  document.getElementById("otpResend").addEventListener("click", handleResend);
  document.getElementById("stepBack").addEventListener("click", ()=>{ loginErr(""); showLoginStep("pwStep"); });
  document.getElementById("linkBack").addEventListener("click", ()=>{ loginErr(""); showLoginStep("pwStep"); });

  if(checkAuth()) initApp();
  else handleKakaoReturn();
});
