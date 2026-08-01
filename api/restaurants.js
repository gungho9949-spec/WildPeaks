// 카카오 로컬 API(category_group_code=FD6) 프록시
// 클라이언트는 이 엔드포인트만 호출하고, KAKAO_REST_KEY는 서버(Vercel 환경변수)에만 존재한다.
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=600');

  const { lat, lng, radius = 5000 } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat/lng required', documents: [] });

  const KEY = process.env.KAKAO_REST_KEY || '';
  if (!KEY) return res.status(500).json({ error: 'KAKAO_REST_KEY not configured', documents: [] });

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(
      `https://dapi.kakao.com/v2/local/search/category.json?category_group_code=FD6&x=${lng}&y=${lat}&radius=${radius}&sort=distance`,
      { headers: { Authorization: `KakaoAK ${KEY}` }, signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (!r.ok) throw new Error(`upstream ${r.status}`);
    const data = await r.json();
    res.status(200).json(data);
  } catch (e) {
    res.status(502).json({ error: e.message, documents: [] });
  }
};
