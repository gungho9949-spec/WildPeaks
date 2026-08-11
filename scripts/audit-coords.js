/**
 * 전체 산 좌표 감사 스크립트 (3,374개)
 *
 * 실행:
 *   KAKAO_REST_KEY=키 node scripts/audit-coords.js
 *
 * 출력:
 *   raw/coord-audit.json  — 전체 결과 캐시 (재실행 시 재사용)
 *   raw/coord-errors.json — 500m 이상 오차 목록 (재지오코딩 입력용)
 *
 * 중단 후 재실행 시 캐시에서 이어서 진행합니다.
 */

const fs = require('fs');
const path = require('path');

const MOUNTAINS_FILE = path.join(__dirname, '..', 'data', 'mountains.js');
const AUDIT_CACHE    = path.join(__dirname, '..', 'raw', 'coord-audit.json');
const ERROR_OUT      = path.join(__dirname, '..', 'raw', 'coord-errors.json');
const ERROR_THRESHOLD_KM = 0.5;
const DELAY_MS = 220;

function loadMountains() {
  const code = fs.readFileSync(MOUNTAINS_FILE, 'utf-8');
  const sandbox = {};
  new Function('exports', code.replace('const MOUNTAINS', 'exports.MOUNTAINS'))(sandbox);
  return sandbox.MOUNTAINS;
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function buildQuery(name, region) {
  const parts = (region.match(/([가-힣]+[시군구])/g) || []).slice(0, 2);
  return name + (parts.length ? ' ' + parts.join(' ') : '');
}

async function kakaoKeyword(key, query) {
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}&size=5`;
  const res = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return data.documents || [];
}

async function auditOne(key, mountain) {
  const query = buildQuery(mountain.name, mountain.region);
  try {
    await sleep(DELAY_MS);
    const docs = await kakaoKeyword(key, query);
    if (!docs.length) {
      return { id: mountain.id, name: mountain.name, region: mountain.region,
               storedLat: mountain.lat, storedLng: mountain.lng,
               query, status: 'NO_RESULT', distKm: null };
    }
    const d = docs[0];
    const kLat = parseFloat(d.y), kLng = parseFloat(d.x);
    const distKm = Math.round(haversineKm(mountain.lat, mountain.lng, kLat, kLng) * 1000) / 1000;
    return {
      id: mountain.id, name: mountain.name, region: mountain.region,
      storedLat: mountain.lat, storedLng: mountain.lng,
      query, status: 'OK', distKm,
      kakaoLat: kLat, kakaoLng: kLng,
      kakaoPlace: d.place_name, kakaoCategory: d.category_name,
    };
  } catch (e) {
    return { id: mountain.id, name: mountain.name, region: mountain.region,
             storedLat: mountain.lat, storedLng: mountain.lng,
             query, status: 'ERROR', error: e.message, distKm: null };
  }
}

async function main() {
  const key = process.env.KAKAO_REST_KEY;
  if (!key) { console.error('❌ KAKAO_REST_KEY 필요'); process.exit(1); }

  const mountains = loadMountains();
  console.log(`\n총 ${mountains.length}개 산 로드됨`);

  // 기존 캐시 로드 (중단 재개용)
  const cache = fs.existsSync(AUDIT_CACHE)
    ? JSON.parse(fs.readFileSync(AUDIT_CACHE, 'utf-8'))
    : {};
  const cachedCount = Object.keys(cache).length;
  if (cachedCount) console.log(`캐시 ${cachedCount}개 재사용 (나머지만 조회)`);

  const results = { ...cache };
  let newCount = 0;
  const startTime = Date.now();

  for (let i = 0; i < mountains.length; i++) {
    const m = mountains[i];
    if (results[m.id]) continue; // 이미 조회됨

    results[m.id] = await auditOne(key, m);
    newCount++;

    // 진행 표시
    if (newCount % 50 === 0 || i === mountains.length - 1) {
      const done = Object.keys(results).length;
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const eta = newCount ? Math.round((mountains.length - done) * (Date.now() - startTime) / newCount / 1000) : '?';
      process.stdout.write(`\r진행: ${done}/${mountains.length} | 경과 ${elapsed}s | 남은시간 ~${eta}s  `);
      // 50개마다 중간 저장
      fs.mkdirSync(path.dirname(AUDIT_CACHE), { recursive: true });
      fs.writeFileSync(AUDIT_CACHE, JSON.stringify(results, null, 2));
    }
  }
  console.log('\n\n진행 완료. 최종 저장 중...');
  fs.writeFileSync(AUDIT_CACHE, JSON.stringify(results, null, 2));

  // ── 통계 ──────────────────────────────────────────────────────
  const all = Object.values(results);
  const withResult = all.filter(r => r.distKm !== null);
  const noResult   = all.filter(r => r.status === 'NO_RESULT');
  const errors     = all.filter(r => r.status === 'ERROR');
  const over500    = withResult.filter(r => r.distKm > ERROR_THRESHOLD_KM);
  const ok         = withResult.filter(r => r.distKm <= ERROR_THRESHOLD_KM);

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  전체 감사 결과');
  console.log('═══════════════════════════════════════════════════════════');
  console.log(`총 산: ${all.length}개`);
  console.log(`조회 성공: ${withResult.length}개 | 검색 실패: ${noResult.length}개 | 오류: ${errors.length}개`);
  console.log(`평균 오차: ${(withResult.reduce((s,r) => s+r.distKm,0)/withResult.length).toFixed(3)} km`);
  console.log(`\n오차 >500m (재지오코딩 필요): ${over500.length}개 (${Math.round(over500.length/withResult.length*100)}%)`);
  console.log(`오차 ≤500m (양호):             ${ok.length}개 (${Math.round(ok.length/withResult.length*100)}%)`);

  // 오차 구간별
  const b = [0.1, 0.2, 0.5, 1, 2, 5, 99999];
  const labels = ['<100m','100~200m','200~500m','500m~1km','1~2km','2~5km','>5km'];
  let prev = 0;
  console.log('\n── 오차 분포 ──');
  b.forEach((bound, i) => {
    const cnt = withResult.filter(r => r.distKm > prev && r.distKm <= bound).length;
    const bar = '█'.repeat(Math.round(cnt / withResult.length * 40));
    console.log(`  ${labels[i].padEnd(10)} ${String(cnt).padStart(5)}개  ${bar}`);
    prev = bound;
  });

  // 최악 20개
  console.log('\n── 오차 상위 20개 ──');
  over500.sort((a,b) => b.distKm - a.distKm).slice(0, 20).forEach((r, i) => {
    console.log(`  ${String(i+1).padStart(2)}. ${r.name.padEnd(16)} ${String(r.distKm).padStart(7)} km  → "${r.kakaoPlace}" [${r.kakaoCategory}]`);
  });

  // 검색 실패 목록 (처음 20개)
  if (noResult.length) {
    console.log(`\n── 검색 실패 (처음 20개 / 전체 ${noResult.length}개) ──`);
    noResult.slice(0, 20).forEach(r => console.log(`  ${r.name}  (${r.region})`));
  }

  // ── 재지오코딩 대상 저장 ──────────────────────────────────────
  const errorList = [
    ...over500,
    ...noResult.map(r => ({ ...r, needsRecode: true })),
  ];
  fs.writeFileSync(ERROR_OUT, JSON.stringify(errorList, null, 2));

  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`재지오코딩 대상 목록 저장: ${ERROR_OUT}`);
  console.log(`  - 500m 초과: ${over500.length}개`);
  console.log(`  - 검색 실패: ${noResult.length}개`);
  console.log(`  → 합계: ${errorList.length}개`);
  console.log('═══════════════════════════════════════════════════════════\n');
  console.log('✅ 감사 완료. 결과 확인 후 recode-coords.js를 실행하세요.');
}

main().catch(e => { console.error('❌', e); process.exit(1); });
