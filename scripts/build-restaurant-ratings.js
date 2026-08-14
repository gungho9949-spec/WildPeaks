/**
 * tier1 명산(100대 명산, ~279개) 주변 맛집에 Google Places 평점을 배치로 보강하는 스크립트.
 *
 * 실행 (실제로 돌릴 때):
 *   KAKAO_REST_KEY=키 GOOGLE_PLACES_KEY=키 node scripts/build-restaurant-ratings.js
 *
 * 출력: data/restaurant-ratings.js
 *   const RESTAURANT_RATINGS = {
 *     "산이름::식당이름정규화": { rating: 4.3, reviewCount: 128 },
 *     ...
 *   };
 */

const fs = require('fs');
const path = require('path');

const MOUNTAINS_FILE = path.join(__dirname, '..', 'data', 'mountains.js');
const OUT_FILE = path.join(__dirname, '..', 'data', 'restaurant-ratings.js');
const CALL_DELAY_MS = 200;
const KAKAO_RADII_M = [5000, 10000, 15000]; // 런타임 RESTAURANT_RADII_M과 동일
const KAKAO_MIN_RESULTS = 5;                // 런타임 RESTAURANT_MIN_RESULTS와 동일
const GOOGLE_MATCH_RADIUS_M = 500;
const SIMILARITY_THRESHOLD = 0.45;

function loadMountains() {
  const code = fs.readFileSync(MOUNTAINS_FILE, 'utf-8');
  const sandbox = {};
  new Function('exports', code.replace('const MOUNTAINS', 'exports.MOUNTAINS'))(sandbox);
  return sandbox.MOUNTAINS;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── 이름 정규화 & 유사도 ──────────────────────────────────────────
// 공백/괄호 내용/흔한 접미사("점","지점" 등) 제거 후 비교한다.
function normalizeName(name) {
  return (name || '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, '')
    .replace(/(본점|직영점|본가|지점|점)$/g, '')
    .toLowerCase();
}

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function similarity(a, b) {
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  return 1 - levenshtein(a, b) / maxLen;
}

function includesEither(a, b) {
  if (!a || !b) return false;
  return a.includes(b) || b.includes(a);
}

// similarity >= 0.45 이거나, 정규화된 이름이 서로를 포함하면 매치로 인정.
// (예: "각두골" vs "각두골화로구이" 는 길이 차이 때문에 Levenshtein 유사도만으론
//  낮게 나올 수 있어서, 포함관계를 별도 통과 조건으로 둔다.)
function isNameMatch(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (!na || !nb) return false;
  return similarity(na, nb) >= SIMILARITY_THRESHOLD || includesEither(na, nb);
}

// ── 카카오 로컬 API (5→10→15km 확장, 런타임과 동일 로직) ─────────
async function fetchKakaoRestaurants(kakaoKey, lat, lng) {
  let docs = [];
  let radiusUsed = KAKAO_RADII_M[0];
  for (const radius of KAKAO_RADII_M) {
    const res = await fetch(
      `https://dapi.kakao.com/v2/local/search/category.json?category_group_code=FD6&x=${lng}&y=${lat}&radius=${radius}`,
      { headers: { Authorization: `KakaoAK ${kakaoKey}` } }
    );
    await sleep(CALL_DELAY_MS);
    if (!res.ok) throw new Error(`카카오 API 오류 ${res.status}`);
    const data = await res.json();
    docs = data.documents || [];
    radiusUsed = radius;
    if (docs.length >= KAKAO_MIN_RESULTS) break;
  }
  return { docs: docs.slice(0, 5), radiusUsed };
}

// ── Google Places Text Search (New) v1 ──────────────────────────
async function fetchGooglePlaceRating(googleKey, name, lat, lng) {
  const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': googleKey,
      'X-Goog-FieldMask': 'places.displayName,places.rating,places.userRatingCount',
    },
    body: JSON.stringify({
      textQuery: name,
      locationBias: {
        circle: { center: { latitude: lat, longitude: lng }, radius: GOOGLE_MATCH_RADIUS_M },
      },
    }),
  });
  await sleep(CALL_DELAY_MS);
  if (!res.ok) {
    console.warn(`  ⚠️ Google Places 오류 ${res.status} (${name})`);
    return null;
  }
  const data = await res.json();
  const candidates = data.places || [];

  // 후보 중 이름이 매치되고 유사도가 가장 높은 것을 선택
  let best = null, bestScore = -1;
  for (const p of candidates) {
    const displayName = p.displayName?.text || '';
    if (!isNameMatch(name, displayName)) continue;
    const score = similarity(normalizeName(name), normalizeName(displayName));
    if (score > bestScore) { bestScore = score; best = p; }
  }
  if (!best || best.rating == null) return null;
  return { rating: best.rating, reviewCount: best.userRatingCount ?? 0 };
}

async function main() {
  const kakaoKey = process.env.KAKAO_REST_KEY;
  const googleKey = process.env.GOOGLE_PLACES_KEY;
  if (!kakaoKey) { console.error('❌ KAKAO_REST_KEY 환경변수가 없습니다.'); process.exit(1); }
  if (!googleKey) { console.error('❌ GOOGLE_PLACES_KEY 환경변수가 없습니다.'); process.exit(1); }

  const mountains = loadMountains().filter(m => m.tier === 1);
  console.log(`대상 산: ${mountains.length}개 (tier1)`);

  const ratings = {};
  let matched = 0, unmatched = 0, kakaoFailed = 0;

  for (let i = 0; i < mountains.length; i++) {
    const m = mountains[i];
    console.log(`[${i + 1}/${mountains.length}] ${m.name}`);

    let kakaoResult;
    try {
      kakaoResult = await fetchKakaoRestaurants(kakaoKey, m.lat, m.lng);
    } catch (e) {
      console.warn(`  ⚠️ 카카오 조회 실패: ${e.message}`);
      kakaoFailed++;
      continue;
    }

    const { docs: restaurants, radiusUsed } = kakaoResult;
    console.log(`  반경 ${radiusUsed / 1000}km → ${restaurants.length}개 식당`);

    for (const r of restaurants) {
      const name = r.place_name;
      const lat = parseFloat(r.y), lng = parseFloat(r.x);
      const result = await fetchGooglePlaceRating(googleKey, name, lat, lng);
      if (result) {
        const key = `${m.name}::${normalizeName(name)}`;
        ratings[key] = result;
        matched++;
      } else {
        unmatched++;
      }
    }

    if ((i + 1) % 20 === 0) {
      console.log(`  진행 ${i + 1}/${mountains.length} · 매칭 ${matched} · 미매칭 ${unmatched} · 카카오실패 ${kakaoFailed}`);
    }
  }

  console.log(`\n완료: 매칭 ${matched}건 / 미매칭 ${unmatched}건 / 카카오 실패 ${kakaoFailed}건`);

  const out =
    `// 자동 생성됨: scripts/build-restaurant-ratings.js (카카오 로컬 + Google Places Text Search)\n` +
    `// 생성 시각: ${new Date().toISOString()}\n` +
    `const RESTAURANT_RATINGS = ${JSON.stringify(ratings, null, 2)};\n`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, out, 'utf-8');
  console.log(`✅ ${OUT_FILE} 저장 완료`);
}

main().catch(e => { console.error('❌ 실패:', e); process.exit(1); });
