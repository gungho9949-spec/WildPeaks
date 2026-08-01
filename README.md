# WildPeaks — 대한민국 명산 실시간 날씨 + 맛집 + CCTV

Golfnono 스타일을 그대로 계승한, 순수 HTML + Vanilla JS 등산 정보 웹앱입니다.

## 기술 스택

- 프레임워크 없음 (단일 `index.html`, 빌드 도구 없음)
- 지도: 카카오맵 JavaScript SDK (+ MarkerClusterer)
- 날씨: Open-Meteo API (무료, 키 불필요)
- 레이더: Windy iframe 임베드
- 맛집: 카카오 로컬 API (category_group_code=FD6) — `/api/restaurants` 프록시 경유
- CCTV: ITS 국가교통정보센터 API — `/api/cctv` 프록시 경유, hls.js 재생
- 배포: Vercel

## 로컬 실행

정적 파일만 볼 때 (지도/날씨/등산로 확인용, `/api` 함수는 동작 안 함):

```bash
npx serve -l 5500
```

`/api/cctv`, `/api/restaurants`까지 포함해 전체 기능을 로컬에서 테스트하려면 Vercel CLI가 필요합니다.

```bash
npm i -g vercel
vercel dev
```

이때 프로젝트 루트에 `.env` 파일을 만들어 아래 환경변수를 넣어야 합니다.

```
KAKAO_REST_KEY=카카오_REST_API_키
ITS_API_KEY=국가교통정보센터_API_키
```

## Vercel 배포

1. GitHub 저장소를 Vercel 프로젝트에 연결 (main 브랜치 자동 배포)
2. Vercel 프로젝트 설정 → Environment Variables에 아래 2개 등록
   - `KAKAO_REST_KEY`
   - `ITS_API_KEY`
3. 카카오 개발자센터 → 사용 중인 앱의 Web 플랫폼 도메인에 실제 배포 도메인 등록 (예: `https://wildpeaks.vercel.app`)

카카오맵 **JavaScript 키**는 `index.html`에 직접 들어가 있습니다(클라이언트 키는 노출이 전제이며, 도메인 화이트리스트로 방어). **REST 키/ITS 키는 절대 클라이언트 코드에 두지 않고** `/api/*.js` 서버리스 함수에서 `process.env`로만 읽습니다.

## 알려진 제한사항 (현재 단계 기준)

- `data/mountains.js`가 아직 없고, `index.html`에 tier1 명산 20개가 임시 하드코딩되어 있습니다. 좌표·고도는 근사치이며 공공데이터포털 CSV로 검증 전입니다.
- 등산로(trails) 코스명은 실제 등산로이지만, 거리·소요시간 수치는 국립공원공단 데이터로 검증 전인 잠정치입니다.
- `KAKAO_REST_KEY`/`ITS_API_KEY`가 설정되지 않으면 맛집·CCTV 패널은 "정보를 가져올 수 없습니다" 안내와 재시도 버튼을 보여줍니다 (정상 동작이며 Vercel 배포 후 환경변수 등록 시 해결됩니다).

## 남은 작업 (scripts/build-mountains.js 실행)

산림청 CSV를 `raw/` 폴더에 넣고 아래 명령을 실행하면 `data/mountains.js`가 생성됩니다. 자세한 내용은 `scripts/build-mountains.js` 상단 주석을 참고하세요.

```bash
node scripts/build-mountains.js
```
