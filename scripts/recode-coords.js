/**
 * 전체 산 좌표 재지오코딩 스크립트 (3,374개)
 *
 * 실행:
 *   KAKAO_REST_KEY=키 node scripts/recode-coords.js
 *
 * 전략:
 *   1. "산이름(언더스코어→공백) + 시군구" 키워드 검색 top 10
 *   2. 카테고리가 "산" 또는 "산봉우리" 포함 결과만 후보 채택
 *   3. 후보가 없으면 "산이름 정상" 으로 재시도
 *   4. 후보 여러 개 → 저장된 region 시군구와 주소 일치율이 높은 것 우선
 *   5. 여전히 없으면 원래 좌표 유지 + needsManualCheck: true
 *
 * 캐시: raw/recode-cache.json (중단 재개 가능)
 * 로그: raw/recode-log.json   (변경 전후 상세)
 * 출력: data/mountains.js      (갱신)
 */

const fs   = require('fs');
const path = require('path');

const MOUNTAINS_FILE = path.join(__dirname, '..', 'data', 'mountains.js');
const CACHE_FILE     = path.join(__dirname, '..', 'raw', 'recode-cache.json');
const LOG_FILE       = path.join(__dirname, '..', 'raw', 'recode-log.json');
const DELAY_MS       = 220;

// ── 유틸 ──────────────────────────────────────────────────────────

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

// "설악산_대청봉" → "설악산 대청봉",  "지리산(통영시)" → "지리산"
function toSearchName(name) {
  return name.replace(/_/g, ' ').replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
}

// region 문자열에서 시/군/구 추출 (최대 2개)
function extractSigungu(region) {
  return (region.match(/[가-힣]+[시군구]/g) || []).slice(0, 2);
}

function isMountainCategory(cat) {
  if (!cat) return false;
  // "여행 > 관광,명소 > 산", "여행 > 관광,명소 > 산봉우리",
  // "여행 > 관광,명소 > 국립공원" 도 유효
  return /> 산봉우리|> 산$|국립공원/.test(cat);
}

// 후보 주소가 저장 region 시군구를 몇 개 포함하는지 (0~2)
function regionScore(doc, sigungu) {
  if (!sigungu.length) return 0;
  return sigungu.filter(sg => (doc.address_name || '').includes(sg) || (doc.road_address_name || '').includes(sg)).length;
}

// ── Kakao API ─────────────────────────────────────────────────────

async function kakaoKeyword(key, query) {
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}&size=10`;
  const res = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return data.documents || [];
}

// ── 단일 산 재지오코딩 ─────────────────────────────────────────────

async function recodeOne(key, mountain) {
  const searchName = toSearchName(mountain.name);
  const sigungu    = extractSigungu(mountain.region);
  const query1     = searchName + (sigungu.length ? ' ' + sigungu.join(' ') : '');

  let usedQuery = query1;
  let docs = [];

  try {
    await sleep(DELAY_MS);
    docs = await kakaoKeyword(key, query1);
  } catch (e) {
    return { status: 'ERROR', error: e.message };
  }

  let candidates = docs.filter(d => isMountainCategory(d.category_name));

  // 2단계: 카테고리 매칭 없으면 "정상" 재시도
  if (!candidates.length) {
    const query2 = searchName + ' 정상';
    usedQuery = query2;
    try {
      await sleep(DELAY_MS);
      docs = await kakaoKeyword(key, query2);
      candidates = docs.filter(d => isMountainCategory(d.category_name));
    } catch (e) {
      return { status: 'ERROR', error: e.message };
    }
  }

  // 여전히 없으면 플래그
  if (!candidates.length) {
    return { status: 'NO_MOUNTAIN_RESULT', usedQuery };
  }

  // 후보 선택: region 시군구 일치 점수 내림차순 → 같으면 첫 번째
  const scored = candidates.map(d => ({ doc: d, score: regionScore(d, sigungu) }));
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0].doc;

  return {
    status: 'OK',
    usedQuery,
    newLat: parseFloat(best.y),
    newLng: parseFloat(best.x),
    place:  best.place_name,
    category: best.category_name,
    address: best.address_name,
    regionScore: scored[0].score,
    candidateCount: candidates.length,
  };
}

// ── 메인 ──────────────────────────────────────────────────────────

async function main() {
  const key = process.env.KAKAO_REST_KEY;
  if (!key) { console.error('❌ KAKAO_REST_KEY 필요'); process.exit(1); }

  const mountains = loadMountains();
  console.log(`\n총 ${mountains.length}개 산 로드됨`);

  // 캐시 로드 (재개용)
  const cache = fs.existsSync(CACHE_FILE)
    ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))
    : {};
  const cachedCount = Object.keys(cache).length;
  if (cachedCount) console.log(`캐시 ${cachedCount}개 재사용`);

  const startTime = Date.now();
  let newCount = 0;

  for (let i = 0; i < mountains.length; i++) {
    const m = mountains[i];
    if (cache[m.id]) continue;

    const result = await recodeOne(key, m);
    cache[m.id] = result;
    newCount++;

    if (newCount % 50 === 0 || i === mountains.length - 1) {
      const done = Object.keys(cache).length;
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const eta = newCount ? Math.round((mountains.length - done) * (Date.now() - startTime) / newCount / 1000) : '?';
      process.stdout.write(`\r진행: ${done}/${mountains.length} | 경과 ${elapsed}s | 남은 ~${eta}s  `);
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
    }
  }

  console.log('\n\n최종 저장 중...');
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));

  // ── 결과 분류 ────────────────────────────────────────────────────
  const log = [];
  let cntUpdated = 0, cntFlagged = 0, cntError = 0, cntNoChange = 0;

  const updated = mountains.map(m => {
    const r = cache[m.id];
    const entry = { ...m };
    delete entry.needsManualCheck;

    if (!r || r.status === 'ERROR') {
      cntError++;
      entry.needsManualCheck = true;
      log.push({ id: m.id, name: m.name, region: m.region, status: 'ERROR', error: r?.error });
      return entry;
    }

    if (r.status === 'NO_MOUNTAIN_RESULT') {
      cntFlagged++;
      entry.needsManualCheck = true;
      log.push({ id: m.id, name: m.name, region: m.region, status: 'NO_RESULT', query: r.usedQuery,
                 oldLat: m.lat, oldLng: m.lng });
      return entry;
    }

    // OK: 좌표 갱신
    const distKm = Math.round(haversineKm(m.lat, m.lng, r.newLat, r.newLng) * 1000) / 1000;

    if (distKm < 0.01) {
      cntNoChange++;
      log.push({ id: m.id, name: m.name, region: m.region, status: 'UNCHANGED', distKm });
      return entry;
    }

    cntUpdated++;
    log.push({
      id: m.id, name: m.name, region: m.region, status: 'UPDATED',
      oldLat: m.lat, oldLng: m.lng, newLat: r.newLat, newLng: r.newLng,
      distKm, place: r.place, category: r.category, address: r.address,
      query: r.usedQuery, candidates: r.candidateCount,
    });

    entry.lat = r.newLat;
    entry.lng = r.newLng;
    return entry;
  });

  // ── 통계 출력 ────────────────────────────────────────────────────
  const flagged = log.filter(l => l.status === 'NO_RESULT' || l.status === 'ERROR');
  const changed = log.filter(l => l.status === 'UPDATED');

  console.log('\n══════════════════════════════════════════════════════════');
  console.log('  재지오코딩 결과');
  console.log('══════════════════════════════════════════════════════════');
  console.log(`좌표 갱신됨:              ${cntUpdated.toLocaleString()}개`);
  console.log(`변화 없음 (<10m):         ${cntNoChange.toLocaleString()}개`);
  console.log(`플래그 (needsManualCheck): ${cntFlagged.toLocaleString()}개`);
  console.log(`오류:                      ${cntError.toLocaleString()}개`);

  if (changed.length) {
    const dists = changed.map(l => l.distKm);
    const avg = (dists.reduce((a,b)=>a+b,0)/dists.length).toFixed(2);
    const max = Math.max(...dists);
    console.log(`\n갱신된 좌표 이동 거리:`);
    console.log(`  평균: ${avg} km  최대: ${max} km`);
    console.log(`\n── 상위 이동 10개 ──`);
    changed.sort((a,b)=>b.distKm-a.distKm).slice(0,10).forEach((l,i)=>{
      console.log(`  ${String(i+1).padStart(2)}. ${l.name.padEnd(16)} ${String(l.distKm).padStart(7)} km  →  "${l.place}" [${l.category}]`);
    });
  }

  if (flagged.length) {
    console.log(`\n── needsManualCheck 샘플 (처음 15개) ──`);
    flagged.slice(0,15).forEach(l => console.log(`  ${l.name}  (${l.region})`));
  }

  // ── 로그 저장 ────────────────────────────────────────────────────
  fs.writeFileSync(LOG_FILE, JSON.stringify(log, null, 2));
  console.log(`\n변경 로그 저장: ${LOG_FILE}`);

  // ── mountains.js 갱신 ────────────────────────────────────────────
  const out =
    `// 자동 생성됨: scripts/build-mountains.js (data.go.kr mntInfoOpenAPI2 + 카카오 지오코딩)\n` +
    `// 좌표 재보정: scripts/recode-coords.js (카카오 키워드 검색 + 카테고리 필터)\n` +
    `// 재보정 일시: ${new Date().toISOString()}\n` +
    `const MOUNTAINS = ${JSON.stringify(updated, null, 2)};\n`;

  fs.writeFileSync(MOUNTAINS_FILE, out, 'utf-8');

  console.log(`\n✅ data/mountains.js 갱신 완료`);
  console.log(`   - 갱신: ${cntUpdated}개  플래그: ${cntFlagged}개  오류: ${cntError}개`);
  console.log('══════════════════════════════════════════════════════════\n');
}

main().catch(e => { console.error('❌', e); process.exit(1); });
