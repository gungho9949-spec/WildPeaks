/**
 * 국립공원 탐방로 공간데이터 CSV → data/trails.js 변환 스크립트
 *
 * 입력: raw/국립공원공단_국립공원 탐방로 공간데이터_2017년.csv (EUC-KR, 181MB, 910,109행)
 * 출력: data/trails.js (const TRAILS = { 공원명: [ { ...코스정보, coords: [[lng,lat],...] } ] })
 *
 * 다운샘플링 전략:
 *   - 약 17m 이하 간격 포인트는 건너뜀
 *   - 시작점·끝점 반드시 유지
 *   - 30도 이상 방향 전환 지점 유지 (급커브 보존)
 *
 * 실행: node scripts/build-trails.js
 */

const fs = require('fs');
const path = require('path');

const CSV_PATH = path.join(__dirname, '..', 'raw', '국립공원공단_국립공원 탐방로 공간데이터_2017년.csv');
const OUT_PATH = path.join(__dirname, '..', 'data', 'trails.js');

const MIN_DIST_M = 17;
const TURN_THRESHOLD_DEG = 30;

// 공원사무소코드 → mountains.js에서 사용하는 공원명
const OFFICE_TO_PARK = {
  '101': '지리산', '201': '계룡산', '401': '설악산', '501': '속리산',
  '601': '내장산', '701': '가야산', '801': '덕유산', '901': '오대산',
  '1001': '주왕산', '1301': '치악산', '1401': '월악산', '1501': '북한산',
  '1601': '소백산', '1701': '월출산', '2001': '한라산', '2101': '무등산',
  '1801': '변산', // CSV에는 '변산반도', mountains.js에서는 '변산'
};

// 해상·해안·경주 제외
const EXCLUDED = new Set(['301', '302', '1101', '1201', '1202', '1901']);

// 난이도 숫자 → 한글 라벨
function difficultyLabel(val) {
  const v = parseFloat(val);
  if (isNaN(v)) return '';
  if (v < 1.10) return '매우용이';
  if (v < 1.60) return '용이';
  if (v <= 2.60) return '보통';
  if (v <= 3.10) return '어려움';
  return '매우어려움';
}

// Haversine 거리 (미터)
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearingDeg(lat1, lng1, lat2, lng2) {
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const y = Math.sin(dLng) * Math.cos(lat2 * Math.PI / 180);
  const x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180)
    - Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos(dLng);
  return Math.atan2(y, x) * 180 / Math.PI;
}

function angleDiff(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

// 거리 기반 다운샘플링
// - 거리: 마지막 유지점에서 현재 포인트까지의 직접 haversine 거리
// - bearing: 마지막 유지점 → 현재 포인트 방향 (GPS 노이즈 제거, 실제 방향 전환 감지)
function downsample(points) {
  if (points.length <= 2) return points;
  const result = [points[0]];
  let lastKeptLng = points[0][0], lastKeptLat = points[0][1];
  let lastBearing = bearingDeg(points[0][1], points[0][0], points[1][1], points[1][0]);

  for (let i = 1; i < points.length - 1; i++) {
    const [lng, lat] = points[i];
    const d = haversine(lastKeptLat, lastKeptLng, lat, lng);
    const currBearing = bearingDeg(lastKeptLat, lastKeptLng, lat, lng);
    const turn = angleDiff(currBearing, lastBearing);

    if (d >= MIN_DIST_M || turn >= TURN_THRESHOLD_DEG) {
      result.push(points[i]);
      lastKeptLng = lng;
      lastKeptLat = lat;
      lastBearing = currBearing;
    }
  }
  result.push(points[points.length - 1]);
  return result;
}

async function main() {
  console.log('CSV 읽는 중...');
  const decoder = new TextDecoder('euc-kr');
  const stream = fs.createReadStream(CSV_PATH);

  // courseKey → { parkName, name, durationMin, difficulty, rawCoords }
  const courses = new Map();

  let leftover = '';
  let lineCount = 0;

  await new Promise((resolve, reject) => {
    stream.on('data', chunk => {
      const text = decoder.decode(chunk, { stream: true });
      const combined = leftover + text;
      const lines = combined.split(/\r\n|\n/);
      leftover = lines.pop();

      for (const line of lines) {
        if (!line.trim()) continue;
        lineCount++;
        if (lineCount === 1) continue; // 헤더 스킵

        const cols = line.split(',');
        if (cols.length < 27) continue;

        const officeCode = cols[2].trim();
        if (EXCLUDED.has(officeCode)) continue;

        const parkName = OFFICE_TO_PARK[officeCode];
        if (!parkName) continue;

        const courseId = cols[5].trim();
        const key = `${officeCode}_${courseId}`;

        const lng = parseFloat(cols[25]);
        const lat = parseFloat(cols[26]);
        if (isNaN(lng) || isNaN(lat)) continue;

        if (!courses.has(key)) {
          const going = parseInt(cols[12]) || 0;
          const returning = parseInt(cols[13]) || 0;
          courses.set(key, {
            parkName,
            courseId,
            name: cols[8].trim(),
            durationMin: going + returning,
            difficulty: difficultyLabel(cols[21]),
            rawCoords: [],
          });
        }
        // 좌표 5자리 반올림 (1.1m 정밀도)
        courses.get(key).rawCoords.push([
          Math.round(lng * 100000) / 100000,
          Math.round(lat * 100000) / 100000,
        ]);
      }
    });

    stream.on('end', resolve);
    stream.on('error', reject);
  });

  console.log(`파싱 완료: ${lineCount.toLocaleString()}행, ${courses.size}개 코스`);

  // 공원별로 그룹화 + 다운샘플링
  const parks = {};
  let totalBefore = 0, totalAfter = 0;

  for (const [, course] of courses) {
    const sampled = downsample(course.rawCoords);
    totalBefore += course.rawCoords.length;
    totalAfter += sampled.length;

    if (!parks[course.parkName]) parks[course.parkName] = [];
    parks[course.parkName].push({
      id: course.courseId,
      name: course.name,
      durationMin: course.durationMin,
      difficulty: course.difficulty,
      coords: sampled,
    });
  }

  console.log(`다운샘플링: ${totalBefore.toLocaleString()} → ${totalAfter.toLocaleString()} 포인트`);
  console.log('공원별 코스 수:');
  Object.entries(parks)
    .sort((a, b) => b[1].length - a[1].length)
    .forEach(([p, c]) => console.log(`  ${p}: ${c.length}개 코스`));

  // 출력
  const json = JSON.stringify(parks);
  const out = `// 자동 생성됨: scripts/build-trails.js\n// 원본: 국립공원공단_국립공원 탐방로 공간데이터_2017년.csv\n// 생성 시각: ${new Date().toISOString()}\n// 다운샘플링: ${MIN_DIST_M}m 간격, 30° 이상 꺾임 보존\nconst TRAILS = ${json};\n`;

  fs.writeFileSync(OUT_PATH, out, 'utf-8');
  const sizeKB = Math.round(fs.statSync(OUT_PATH).size / 1024);
  console.log(`\n✅ ${OUT_PATH} 저장 완료 (${sizeKB.toLocaleString()} KB)`);
}

main().catch(e => { console.error('❌ 실패:', e); process.exit(1); });
