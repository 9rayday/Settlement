/* ============ 앱데이터 저장소 (GAS "앱데이터" 탭 + localStorage 캐시) ============
 * 수요기업 청구 모듈의 월별 요율 / 발전소 / 계약 / 청구 기록을 JSON 으로 보관한다.
 * GAS 연결이 없거나 실패하면 이 브라우저(localStorage)에만 저장되고 화면에 그 사실을 알린다.
 * 로그인 때는 작년 1월 이후 정산 데이터와 설정만 받고, 더 지난 연도는 그 연도를 볼 때 ensureYear 로 받는다.
 */
const Store = (function () {
  const LS = "settlement.store.v1";
  let data = {};
  let remoteOk = false;
  let loadedFrom = null; // 서버에서 받은 정산 데이터의 시작 월 (YYYYMM)

  // 키의 기준 월 (서버 gas/Code.gs storeYm_ 와 같게): 정산 데이터만, 설정 키는 null
  function keyYm(key) {
    let m = /^(?:bill|carry|recx):(\d{6})/.exec(key) || /^(?:genpay|smp):(\d{6})/.exec(key);
    if (m) return m[1];
    m = /^recset:.*:\d{6}-(\d{6})$/.exec(key);
    return m ? m[1] : null;
  }
  function readLocal() { try { return JSON.parse(localStorage.getItem(LS) || "{}"); } catch (e) { return {}; } }
  function writeLocal() { if (typeof isTester === "function" && isTester()) return; /* 테스터: 이 탭 메모리에만 */ try { localStorage.setItem(LS, JSON.stringify(data)); } catch (e) { /* 저장 불가 환경 */ } }

  async function load() {
    data = readLocal();
    const since = String(new Date().getFullYear() - 1) + "01";
    const pre = typeof bootPart === "function" ? await bootPart("store") : null; // 로그인 직후 한 번에 받은 값
    const remote = pre || await gasGet("getStoreAll", { since }); // 실패 시 null
    remoteOk = remote !== null;
    if (remote) {
      // 서버에서 지운 정산 데이터가 이 브라우저 캐시에 남아 다시 보이지 않도록, 받은 범위 안의 키는 서버 값으로 맞춘다
      Object.keys(data).forEach(k => { const ym = keyYm(k); if (!(k in remote) && (ym == null || ym >= since)) delete data[k]; });
      Object.keys(remote).forEach(k => { data[k] = remote[k]; }); writeLocal(); loadedFrom = since;
    }
    return remoteOk;
  }
  // 그 연도(YYYY) 데이터가 아직 없으면 서버에서 받는다. 받았으면 true
  async function ensureYear(year) {
    if (!remoteOk || !loadedFrom) return false;
    const from = String(year) + "01";
    if (from >= loadedFrom) return false;
    const y = Number(loadedFrom.slice(0, 4)), m = Number(loadedFrom.slice(4)) - 1;
    const to = m ? `${y}${String(m).padStart(2, "0")}` : `${y - 1}12`;
    const remote = await gasGet("getStoreRange", { from, to });
    if (!remote) return false;
    Object.keys(remote).forEach(k => { data[k] = remote[k]; }); writeLocal(); loadedFrom = from;
    return true;
  }
  // 발전사업자 정산(genpay:YYYYMM)은 발전소별로 칸을 나눠 저장한다 (시트 한 칸 5만자 제한 → 발전소 수 제한 없음)
  //   genpay:YYYYMM          = { site, savedAt, …, parts: [발전소명…] }  (plants 없이)
  //   genpay:YYYYMM#<발전소>  = 그 발전소 기록
  // 읽을 때는 예전처럼 { plants: {…} } 로 합쳐 준다. 예전 한 칸 형식도 그대로 읽고, 다음 저장 때 나눈 형식으로 바뀐다.
  const SPLIT_RE = /^genpay:\d{6}$/, PART_RE = /^genpay:\d{6}#/;
  const partKey = (key, plant) => key + "#" + plant;
  function expand(key, value) { // → [[key, JSON문자열], …]
    if (!SPLIT_RE.test(key) || !value || typeof value !== "object" || !value.plants) return [[key, JSON.stringify(value)]];
    const names = Object.keys(value.plants), meta = Object.assign({}, value, { parts: names });
    delete meta.plants;
    return [[key, JSON.stringify(meta)]].concat(names.map(n => [partKey(key, n), JSON.stringify(value.plants[n])]));
  }
  function get(key, fallback) {
    if (!(key in data)) return fallback;
    let v;
    try { v = JSON.parse(data[key]); } catch (e) { return fallback; }
    if (SPLIT_RE.test(key) && v && Array.isArray(v.parts)) {
      const plants = {};
      v.parts.forEach(n => { const k = partKey(key, n); if (k in data) try { plants[n] = JSON.parse(data[k]); } catch (e) { /* 깨진 칸은 건너뜀 */ } });
      v = Object.assign({}, v, { plants }); delete v.parts;
    }
    return v;
  }
  function keys(prefix) { return Object.keys(data).filter(k => k.indexOf(prefix) === 0 && !PART_RE.test(k)).sort(); }
  // 키별 쓰기 권한 (서버 gas/Code.gs storePerm_ 과 같게)
  function permOf(key) {
    if (/^(netrate:|touver:|holidays|market:|rates:|recw$|reccfg$|smp:)/.test(key)) return "rates";
    if (/^(bill:|carry:|genpay:|recx:|recset:)/.test(key)) return "settle";
    if (/^recgrp:/.test(key)) return "contract";
    return null;
  }
  // 반환: "remote" | "local" | "denied"
  async function set(key, value) {
    const p = permOf(key);
    if (typeof requirePerm === "function" && p && !requirePerm(p)) return "denied";
    if (SPLIT_RE.test(key)) return setMany([[key, value]]);
    data[key] = JSON.stringify(value);
    // 시트 한 칸 5만자 제한: 정산서 보관함용 재료(snap)가 크면 시간대 그래프 → 재료 전체 순으로 덜어낸다
    if (data[key].length > 48000 && value && value.snap) {
      const v = Object.assign({}, value, { snap: Object.assign({}, value.snap, { match: Object.assign({}, value.snap.match, { byHour: null }) }) });
      data[key] = JSON.stringify(v);
      if (data[key].length > 48000) { delete v.snap; data[key] = JSON.stringify(v); }
    }
    writeLocal();
    const r = await gasPost("saveStore", { key, value: data[key] });
    return r ? "remote" : "local";
  }
  // 여러 키를 서버 왕복 한 번에 저장: pairs = [[key, value], ...] (같은 키는 마지막 값)
  async function setMany(pairs) {
    pairs = (pairs || []).filter(p => p && p[0]);
    if (!pairs.length) return "remote";
    for (const [key] of pairs) { const p = permOf(key); if (typeof requirePerm === "function" && p && !requirePerm(p)) return "denied"; }
    const changed = new Set();
    pairs.forEach(([key, value]) => expand(key, value).forEach(([k, v]) => {
      if (k !== key && data[k] === v) return; // 바뀌지 않은 발전소 칸은 다시 보내지 않음
      data[k] = v; changed.add(k);
    }));
    writeLocal();
    const items = [...changed].map(key => ({ key, value: data[key] }));
    const r = await gasPost("saveStoreMany", { items });
    return r ? "remote" : "local";
  }
  return { load, ensureYear, get, set, setMany, keys, isRemote: () => remoteOk, loadedFrom: () => loadedFrom };
})();
