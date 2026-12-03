/* ============ 업로드 파서 + 부하구분 (브라우저/Node 공용, DOM 비의존) ============ */
(function (root) {
  const P = {};

  /* ---------- 부하구분 ----------
   * 월별 시간대 요금표(한전 계시별 요금제, 24시간 × 12개월). L=경부하 M=중간부하 H=최대부하
   * 일요일·공휴일 = 전 시간 경부하, 토요일 = 최대부하 시간은 중간부하로 낮춤 (엑셀 "참고 1" 로직과 동일)
   */
  P.TARIFF = ["LLLLLLLLMHHHMMMMHHHMMMLL","LLLLLLLLMHHHMMMMHHHMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL",
    "LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL",
    "LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMMMHMHHHHHMMMMLL","LLLLLLLLMHHHMMMMHHHMMMLL","LLLLLLLLMHHHMMMMHHHMMMLL"];
  const NAME = { L: "경부하", M: "중간부하", H: "최대부하" };

  // 관공서 공휴일(대체공휴일 포함). 해마다 갱신 필요 → 화면에서 수정/추가할 수 있게 한다.
  P.HOLIDAYS = {
    2026: ["01-01","02-16","02-17","02-18","03-01","03-02","05-05","05-24","05-25","06-03","06-06","08-15","08-17",
           "09-24","09-25","09-26","10-03","10-05","10-09","12-25"]
  };

  P.dayType = function (dateStr, holidays) { // dateStr: YYYY-MM-DD → "공"|"토"|"평"
    const [y, m, d] = dateStr.split("-").map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const hol = (holidays || P.HOLIDAYS[y] || []).indexOf(dateStr.slice(5)) >= 0;
    if (dow === 0 || hol) return "공";
    return dow === 6 ? "토" : "평";
  };

  P.loadClasses = function (dateStr, holidays) { // 24개 (0시~23시 = 해당 시각에 시작하는 1시간)
    const mon = Number(dateStr.slice(5, 7)) - 1;
    const t = P.dayType(dateStr, holidays);
    const table = (P.tariffFor && P.tariffFor(dateStr)) || P.TARIFF; // 날짜별 부하 테이블 버전 (js/tariff.js 가 지정)
    const out = [];
    for (let h = 0; h < 24; h++) {
      let c = table[mon][h];
      if (t === "공") c = "L"; else if (t === "토" && c === "H") c = "M";
      out.push(NAME[c]);
    }
    return out;
  };

  /* ---------- 고객 15분 사용량 (.xls 확장자지만 실제로는 HTML 표) ----------
   * 행: 날짜 + 96칸(00:15 … 24:00, 각 칸은 직전 15분 kWh) + 합계. 1시간 = 연속 4칸 합.
   * 반환: { usage: {YYYY-MM-DD: [24]}, dates:[...], warnings:[] }
   */
  P.parseAmiHtml = function (text) {
    // 엑셀에서 열어 그냥 저장(웹 페이지 형식)하면 숫자는 옆의 "○○.files" 폴더로 빠지고 이 파일엔 틀만 남는다
    if (/<frameset|c_rgszSh|\.files\/sheet\d+\.htm/i.test(text) && !/<t[dh][^>]*>\s*\d{4}[.\-/]\d{2}[.\-/]\d{2}\s*<\/t[dh]>/i.test(text))
      return { usage: {}, dates: [], warnings: ["엑셀에서 '웹 페이지' 형식으로 다시 저장된 파일이라 사용량 숫자가 들어 있지 않습니다. 엑셀에서 [다른 이름으로 저장 → Excel 통합 문서(.xlsx)]로 저장해 올리거나 한전 원본 파일을 올려주세요."] };
    const body = text.slice(Math.max(0, text.indexOf("</colgroup>")));
    const cells = (body.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || [])
      .map(c => c.replace(/<[^>]+>|&nbsp;/gi, " ").replace(/\s+/g, " ").trim());
    return P.parseAmiCells(cells);
  };
  // 엑셀(.xlsx/.xls)로 저장한 사용량 파일: rows = 시트의 행 배열 (SheetJS sheet_to_json header:1, cellDates)
  P.parseAmiRows = function (rows) {
    const pad = n => String(n).padStart(2, "0");
    const cell = v => v instanceof Date ? `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}` : v == null ? "" : String(v).trim();
    return P.parseAmiCells([].concat(...(rows || []).map(r => (r || []).map(cell))));
  };
  // 칸 목록(왼쪽→오른쪽, 위→아래): 날짜 칸 다음 96칸 = 15분 값, 그다음 = 합계
  P.parseAmiCells = function (cells) {
    const usage = {}, warnings = [];
    for (let i = 0; i < cells.length; i++) {
      const m = /^(\d{4})[.\-/](\d{2})[.\-/](\d{2})$/.exec(cells[i]);
      if (!m) continue;
      const date = `${m[1]}-${m[2]}-${m[3]}`;
      const raw = cells.slice(i + 1, i + 97);
      if (raw.length < 96) { warnings.push(`${date}: 15분 데이터가 96칸이 아닙니다.`); continue; }
      const slots = raw.map(v => (v === "" ? NaN : parseFloat(String(v).replace(/,/g, ""))));
      // 15분 칸 일부만 빈 시간은 있는 칸만 더한다 (엑셀 정산서·파일 합계와 같은 방식). 4칸 모두 빈 시간만 null(미수신) + 경고.
      const hours = [], gapHours = [], partHours = [];
      for (let h = 0; h < 24; h++) {
        const q = slots.slice(4*h, 4*h + 4);
        if (q.every(isNaN)) { hours.push(null); gapHours.push(h); }
        else { if (q.some(isNaN)) partHours.push(h); hours.push(q.reduce((a, b) => a + (isNaN(b) ? 0 : b), 0)); }
      }
      if (gapHours.length) warnings.push(`${date}: 미수신 구간 있음 (${gapHours.length}시간: ${gapHours.map(h => h + "시").join(", ")})`);
      if (partHours.length) warnings.push(`${date}: 15분 일부 미수신 (${partHours.map(h => h + "시").join(", ")}) — 있는 값만 합산`);
      if (!gapHours.length) {
        const sum = parseFloat(String(cells[i + 97]).replace(/,/g, ""));
        const calc = slots.reduce((a, b) => a + (isNaN(b) ? 0 : b), 0);
        if (!isNaN(sum) && Math.abs(sum - calc) > 0.5) warnings.push(`${date}: 합계 불일치 (파일 ${sum} / 계산 ${calc.toFixed(2)})`);
      }
      usage[date] = hours;
      i += 97;
    }
    const dates = Object.keys(usage).sort();
    if (!dates.length) warnings.push("날짜 행을 찾지 못했습니다. 한전 파워플래너 15분 사용량 파일이 맞는지 확인하세요.");
    return { usage, dates, warnings };
  };

  /* 정산월(YYYYMM)의 모든 날짜 중 사용량이 없는 날짜 */
  P.missingDates = function (month, dateList) {
    const y = Number(month.slice(0, 4)), m = Number(month.slice(4, 6));
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const have = new Set(dateList), out = [];
    for (let d = 1; d <= n; d++) { const s = `${y}-${String(m).padStart(2,"0")}-${String(d).padStart(2,"0")}`; if (!have.has(s)) out.push(s); }
    return out;
  };

  /* ---------- KPX 직접전력거래량 (sheet_to_json 행 배열) ----------
   * 반환: { groups: { 소비계약신청번호(없으면 신청번호): { month, plants:{발전기명:{id,gen:{date:[24] kWh}}}, usageMwh:{date:[24]} , consumeAppNos:Set } } }
   * 발전량(MWh) → kWh ×1000. 시간 0~23.
   */
  const toNum = v => { const n = parseFloat(String(v == null ? "" : v).replace(/,/g, "")); return isNaN(n) ? 0 : n; };
  const dateKey = v => { const d = String(v).replace(/[^0-9]/g, ""); return `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`; };

  // 정산 제외 행 (정산여부 컬럼): 그 시간 그 발전기는 매칭 발전량 K 에서 뺀다.
  // 가정산 파일은 모든 행이 "비대상"이므로, 같은 그룹에 "대상" 행이 있을 때만 제외로 본다.
  const isExcluded = v => /^(N|NO|X|미정산|제외|미대상|아니오|비대상)$/i.test(String(v == null ? "" : v).trim());
  const isIncluded = v => /^(Y|YES|O|정산|대상)$/i.test(String(v == null ? "" : v).trim());
  const pickKey = (r, names) => names.find(n => r[n] !== undefined && r[n] !== null && r[n] !== "");
  P.parseKpxRows = function (rows) {
    const groups = {}; const warnings = [];
    rows.forEach(r => {
      const app = String(r["소비계약신청번호"] || r["신청번호"] || "").trim(); // 그룹 = 소비계약신청번호
      const plant = String(r["발전기명"] || "").trim();
      if (!app || !plant) return;
      const date = dateKey(r["거래일자"]); const h = Math.round(toNum(r["시간"]));
      if (h < 0 || h > 23) { warnings.push(`시간 값 이상: ${date} ${r["시간"]}`); return; }
      const g = groups[app] || (groups[app] = { app, month: date.slice(0,4) + date.slice(5,7), plants: {}, kpxUsage: {}, kpxSupply: {}, consumeAppNos: new Set(), supplyAppNos: new Set(), lossRate: null, hasPpa: false });
      const pl = g.plants[plant] || (g.plants[plant] = { id: r["발전기ID"], supplyAppNo: r["공급계약신청번호"], gen: {}, kpxSupply: {}, ppaGen: {}, excluded: {} });
      (pl.gen[date] || (pl.gen[date] = new Array(24).fill(0)))[h] += toNum(r["발전량(MWh)"]) * 1000;
      // PPA발전량 = 정산에 쓰는 발전량 K (시간대별 정산은 발전량과 같고, 월간균등은 균등값)
      const ppaKey = pickKey(r, ["PPA발전량(MWh)", "균등발전량(MWh)"]);
      if (ppaKey) { g.ppaSum = (g.ppaSum || 0) + toNum(r[ppaKey]); (pl.ppaGen[date] || (pl.ppaGen[date] = new Array(24).fill(0)))[h] += toNum(r[ppaKey]) * 1000; }
      if (isIncluded(r["정산여부"])) g.anyIncluded = true;
      if (!g.settleMethod && r["정산방식"]) g.settleMethod = String(r["정산방식"]).trim();
      if (isExcluded(r["정산여부"])) (pl.excluded[date] || (pl.excluded[date] = new Array(24).fill(false)))[h] = true;
      if (g.lossRate === null && toNum(r["손실률(%)"]) > 0) g.lossRate = toNum(r["손실률(%)"]) / 100;
      (pl.kpxSupply[date] || (pl.kpxSupply[date] = new Array(24).fill(0)))[h] += toNum(r["재생E공급량(MWh)"]) * 1000;
      if (r["소비계약신청번호"]) g.consumeAppNos.add(String(r["소비계약신청번호"]));
      if (r["공급계약신청번호"]) g.supplyAppNos.add(String(r["공급계약신청번호"]));
      // 전기사용량은 발전소마다 같은 값이 반복되므로 (날짜,시간) 당 한 번만 기록
      const u = g.kpxUsage[date] || (g.kpxUsage[date] = new Array(24).fill(null));
      if (u[h] === null) u[h] = toNum(r["전기사용량(MWh)"]) * 1000;
    });
    // PPA발전량 컬럼이 있어도 비어(0) 있으면 발전량을 쓴다
    Object.values(groups).forEach(g => {
      g.hasPpa = (g.ppaSum || 0) > 0;
      if (!g.anyIncluded) Object.values(g.plants).forEach(pl => { pl.excluded = {}; });
    });
    return { groups, warnings };
  };

  /* ---------- 엔진 입력 만들기 ----------
   * group: parseKpxRows 의 그룹, ami: parseAmiHtml 결과(없으면 사용량=발전량 합 간주 = 엑셀 가정산 방식)
   */
  P.buildDays = function (group, ami, holidays) {
    const dates = new Set();
    Object.values(group.plants).forEach(p => Object.keys(p.gen).forEach(d => dates.add(d)));
    return Array.from(dates).sort().map(date => {
      const gen = {}, supply = {}, actGen = {};
      Object.keys(group.plants).forEach(p => {
        const pl = group.plants[p], zero = new Array(24).fill(0), ex = (pl.excluded || {})[date];
        actGen[p] = pl.gen[date] || zero; // 실측 발전량 J
        const k = group.hasPpa ? ((pl.ppaGen || {})[date] || zero) : actGen[p]; // 매칭 발전량 K
        gen[p] = ex ? k.map((v, h) => ex[h] ? 0 : v) : k;
        supply[p] = pl.kpxSupply[date] || zero; // KPX 재생E공급량 (검증용)
      });
      const u = ami && ami.usage[date] ? ami.usage[date] : null;
      const gaps = u ? u.map((v, h) => v === null ? h : -1).filter(h => h >= 0) : (ami ? "all" : []);
      return { date, load: P.loadClasses(date, holidays), usage: u, gaps, gen, actGen, supply, kpxUsage: group.kpxUsage[date] || null };
    });
  };

  /* 사용량 U 정하기 (발전사업자·전기사용자 공통): KPX 전기사용량(확정 파일) → 고객 AMI(가정산) → 없음(U = K, 가정산 간주)
   * 확정 파일의 전기사용량이 공식 값이다 (오차정산서 엑셀도 확정 = KPX, 가정산 = AMI). 가정산 KPX 파일은 전기사용량이 0이라 AMI 를 쓴다.
   * 빈 시간은 다른 쪽 값으로 채운다.
   * days 의 usage 를 바꾸고 { source: "ami"|"kpx"|"none", amiMissing: [날짜], amiIgnored } 반환
   */
  P.resolveUsage = function (days, ami) {
    const kpxOk = days.some(d => (d.kpxUsage || []).some(v => v > 0));
    const amiMissing = [];
    days.forEach(d => {
      const k = kpxOk ? d.kpxUsage : null;
      const a = ami ? ami.usage[d.date] : null;
      if (ami && !kpxOk && !a) amiMissing.push(d.date);
      if (k) d.usage = k.map((v, h) => v == null ? (a ? a[h] : null) : v);
      else d.usage = a ? a.slice() : null;
      if (d.usage && d.usage.some(v => v == null)) d.usage = d.usage.map((v, h) => v == null ? Object.values(d.gen).reduce((t, arr) => t + (arr[h] || 0), 0) : v);
    });
    return { source: kpxOk ? "kpx" : ami ? "ami" : "none", amiMissing, amiIgnored: !!(kpxOk && ami) };
  };

  if (typeof module !== "undefined" && module.exports) module.exports = P; else root.Parsers = P;
})(typeof window !== "undefined" ? window : globalThis);
