/**
 * 3단계: Google Places 신규 조회 + restaurant-ratings.js 갱신
 *
 * recheck-report.json의 needGoogle 884개에 대해 Google Places Text Search를 호출하고,
 * reuse 500개와 병합해서 data/restaurant-ratings.js를 갱신한다.
 *
 * 실행:
 *   GOOGLE_PLACES_KEY=키 node scripts/enrich-restaurants.js
 *
 * 중단 시 raw/enrich-cache.json에 진행분 저장 → 재실행하면 이어서 진행.
 */

const fs   = require('fs');
const path = require('path');

const REPORT_FILE  = path.join(__dirname, '..', 'raw', 'recheck-report.json');
const CACHE_FILE   = path.join(__dirname, '..', 'raw', 'enrich-cache.json');
const OUT_FILE     = path.join(__dirname, '..', 'data', 'restaurant-ratings.js');

const DELAY_MS             = 220;
const GOOGLE_BIAS_RADIUS_M = 500;
const SIMILARITY_THRESHOLD = 0.45;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// build-restaurant-ratings.js / index.html 양쪽과 동일한 정규화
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

function isNameMatch(kakaoName, googleName) {
  const na = normalizeName(kakaoName);
  const nb = normalizeName(googleName);
  if (!na || !nb) return false;
  return similarity(na, nb) >= SIMILARITY_THRESHOLD || na.includes(nb) || nb.includes(na);
}

async function fetchGoogleRating(googleKey, name, lat, lng) {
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
        circle: { center: { latitude: lat, longitude: lng }, radius: GOOGLE_BIAS_RADIUS_M },
      },
    }),
  });
  await sleep(DELAY_MS);
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    return { status: 'HTTP_ERROR', code: res.status, body };
  }
  const data = await res.json();
  const candidates = data.places || [];

  let best = null, bestScore = -1;
  for (const p of candidates) {
    const displayName = (p.displayName && p.displayName.text) || '';
    if (!isNameMatch(name, displayName)) continue;
    const score = similarity(normalizeName(name), normalizeName(displayName));
    if (score > bestScore) { bestScore = score; best = p; }
  }

  if (!best || best.rating == null) return { status: 'NO_MATCH' };
  return {
    status: 'OK',
    rating: best.rating,
    reviewCount: best.userRatingCount || 0,
    matchedName: (best.displayName && best.displayName.text) || '',
    score: bestScore,
  };
}

async function main() {
  const googleKey = process.env.GOOGLE_PLACES_KEY;
  if (!googleKey) { console.error('GOOGLE_PLACES_KEY 필요'); process.exit(1); }

  if (!fs.existsSync(REPORT_FILE)) {
    console.error('raw/recheck-report.json 없음 — 먼저 recheck-restaurants.js를 실행하세요');
    process.exit(1);
  }

  const report = JSON.parse(fs.readFileSync(REPORT_FILE, 'utf-8'));
  const { reuse, needGoogle } = report;
  console.log(`재사용: ${reuse.length}개 | Google 신규 조회: ${needGoogle.length}개`);

  // 캐시 로드 (중단 재개용)
  const cache = fs.existsSync(CACHE_FILE)
    ? JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'))
    : {};
  const cachedCount = Object.keys(cache).length;
  if (cachedCount) console.log(`캐시 ${cachedCount}개 재사용`);

  const startTime = Date.now();
  let newCount = 0;

  for (let i = 0; i < needGoogle.length; i++) {
    const item = needGoogle[i];
    const cacheKey = `${item.mountainName}::${item.normalized}`;
    if (cache[cacheKey]) continue;

    const result = await fetchGoogleRating(googleKey, item.restaurantName, item.lat, item.lng);
    cache[cacheKey] = result;
    newCount++;

    if (newCount % 50 === 0 || i === needGoogle.length - 1) {
      const done = Object.keys(cache).length;
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
      const eta = newCount
        ? Math.round((needGoogle.length - done) * (Date.now() - startTime) / newCount / 1000)
        : '?';
      process.stdout.write(`\r[${done}/${needGoogle.length}] 경과 ${elapsed}s | 남은 ~${eta}s  `);
      fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
    }
  }

  console.log('\n\nGoogle 조회 완료. 병합 중...\n');
  fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));

  // ── 병합 ─────────────────────────────────────────────────────
  const ratings = {};
  let cntOk = 0, cntNoMatch = 0, cntError = 0;

  // 1) 기존 재사용분
  reuse.forEach(function(r) {
    const key = r.mountainName + '::' + r.normalized;
    ratings[key] = { rating: r.rating, reviewCount: r.reviewCount };
  });

  // 2) Google 신규 결과 병합
  needGoogle.forEach(function(item) {
    const cacheKey = item.mountainName + '::' + item.normalized;
    const result = cache[cacheKey];
    if (!result || result.status === 'NO_MATCH' || result.status === 'HTTP_ERROR') {
      if (result && result.status === 'HTTP_ERROR') cntError++;
      else cntNoMatch++;
      return; // 별점 없이 유지 (키 자체를 ratings에 추가하지 않음)
    }
    ratings[cacheKey] = { rating: result.rating, reviewCount: result.reviewCount };
    cntOk++;
  });

  // ── 커버리지 계산 ─────────────────────────────────────────────
  const ratedMtns = new Set(Object.keys(ratings).map(function(k) { return k.split('::')[0]; }));
  const tier1Names = report.summary ? report.summary.tier1Mountains : 279;

  // ── 출력 ──────────────────────────────────────────────────────
  const out =
    '// 자동 생성됨: scripts/build-restaurant-ratings.js (카카오 로컬 + Google Places Text Search)\n' +
    '// 갱신: scripts/enrich-restaurants.js\n' +
    '// 생성 시각: ' + new Date().toISOString() + '\n' +
    'const RESTAURANT_RATINGS = ' + JSON.stringify(ratings, null, 2) + ';\n';

  fs.writeFileSync(OUT_FILE, out, 'utf-8');

  const totalItems = Object.keys(ratings).length;

  console.log('══════════════════════════════════════════════');
  console.log('  3단계 완료: Google Places 보강 결과');
  console.log('══════════════════════════════════════════════');
  console.log('Google 신규 조회 ' + needGoogle.length + '개 중:');
  console.log('  매칭 성공: ' + cntOk + '개 (' + Math.round(cntOk / needGoogle.length * 100) + '%)');
  console.log('  매칭 실패: ' + cntNoMatch + '개 (별점 없이 표시)');
  console.log('  API 오류:  ' + cntError + '개');
  console.log('');
  console.log('최종 restaurant-ratings.js:');
  console.log('  총 별점 항목: ' + totalItems + '개');
  console.log('  커버된 산:    ' + ratedMtns.size + '개 / 279개');
  console.log('');
  console.log('매칭 안 된 식당(' + (cntNoMatch + cntError) + '개):');
  console.log('  → 별점 키를 ratings에 추가하지 않음');
  console.log('  → 런타임에서 attachRating()이 아무것도 붙이지 않으므로');
  console.log('     renderEnrichedCard()의 ratingHtml 블록이 빈 문자열로 렌더링됨 (정상)');
  console.log('');
  console.log('✅ data/restaurant-ratings.js 갱신 완료');
  console.log('══════════════════════════════════════════════');
}

main().catch(function(e) { console.error('오류:', e); process.exit(1); });
