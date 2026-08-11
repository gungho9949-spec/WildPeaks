/**
 * 산 좌표 정확도 진단 스크립트
 *
 * 실행:
 *   KAKAO_REST_KEY=키 node scripts/diagnose-coords.js
 *
 * 출력: 특정 산 6개 상세 비교 + 무작위 50개 샘플 통계
 */

const fs = require('fs');
const path = require('path');

const MOUNTAINS_FILE = path.join(__dirname, '..', 'data', 'mountains.js');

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

async function kakaoKeyword(key, query) {
  const url = `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` } });
  if (!res.ok) throw new Error(`Kakao API ${res.status}`);
  const data = await res.json();
  return data.documents || [];
}

async function compareOne(key, mountain, queryOverride) {
  const query = queryOverride || (mountain.name + ' ' + (mountain.region.match(/([가-힣]+[시군구])/g)||[]).slice(0,2).join(' '));
  await sleep(200);
  try {
    const docs = await kakaoKeyword(key, query);
    if (!docs.length) return { name: mountain.name, query, stored: { lat: mountain.lat, lng: mountain.lng }, kakao: null, distKm: null, note: 'NO_RESULT' };
    const d = docs[0];
    const kakaoLat = parseFloat(d.y), kakaoLng = parseFloat(d.x);
    const distKm = haversineKm(mountain.lat, mountain.lng, kakaoLat, kakaoLng);
    return {
      name: mountain.name,
      query,
      stored: { lat: mountain.lat, lng: mountain.lng },
      kakao: { lat: kakaoLat, lng: kakaoLng },
      kakaoPlace: d.place_name,
      kakaoCategory: d.category_name,
      distKm: Math.round(distKm * 1000) / 1000,
    };
  } catch (e) {
    return { name: mountain.name, query, error: e.message };
  }
}

function pick(arr, n) {
  const copy = [...arr];
  const result = [];
  while (result.length < n && copy.length) {
    const i = Math.floor(Math.random() * copy.length);
    result.push(copy.splice(i, 1)[0]);
  }
  return result;
}

async function main() {
  const key = process.env.KAKAO_REST_KEY;
  if (!key) { console.error('❌ KAKAO_REST_KEY 환경변수 필요'); process.exit(1); }

  const mountains = loadMountains();
  console.log(`\n총 ${mountains.length}개 산 로드됨\n`);

  // ── 1. 특정 산 상세 비교 ──────────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  특정 산 좌표 비교 (불곡산·천보산·북한산·도봉산·정암산·해협산)');
  console.log('═══════════════════════════════════════════════════════════\n');

  const targetNames = ['불곡산', '천보산', '북한산', '도봉산', '정암산', '해협산'];
  const targetMtns = [];
  for (const n of targetNames) {
    const found = mountains.filter(m => m.name === n || m.name.startsWith(n));
    if (!found.length) console.log(`  [경고] ${n} 미발견`);
    else targetMtns.push(...found);
  }

  for (const m of targetMtns) {
    const r = await compareOne(key, m);
    console.log(`[${r.name}] (저장 region: ${m.region})`);
    console.log(`  저장 좌표: lat=${m.lat.toFixed(6)}, lng=${m.lng.toFixed(6)}`);
    if (r.kakao) {
      console.log(`  Kakao 검색: "${r.kakaoPlace}" [${r.kakaoCategory}]`);
      console.log(`  Kakao 좌표: lat=${r.kakao.lat.toFixed(6)}, lng=${r.kakao.lng.toFixed(6)}`);
      const flag = r.distKm > 0.5 ? '⚠️ 오차 큼' : r.distKm > 0.2 ? '주의' : '✅ 양호';
      console.log(`  거리 오차: ${r.distKm} km  ${flag}`);
    } else {
      console.log(`  Kakao 검색: 결과 없음 (${r.note || r.error})`);
    }
    console.log(`  검색 쿼리: "${r.query}"\n`);
  }

  // ── 2. 무작위 50개 샘플 통계 ─────────────────────────────────
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  무작위 50개 샘플 정확도 통계');
  console.log('═══════════════════════════════════════════════════════════\n');

  const sample = pick(mountains, 50);
  const sampleResults = [];
  process.stdout.write('진행중: ');

  for (let i = 0; i < sample.length; i++) {
    const r = await compareOne(key, sample[i]);
    sampleResults.push(r);
    process.stdout.write(r.distKm !== null ? '.' : 'x');
    if ((i+1) % 10 === 0) process.stdout.write(' ');
  }
  console.log('\n');

  const withResult = sampleResults.filter(r => r.distKm !== null);
  const noResult = sampleResults.filter(r => r.distKm === null);

  if (withResult.length) {
    withResult.sort((a, b) => b.distKm - a.distKm);
    const over500m = withResult.filter(r => r.distKm > 0.5);
    const over200m = withResult.filter(r => r.distKm > 0.2);
    const under200m = withResult.filter(r => r.distKm <= 0.2);
    const avg = withResult.reduce((s, r) => s + r.distKm, 0) / withResult.length;

    console.log(`결과 있음: ${withResult.length}개  검색 실패: ${noResult.length}개`);
    console.log(`평균 오차: ${avg.toFixed(3)} km`);
    console.log(`오차 >500m: ${over500m.length}개 (${Math.round(over500m.length/withResult.length*100)}%)`);
    console.log(`오차 200~500m: ${over200m.length - over500m.length}개 (${Math.round((over200m.length-over500m.length)/withResult.length*100)}%)`);
    console.log(`오차 <200m: ${under200m.length}개 (${Math.round(under200m.length/withResult.length*100)}%)\n`);

    console.log('── 상위 10개 오류 산 ──');
    for (const r of withResult.slice(0, 10)) {
      console.log(`  ${r.name} (${r.distKm} km) → "${r.kakaoPlace}"`);
    }
    console.log('\n── 양호 예시 (오차 <50m) ──');
    for (const r of withResult.filter(r => r.distKm < 0.05).slice(0, 5)) {
      console.log(`  ${r.name} (${r.distKm} km) → "${r.kakaoPlace}"`);
    }
  }

  // ── 3. 전체 추정 ──────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  전체 추정 (샘플 비율 기준)');
  console.log('═══════════════════════════════════════════════════════════');
  if (withResult.length) {
    const rate500 = withResult.filter(r => r.distKm > 0.5).length / withResult.length;
    console.log(`전체 ${mountains.length}개 중 >500m 오차 추정: ~${Math.round(mountains.length * rate500)}개`);
  }
}

main().catch(e => { console.error('❌', e); process.exit(1); });
