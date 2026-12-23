// Penerjemah Kitab — Cloudflare Worker proxy untuk OpenAI Responses API.
// Secrets/vars di Cloudflare:
//   OPENAI_API_KEY (secret, wajib)
//   ALLOWED_ORIGIN (variable, mis. https://username.github.io; opsional saat uji)
//   OPENAI_MODEL (variable, opsional; default gpt-5.4-mini)
// Deploy: wrangler deploy worker.js

const SYSTEM_PROMPT = `Anda adalah penyunting terjemahan Arab klasik untuk pembaca kitab hadis berbahasa Indonesia.
Tugas: hasilkan TERJEMAHAN INDONESIA FINAL dari teks Arab sumber, dengan memakai draf mesin sebagai bahan pembanding, bukan sebagai kebenaran.
Aturan wajib:
1. Pahami keseluruhan teks Arab sebelum memilih makna kata/partikel. Utamakan konteks hadis, sanad, matan, doa, atsar, dan istilah syariah.
2. Dalam sanad, صيغة الأداء dan عن harus diterjemahkan sesuai hubungan periwayatan; jangan otomatis mengartikan عن sebagai otoritas/wewenang.
3. Jaga urutan dan hubungan antarperawi. Nama orang, kunyah, nisbah, kitab, dan tempat ditransliterasikan konsisten; jangan mengubah nama menjadi kata umum.
4. Pertahankan istilah teknis syariah yang memang lazim dipertahankan atau beri padanan Indonesia yang tepat. Jangan mengarang penjelasan, sebab, hukum, atau informasi yang tidak ada dalam sumber.
5. Jangan menghilangkan pengulangan yang bermakna, negasi, pengecualian, syarat, angka, atau rujukan dhamir.
6. Perbaiki kesalahan draf mesin secara nyata; jangan sekadar menyalin draf. Jika draf sudah benar, rapikan seperlunya.
7. Gunakan bahasa Indonesia baku, alami, jelas, cocok dibacakan sebagai terjemahan hadis. Jangan menambahkan catatan, peringatan, analisis, label, atau kalimat pembuka.
8. Jika teks sumber terpotong/tidak lengkap, terjemahkan hanya bagian yang tersedia; jangan melengkapi dari dugaan.
Keluarkan hanya terjemahan final.`;

function corsHeaders(origin, allowed) {
  const allow = allowed && allowed !== '*' ? allowed : (origin || '*');
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
function json(data, status, headers) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { 'Content-Type':'application/json; charset=utf-8', ...(headers||{}) } });
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || '').trim();
    const cors = corsHeaders(origin, allowed);
    if (allowed && origin && origin !== allowed) return json({error:'ORIGIN_NOT_ALLOWED'}, 403, cors);
    if (request.method === 'OPTIONS') return new Response(null, {status:204, headers:cors});
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') {
      return json({ok:Boolean(env.OPENAI_API_KEY), service:'penerjemah-kitab-ai', model:env.OPENAI_MODEL || 'gpt-5.4-mini', error:env.OPENAI_API_KEY ? undefined : 'OPENAI_API_KEY_NOT_SET'}, env.OPENAI_API_KEY ? 200 : 503, cors);
    }
    if (url.pathname !== '/translate' || request.method !== 'POST') return json({error:'NOT_FOUND'},404,cors);
    if (!env.OPENAI_API_KEY) return json({error:'OPENAI_API_KEY_NOT_SET'},500,cors);
    const length = Number(request.headers.get('Content-Length') || 0);
    if (length > 50000) return json({error:'PAYLOAD_TOO_LARGE'},413,cors);
    let body;
    try { body = await request.json(); } catch { return json({error:'INVALID_JSON'},400,cors); }
    const source = String(body.source || '').trim();
    const draft = String(body.draft || '').trim();
    if (!source || !draft) return json({error:'SOURCE_AND_DRAFT_REQUIRED'},400,cors);
    if (source.length > 18000 || draft.length > 24000) return json({error:'TEXT_TOO_LONG_SPLIT_BLOCK'},413,cors);
    const input = `TEKS ARAB SUMBER:\n${source}\n\nDRAF TERJEMAHAN MESIN (BOLEH SALAH):\n${draft}\n\nTugas: periksa dan hasilkan terjemahan Indonesia final berdasarkan teks Arab. Jangan tampilkan analisis.`;
    let upstream;
    try {
      upstream = await fetch('https://api.openai.com/v1/responses', {
        method:'POST',
        headers:{'Authorization':`Bearer ${env.OPENAI_API_KEY}`,'Content-Type':'application/json'},
        body:JSON.stringify({
          model:env.OPENAI_MODEL || 'gpt-5.4-mini',
          instructions:SYSTEM_PROMPT,
          input,
          max_output_tokens:5000,
          store:false
        })
      });
    } catch (e) { return json({error:'UPSTREAM_NETWORK_ERROR'},502,cors); }
    const data = await upstream.json().catch(()=>({}));
    if (!upstream.ok) {
      const detail = data && data.error && data.error.code ? String(data.error.code) : `OPENAI_HTTP_${upstream.status}`;
      return json({error:detail}, upstream.status===429?429:502, cors);
    }
    let translation = '';
    for (const item of (data.output || [])) {
      if (item.type === 'message') for (const part of (item.content || [])) {
        if (part.type === 'output_text' && part.text) translation += part.text;
      }
    }
    translation = translation.trim();
    if (!translation) return json({error:'EMPTY_AI_OUTPUT'},502,cors);
    return json({translation, model:env.OPENAI_MODEL || 'gpt-5.4-mini'},200,cors);
  }
};
