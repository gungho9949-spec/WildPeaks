/**
 * data.go.kr 오픈API(XML) → data/mountains.js 변환 스크립트
 *
 * 실행:
 *   DATA_GO_KR_KEY=발급받은키 KAKAO_REST_KEY=카카오REST키 node scripts/build-mountains.js
 * (또는 프로젝트 루트 .env에 두 값을 넣고 실행 — .env는 .gitignore에 이미 포함되어 있음)
 *
 * API: 문화체육관광부 "전국산정보 표준데이터" OpenAPI (mntInfoOpenAPI2)
 *   https://apis.data.go.kr/1400000/service/cultureInfoService2/mntInfoOpenAPI2
 *
 * ⚠️ 실제 응답을 확인해본 결과, 이 API는 위경도를 전혀 제공하지 않습니다.
 *    제공 필드: mntiname(산명), mntiadd(소재지), mntihigh(높이), mntilistno(고유번호),
 *              mntidetails(설명), mntiadmin(관리기관), mntiadminnum(관리기관 전화)
 *    → 전체 약 4,705건 전부 카카오 지오코딩으로 좌표를 보완해야 하며,
 *      요청 간 딜레이(150ms) 때문에 전체 실행에 12~15분 정도 걸립니다.
 *
 * ⚠️ tier 분류도 원래 계획(국립공원/도립공원 구분)과 다르게 조정했습니다.
 *    이 API는 공원 구분 필드를 안 줘서, tier1은 100대 명산 목록(TIER1_NAMES) 매칭으로,
 *    tier2는 mntidetails에 실질적인 설명이 있는 산으로, 나머지는 tier3으로 분류합니다.
 *    정확한 국립공원/도립공원 구분이 필요하면 별도 데이터셋을 추가로 받아야 합니다.
 *
 * ⚠️ type(국립공원 등), rating, trails, season, weather 필드는 이 API로 알 수 없는
 *    값이라 지어내지 않고 아예 넣지 않았습니다. index.html의 관련 로직은 이 필드들이
 *    없어도(undefined) 안전하게 동작하도록 이미 짜여 있습니다(예: m.tags || []).
 */

const fs = require('fs');
const path = require('path');

const API_BASE = 'https://apis.data.go.kr/1400000/service/cultureInfoService2/mntInfoOpenAPI2';
const PAGE_SIZE = 1000;
const PAGE_DELAY_MS = 200;
const GEOCODE_DELAY_MS = 150;

const RAW_CACHE = path.join(__dirname, '..', 'raw', 'mountains-raw.json');
const OUT_FILE = path.join(__dirname, '..', 'data', 'mountains.js');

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

// ── XML 파싱 (외부 의존성 없이 정규식 기반 — 이 API 응답이 단순 평면 구조라 충분함) ──
function decodeXmlEntities(str) {
  return str
    .replace(/&#xD;/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXmlEntities(m[1]) : '';
}

function parseItems(xml) {
  const blocks = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  return blocks.map(block => ({
    name: extractTag(block, 'mntiname'),
    address: extractTag(block, 'mntiadd'),
    high: extractTag(block, 'mntihigh'),
    listno: extractTag(block, 'mntilistno'),
    details: extractTag(block, 'mntidetails'),
    adminnum: extractTag(block, 'mntiadminnum'),
  }));
}

function getResultCode(xml) { return (xml.match(/<resultCode>(\d+)<\/resultCode>/) || [])[1] || null; }
function getResultMsg(xml) { return (xml.match(/<resultMsg>([^<]*)<\/resultMsg>/) || [])[1] || ''; }
function getTotalCount(xml) { return parseInt((xml.match(/<totalCount>(\d+)<\/totalCount>/) || [])[1] || '0', 10); }

async function fetchPage(serviceKey, pageNo) {
  const url = `${API_BASE}?serviceKey=${serviceKey}&numOfRows=${PAGE_SIZE}&pageNo=${pageNo}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const xml = await res.text();
  const code = getResultCode(xml);
  if (code !== '00') throw new Error(`API 오류 (resultCode=${code}): ${getResultMsg(xml)}`);
  return xml;
}

async function fetchAllMountains(serviceKey) {
  if (fs.existsSync(RAW_CACHE)) {
    console.log(`캐시 발견: ${RAW_CACHE} — 재사용합니다. (새로 받으려면 이 파일을 지우고 다시 실행하세요)`);
    return JSON.parse(fs.readFileSync(RAW_CACHE, 'utf-8'));
  }

  console.log('1페이지 요청 중...');
  const firstXml = await fetchPage(serviceKey, 1);
  const total = getTotalCount(firstXml);
  const totalPages = Math.ceil(total / PAGE_SIZE);
  console.log(`전체 ${total}건, ${totalPages}페이지 (페이지당 ${PAGE_SIZE}건)`);

  let all = parseItems(firstXml);
  for (let page = 2; page <= totalPages; page++) {
    await new Promise(r => setTimeout(r, PAGE_DELAY_MS));
    const xml = await fetchPage(serviceKey, page);
    all = all.concat(parseItems(xml));
    console.log(`${page}/${totalPages} 페이지 완료 (누적 ${all.length}건)`);
  }
  console.log(`총 ${all.length}건 수신 (totalCount=${total})`);

  fs.mkdirSync(path.dirname(RAW_CACHE), { recursive: true });
  fs.writeFileSync(RAW_CACHE, JSON.stringify(all, null, 2), 'utf-8');
  console.log(`원본 캐시 저장: ${RAW_CACHE}`);
  return all;
}

// ── 지오코딩: 주소 검색 실패 시 "산이름 + 시군구" 키워드 검색으로 재시도 ──
// (산 정상은 정확한 지번이 없는 주소가 많아 address.json만으로는 실패율이 높음)
async function geocodeAddress(kakaoKey, address, name) {
  try {
    const res = await fetch(
      `https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(address)}`,
      { headers: { Authorization: `KakaoAK ${kakaoKey}` } }
    );
    if (res.ok) {
      const data = await res.json();
      const doc = data.documents && data.documents[0];
      if (doc) return { lat: parseFloat(doc.y), lng: parseFloat(doc.x) };
    }
  } catch { /* 폴백으로 진행 */ }

  const sigungu = (address.match(/([가-힣]+[시군구])/g) || []).slice(0, 2).join(' ');
  try {
    const res = await fetch(
      `https://dapi.kakao.com/v2/local/search/keyword.json?query=${encodeURIComponent(name + ' ' + sigungu)}`,
      { headers: { Authorization: `KakaoAK ${kakaoKey}` } }
    );
    if (res.ok) {
      const data = await res.json();
      const doc = data.documents && data.documents[0];
      if (doc) return { lat: parseFloat(doc.y), lng: parseFloat(doc.x) };
    }
  } catch { /* 최종 실패 */ }

  return null;
}

function slugify(name, listno) {
  return `${name.replace(/[^\w가-힣]/g, '')}_${listno}`;
}

async function main() {
  const dataKey = process.env.DATA_GO_KR_KEY;
  const kakaoKey = process.env.KAKAO_REST_KEY;

  if (!dataKey) {
    console.error('\n❌ DATA_GO_KR_KEY 환경변수가 없습니다. 공공데이터포털 인증키를 설정하세요.\n');
    process.exit(1);
  }
  if (!kakaoKey) {
    console.error('\n❌ KAKAO_REST_KEY 환경변수가 없습니다. 이 API는 좌표를 안 줘서 지오코딩용 카카오 REST 키가 필수입니다.\n');
    process.exit(1);
  }

  const raw = await fetchAllMountains(dataKey);

  const seenNames = new Map();
  const mountains = [];
  let skippedNoAlt = 0, skippedNoCoord = 0;

  for (let i = 0; i < raw.length; i++) {
    const r = raw[i];
    if (!r.name) continue;

    const alt = parseFloat(r.high);
    if (!alt || alt <= 0) { skippedNoAlt++; continue; } // 높이 0/없음 제외

    // 중복 산명 처리: "산이름(시군구)"
    let finalName = r.name;
    if (seenNames.has(r.name)) {
      const gugun = (r.address.match(/([가-힣]+[시군구])/) || [])[1] || '';
      finalName = gugun ? `${r.name}(${gugun})` : r.name;
    }
    seenNames.set(r.name, (seenNames.get(r.name) || 0) + 1);

    const geo = await geocodeAddress(kakaoKey, r.address, r.name);
    await new Promise(res => setTimeout(res, GEOCODE_DELAY_MS));
    if (!geo) { skippedNoCoord++; continue; } // 좌표 못 찾은 레코드 제외

    const hasRealDetails = r.details && r.details !== '( - )' && r.details.length > 15;
    const tier = TIER1_NAMES.has(r.name) ? 1 : hasRealDetails ? 2 : 3;

    const entry = {
      id: slugify(finalName, r.listno),
      name: finalName,
      region: r.address,
      lat: geo.lat,
      lng: geo.lng,
      alt: Math.round(alt),
      tier,
      tags: [`${Math.round(alt)}m`],
    };
    if (r.adminnum) entry.phone = r.adminnum;
    mountains.push(entry);

    if ((i + 1) % 100 === 0) {
      console.log(`진행 ${i + 1}/${raw.length} · 저장 ${mountains.length} · 좌표못찾음 ${skippedNoCoord} · 높이없음 ${skippedNoAlt}`);
    }
  }

  console.log(`\n완료: 총 ${mountains.length}개 (높이없음 제외 ${skippedNoAlt}, 좌표못찾음 제외 ${skippedNoCoord})`);

  if (!mountains.length) {
    console.error('❌ 변환된 산 데이터가 0건입니다. DATA_GO_KR_KEY/KAKAO_REST_KEY 값을 확인하세요.\n');
    process.exit(1);
  }

  const out =
    `// 자동 생성됨: scripts/build-mountains.js (data.go.kr mntInfoOpenAPI2 + 카카오 지오코딩)\n` +
    `// 생성 시각: ${new Date().toISOString()}\n` +
    `const MOUNTAINS = ${JSON.stringify(mountains, null, 2)};\n`;

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, out, 'utf-8');
  console.log(`✅ ${OUT_FILE} 저장 완료`);
}

main().catch(e => { console.error('❌ 실패:', e); process.exit(1); });
