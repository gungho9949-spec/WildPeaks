/**
 * data.go.kr CSV → data/mountains.js 변환 스크립트
 * 실행: node scripts/build-mountains.js
 *
 * 입력: /raw 폴더의 CSV 파일들 (산림청_전국 산 정보, 산림청_등산로 정보,
 *       국립공원공단_국립공원 탐방로 정보 등)
 *
 * ⚠️ 아직 실제 CSV를 받지 못해 정확한 컬럼명을 확인할 수 없는 상태입니다.
 *    아래 COLUMN_MAP 은 data.go.kr에서 흔히 쓰이는 컬럼명을 후보로 나열해둔 것이며,
 *    실제 파일의 헤더와 다르면 데이터가 0건으로 나옵니다.
 *    스크립트를 실행하면 각 CSV의 실제 헤더를 콘솔에 출력하니, 그걸 보고
 *    COLUMN_MAP 값을 실제 헤더명으로 맞춘 뒤 다시 실행하세요.
 */

const fs = require('fs');
const path = require('path');

const RAW_DIR = path.join(__dirname, '..', 'raw');
const OUT_FILE = path.join(__dirname, '..', 'data', 'mountains.js');

// ── 컬럼 매핑: 왼쪽 = mountains.js 스키마 필드, 오른쪽 = CSV 헤더 후보 (첫 매칭 사용) ──
// TODO: 실제 CSV를 받은 뒤, 콘솔에 출력되는 헤더를 보고 이 값을 수정하세요.
const COLUMN_MAP = {
  name:   ['산명', '산이름', '명칭'],
  region: ['소재지도로명주소', '소재지지번주소', '소재지', '주소'],
  lat:    ['위도', 'latitude', 'LAT', 'Y좌표'],
  lng:    ['경도', 'longitude', 'LOT', 'LON', 'X좌표'],
  alt:    ['높이', '해발고도', '표고', 'altitude'],
  type:   ['공원구분', '구분', 'type'],
};

// tier1 판정용 100대 명산 목록 (PROMPT.txt 5-3)
const TIER1_NAMES = new Set([
  '가리산','가야산','가지산','감악산','강천산','계룡산','계방산','관악산','광교산','구봉산','금산','금오산',
  '금정산','급월산','남산','내연산','내장산','대둔산','대암산','덕유산','덕항산','도락산','도봉산','두륜산',
  '두타산','마니산','마이산','명성산','명지산','모악산','무등산','무학산','미륵산','민주지산','방장산',
  '방태산','백덕산','백령도','백암산','백운산','변산','북한산','비슬산','사량도지리산','삼악산','서대산',
  '선운산','설악산','소백산','속리산','수도산','신불산','아차산','연화산','오대산','오봉산','용문산','용화산',
  '운장산','월악산','월출산','유명산','응봉산','인왕산','장안산','재약산','적상산','조계산','주왕산','주흘산',
  '천관산','천마산','천태산','청량산','청옥산','추월산','축령산','치악산','칠갑산','칠보산','팔공산','팔봉산',
  '한라산','함백산','화악산','황매산','황석산','황악산','회문산','희양산','지리산','조령산','대야산','운문산',
  '간월산','고헌산','두위봉','태백산','오서산','계관산','마대산',
]);

const NATIONAL_PARK_TYPES = new Set(['국립공원']);
const PROVINCIAL_PARK_TYPES = new Set(['도립공원', '군립공원']);

// 따옴표로 감싼 콤마/줄바꿈을 처리하는 간단한 CSV 파서 (외부 의존성 없음)
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
        if (c === '\r' && text[i + 1] === '\n') i++;
      } else field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function loadCsvFile(filename) {
  const filePath = path.join(RAW_DIR, filename);
  const text = fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, ''); // BOM 제거
  const rows = parseCsv(text);
  if (!rows.length) return { headers: [], records: [] };
  const headers = rows[0].map(h => h.trim());
  const records = rows.slice(1)
    .filter(r => r.length === headers.length)
    .map(r => {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = (r[i] ?? '').trim(); });
      return obj;
    });
  return { headers, records };
}

function pickColumn(record, candidates) {
  for (const c of candidates) {
    if (record[c]) return record[c];
  }
  return '';
}

function slugify(name, index) {
  const cleaned = name.replace(/[^\w가-힣]/g, '');
  return `${cleaned}_${index}`;
}

async function geocode(address) {
  const key = process.env.KAKAO_REST_KEY;
  if (!key || !address) return null;
  try {
    const res = await fetch(
      `https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(address)}`,
      { headers: { Authorization: `KakaoAK ${key}` } }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const doc = data.documents && data.documents[0];
    if (!doc) return null;
    return { lat: parseFloat(doc.y), lng: parseFloat(doc.x) };
  } catch {
    return null;
  }
}

async function main() {
  if (!fs.existsSync(RAW_DIR)) {
    console.error(`\n❌ /raw 폴더가 없습니다.`);
    console.error(`   data.go.kr에서 받은 CSV를 ${RAW_DIR} 안에 넣어주세요.\n`);
    process.exit(1);
  }

  const files = fs.readdirSync(RAW_DIR).filter(f => f.toLowerCase().endsWith('.csv'));
  if (!files.length) {
    console.error(`\n❌ /raw 폴더에 CSV 파일이 없습니다. (${RAW_DIR})\n`);
    process.exit(1);
  }

  console.log('발견된 CSV 파일:', files);
  if (!process.env.KAKAO_REST_KEY) {
    console.warn('⚠️  KAKAO_REST_KEY 환경변수가 없어 좌표 보완(지오코딩)은 건너뜁니다.');
  }

  const seenNames = new Map();
  const mountains = [];

  for (const file of files) {
    const csv = loadCsvFile(file);
    console.log(`\n[${file}] 헤더 (${csv.headers.length}개):`, csv.headers);
    console.log(`[${file}] 레코드 수:`, csv.records.length);

    for (const record of csv.records) {
      const name = pickColumn(record, COLUMN_MAP.name);
      if (!name) continue;

      const region = pickColumn(record, COLUMN_MAP.region);
      let lat = parseFloat(pickColumn(record, COLUMN_MAP.lat));
      let lng = parseFloat(pickColumn(record, COLUMN_MAP.lng));
      const alt = parseFloat(pickColumn(record, COLUMN_MAP.alt)) || 0;

      if (alt <= 0) continue; // 높이 0인 레코드 제외

      if ((!lat || !lng) && region) {
        const geo = await geocode(region);
        if (geo) { lat = geo.lat; lng = geo.lng; }
      }
      if (!lat || !lng) continue; // 좌표 없는 레코드 제외

      // 중복 산명 처리: "산이름(시군구)"
      let finalName = name;
      if (seenNames.has(name)) {
        const gugun = (region.match(/([가-힣]+[시군구])/) || [])[1] || '';
        finalName = gugun ? `${name}(${gugun})` : name;
      }
      seenNames.set(name, (seenNames.get(name) || 0) + 1);

      const type = pickColumn(record, COLUMN_MAP.type) || '일반';
      let tier = 3;
      if (TIER1_NAMES.has(name) || NATIONAL_PARK_TYPES.has(type)) tier = 1;
      else if (PROVINCIAL_PARK_TYPES.has(type)) tier = 2;

      mountains.push({
        id: slugify(finalName, mountains.length),
        name: finalName,
        region,
        lat, lng,
        alt: Math.round(alt),
        type,
        rating: null,
        tier,
        tags: [`${Math.round(alt)}m`, type].filter(Boolean),
      });
    }
  }

  if (!mountains.length) {
    console.error('\n❌ 변환된 산 데이터가 0건입니다.');
    console.error('   위에 출력된 헤더를 보고 COLUMN_MAP 값을 실제 컬럼명으로 맞춘 뒤 다시 실행하세요.\n');
    process.exit(1);
  }

  const out =
    `// 자동 생성됨: scripts/build-mountains.js\n` +
    `// 생성 시각: ${new Date().toISOString()}\n` +
    `const MOUNTAINS = ${JSON.stringify(mountains, null, 2)};\n`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, out, 'utf-8');
  console.log(`\n✅ ${mountains.length}개 산 데이터를 ${OUT_FILE} 에 저장했습니다.`);
}

main();
