/**
 * 2단계: 카카오 재수집 + 기존 restaurant-ratings.js 재사용 분석
 *
 * Google Places는 호출하지 않음. 카카오만으로 새 좌표 기준 식당을 수집하고,
 * 기존 restaurant-ratings.js의 키(정규화된 식당명)와 비교해서
 * 재사용 가능한 항목과 신규 Google Places 조회가 필요한 항목을 분리한다.
 *
 * 실행:
 *   KAKAO_REST_KEY=키 node scripts/recheck-restaurants.js
 *
 * 출력:
 *   raw/recheck-kakao.json   (카카오 재수집 원본)
 *   raw/recheck-report.json  (재사용/신규 분류 결과)
 */

const fs   = require('fs');
const path = require('path');

const MOUNTAINS_FILE = path.join(__dirname, '..', 'data', 'mountains.js');
const RATINGS_FILE   = path.join(__dirname, '..', 'data', 'restaurant-ratings.js');
const KAKAO_FILE     = path.join(__dirname, '..', 'raw', 'recheck-kakao.json');
const REPORT_FILE    = path.join(__dirname, '..', 'raw', 'recheck-report.json');

const KAKAO_RADII_M   = [5000, 10000, 15000];
const KAKAO_MIN_RESULTS = 5;
const DELAY_MS        = 220;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function loadMountains() {
  const code = fs.readFileSync(MOUNTAINS_FILE, 'utf-8');
  const sandbox = {};
  new Function('exports', code.replace('const MOUNTAINS', 'exports.MOUNTAINS'))(sandbox);
  return sandbox.MOUNTAINS;
}

function loadRatings() {
  const code = fs.readFileSync(RATINGS_FILE, 'utf-8');
  const sandbox = {};
  new Function('exports', code.replace('const RESTAURANT_RATINGS', 'exports.R'))(sandbox);
  return sandbox.R;
}

// build-restaurant-ratings.js / index.html 양쪽과 동일한 정규화
function normalizeName(name) {
  return (name || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, '')
    .replace(/(본점|직영점|본가|지점|점)$/g, '')
    .toLowerCase();
}

async function fetchKakao(key, lat, lng) {
  let docs = [];
  let radiusUsed = KAKAO_RADII_M[0];
  for (const radius of KAKAO_RADII_M) {
    const res = await fetch(
      `https://dapi.kakao.com/v2/local/search/category.json?category_group_code=FD6&x=${lng}&y=${lat}&radius=${radius}`,
      { headers: { Authorization: `KakaoAK ${key}` } }
    );
    await sleep(DELAY_MS);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    docs = data.documents || [];
    radiusUsed = radius;
    if (docs.length >= KAKAO_MIN_RESULTS) break;
  }
  return { docs: docs.slice(0, 5), radiusUsed };
}

async function main() {
  const key = process.env.KAKAO_REST_KEY;
  if (!key) { console.error('KAKAO_REST_KEY 필요'); process.exit(1); }

  const mountains = loadMountains().filter(m => m.tier === 1);
  const ratings   = loadRatings();
  console.log(`tier1 산: ${mountains.length}개 | 기존 별점 항목: ${Object.keys(ratings).length}개`);

  // 캐시 로드 (중단 재개용)
  const cache = fs.existsSync(KAKAO_FILE)
    ? JSON.parse(fs.readFileSync(KAKAO_FILE, 'utf-8'))
    : {};
  const cachedCount = Object.keys(cache).length;
  if (cachedCount) console.log(`캐시 ${cachedCount}개 재사용`);

  const startTime = Date.now();
  let newCount = 0;

  for (let i = 0; i < mountains.length; i++) {
    const m = mountains[i];
    if (cache[m.name]) continue;

    let result;
    try {
      result = await fetchKakao(key, m.lat, m.lng);
    } catch (e) {
      result = { docs: [], radiusUsed: 0, error: e.message };
    }
    cache[m.name] = result;
    newCount++;

    const done = Object.keys(cache).length;
    if (newCount % 20 === 0 || i === mountains.length - 1) {
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const eta = newCount ? Math.round((mountains.length - done) * (Date.now() - startTime) / newCount / 1000) : '?';
      process.stdout.write(`\r[${done}/${mountains.length}] 경과 ${elapsed}s | 남은 ~${eta}s  `);
      fs.mkdirSync(path.dirname(KAKAO_FILE), { recursive: true });
      fs.writeFileSync(KAKAO_FILE, JSON.stringify(cache, null, 2));
    }
  }

  console.log('\n\n카카오 재수집 완료. 분석 중...\n');
  fs.writeFileSync(KAKAO_FILE, JSON.stringify(cache, null, 2));

  // ── 분석 ──────────────────────────────────────────────────────
  const radiusDist = { 5: 0, 10: 0, 15: 0, none: 0 };
  const allCollected   = [];  // { mountainName, restaurantName, normalized, radiusUsed }
  const reuse          = [];  // 기존 별점 재사용 가능
  const needGoogle     = [];  // Google Places 신규 조회 필요
  const seen = new Set();     // 유니크 식당(정규화명) 중복 제거용

  for (const m of mountains) {
    const r = cache[m.name];
    if (!r || r.error || !r.docs.length) {
      radiusDist.none++;
      continue;
    }

    const km = r.radiusUsed / 1000;
    if (km <= 5)  radiusDist[5]++;
    else if (km <= 10) radiusDist[10]++;
    else radiusDist[15]++;

    for (const doc of r.docs) {
      const rawName  = doc.place_name;
      const normName = normalizeName(rawName);
      const ratingKey = `${m.name}::${normName}`;

      allCollected.push({ mountainName: m.name, restaurantName: rawName, normalized: normName, radiusUsed: r.radiusUsed });

      if (ratings[ratingKey]) {
        reuse.push({ mountainName: m.name, restaurantName: rawName, normalized: normName, ...ratings[ratingKey] });
      } else {
        // 유니크 식당(산+정규화명 기준)만 신규 목록에 추가
        const uid = ratingKey;
        if (!seen.has(uid)) {
          seen.add(uid);
          needGoogle.push({
            mountainName: m.name,
            restaurantName: rawName,
            normalized: normName,
            lat: parseFloat(doc.y),
            lng: parseFloat(doc.x),
            radiusUsed: r.radiusUsed,
          });
        }
      }
    }
  }

  // 전체 수집 중복 제거(산+정규화명 기준)
  const uniqueCollected = [...new Map(allCollected.map(r => [`${r.mountainName}::${r.normalized}`, r])).values()];

  const report = {
    summary: {
      tier1Mountains: mountains.length,
      totalCollected: allCollected.length,
      uniqueCollected: uniqueCollected.length,
      reuseCount: reuse.length,
      needGoogleCount: needGoogle.length,
      radiusDist,
    },
    reuse,
    needGoogle,
  };

  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));

  console.log('══════════════════════════════════════════════');
  console.log('  카카오 재수집 + 재사용 분석 결과');
  console.log('══════════════════════════════════════════════');
  console.log(`재수집 전체:          ${allCollected.length}개`);
  console.log(`재수집 유니크:        ${uniqueCollected.length}개`);
  console.log(`기존 별점 재사용:     ${reuse.length}개`);
  console.log(`Google 신규 조회 필요: ${needGoogle.length}개`);
  console.log('');
  console.log('반경별 분포:');
  console.log(`   5km에서 완료:  ${radiusDist[5]}개 산`);
  console.log(`  10km에서 완료:  ${radiusDist[10]}개 산`);
  console.log(`  15km에서 완료:  ${radiusDist[15]}개 산`);
  console.log(`  식당 없음:      ${radiusDist.none}개 산`);
  console.log('');
  console.log(`리포트 저장: ${REPORT_FILE}`);
  console.log('══════════════════════════════════════════════');
}

main().catch(e => { console.error('오류:', e); process.exit(1); });
