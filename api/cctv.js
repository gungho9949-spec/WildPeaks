// ITS 국가교통정보센터 CCTV 프록시
// 클라이언트는 이 엔드포인트만 호출하고, ITS_API_KEY는 서버(Vercel 환경변수)에만 존재한다.
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', 's-maxage=300');

  const { lat, lng, radius = 5000 } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat/lng required', list: [] });

  const API_KEY = process.env.ITS_API_KEY || '';
  if (!API_KEY) return res.status(500).json({ error: 'ITS_API_KEY not configured', list: [] });

  const latF = parseFloat(lat);
  const lngF = parseFloat(lng);
  const radiusKm = (parseFloat(radius) || 5000) / 1000;
  const latDelta = radiusKm / 111;
  const lngDelta = radiusKm / (111 * Math.cos(latF * Math.PI / 180));

  const minY = (latF - latDelta).toFixed(6);
  const maxY = (latF + latDelta).toFixed(6);
  const minX = (lngF - lngDelta).toFixed(6);
  const maxX = (lngF + lngDelta).toFixed(6);

  const base = `https://openapi.its.go.kr:9443/cctvInfo?apiKey=${API_KEY}&cctvType=1&getType=json`
    + `&minX=${minX}&maxX=${maxX}&minY=${minY}&maxY=${maxY}`;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    // 고속도로(ex)와 국도(its) 두 구간을 함께 조회
    const [resEx, resIts] = await Promise.allSettled([
      fetch(`${base}&type=ex`, { signal: ctrl.signal }).then(r => r.json()),
      fetch(`${base}&type=its`, { signal: ctrl.signal }).then(r => r.json()),
    ]);
    clearTimeout(timer);

    const list = [];
    for (const r of [resEx, resIts]) {
      if (r.status === 'fulfilled') {
        const d = r.value;
        const items = d?.response?.data || d?.data || d?.list || [];
        if (Array.isArray(items)) list.push(...items);
      }
    }
    res.status(200).json({ list, total: list.length });
  } catch (e) {
    res.status(502).json({ error: e.message, list: [] });
  }
};
