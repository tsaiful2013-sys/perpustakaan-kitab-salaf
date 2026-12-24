// Kamus, pemotongan kontekstual, cache kompatibel, dan pemeriksa hasil.
/* PATCH PERBAIKAN PENERJEMAH KITAB — versi 5 */
(function () {
  if (window.__kitabPatchV4) return;
  window.__kitabPatchV4 = true;

  let patchSession = 0;
  let activeController = null;
  let patchWorkerRunning = false;
  let patchQueue = [];
  const patchDelay = ms => new Promise(resolve => setTimeout(resolve, ms));

  function patchHash(text) {
    let h = 2166136261;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }
  function patchBookKey() {
    return (typeof currentKitabId !== 'undefined' && currentKitabId) ? currentKitabId : 'kitab-sementara';
  }
  function patchCacheKey(index, text) {
    return 'v10_27_' + patchBookKey() + '_bab_' + currentBabIndex + '_blk_' + index + '_' + patchHash(text + '|' + glossarySignature());
  }
  // Dipakai penjadwal inti agar pemeriksaan cache memakai kunci yang SAMA
  // dengan worker terjemahan. Ini mencegah hadis lama dianggap belum diterjemahkan.
  window.kitabTranslationCacheKey = patchCacheKey;
  // Kunci identik untuk prefetch halaman tetangga tanpa mengubah halaman aktif.
  window.kitabTranslationCacheKeyForPage = function(pageIndex, index, text) {
    return 'v10_27_' + patchBookKey() + '_bab_' + pageIndex + '_blk_' + index + '_' + patchHash(String(text || '') + '|' + glossarySignature());
  };
  window.clearPendingTranslationQueue = function() { patchQueue = []; }; 
  function patchTitleKey(title) {
    return 'v10_27_' + patchBookKey() + '_judul_' + patchHash(title + '|' + glossarySignature());
  }
  // Baca cache format lama agar hasil terjemahan yang sudah tersimpan
  // tidak hilang saat berpindah ke format cache per kitab.
  function patchAdoptLegacyCache(index, text, isTitle) {
    /* Cache lama dipertahankan, tetapi tidak dipakai otomatis karena belum melalui kamus v5. */
    const oldKey = isTitle
      ? 'judul_' + text
      : 'bab_' + currentBabIndex + '_blk_' + index;
    const newKey = isTitle ? patchTitleKey(text) : patchCacheKey(index, text);
    if (false && !cacheTerjemahan[newKey] && cacheTerjemahan[oldKey]) {
      cacheTerjemahan[newKey] = cacheTerjemahan[oldKey];
      cacheSave();
    }
    return cacheTerjemahan[newKey] || '';
  }
  function patchNewSession() {
    patchSession++;
    if (typeof translationSessionId !== 'undefined') translationSessionId = patchSession;
    if (activeController) {
      try { activeController.abort(); } catch (_) {}
      activeController = null;
    }
    patchQueue = [];
    if (typeof translationQueue !== 'undefined') translationQueue = [];
  }

  function patchUtf8Parts(text, maxBytes) {
    const chars = Array.from(String(text || ''));
    const parts = [];
    let part = '', bytes = 0;
    for (const ch of chars) {
      const n = new TextEncoder().encode(ch).length;
      if (part && bytes + n > maxBytes) {
        parts.push(part);
        part = '';
        bytes = 0;
      }
      part += ch;
      bytes += n;
    }
    if (part) parts.push(part);
    return parts;
  }

  async function patchFetch(url, options, signal) {
    const opts = Object.assign({}, options || {}, { signal });
    let response;
    try {
      response = await fetch(url, opts);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      throw new Error('JARINGAN');
    }
    if (!response.ok) {
      const e = new Error('HTTP_' + response.status);
      e.status = response.status;
      throw e;
    }
    return response;
  }

  async function patchTranslateOneRaw(text, engine, signal) {
    if (engine === 'mymemory') {
      const parts = patchUtf8Parts(text, 380);
      const results = [];
      for (const part of parts) {
        const url = API_MYMEMORY + encodeURIComponent(part) +
          '&langpair=ar|id&de=' + encodeURIComponent(MY_EMAIL);
        const res = await patchFetch(url, {method:'GET'}, signal);
        const data = await res.json();
        if (data.responseStatus === 403 || data.responseStatus === 429) throw new Error('LIMIT');
        const translated = data.responseData && data.responseData.translatedText || '';
        if (!translated || /QUERY LENGTH LIMIT|MYMEMORY WARNING/i.test(translated)) throw new Error('LIMIT');
        results.push(translated.replace(/&#39;/g, "'").replace(/&quot;/g, '"'));
        if (parts.length > 1) await patchDelay(250);
      }
      return results.join(' ');
    }

    if (engine === 'microsoft') {
      const res = await patchFetch(API_MICROSOFT, {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify([text])
      }, signal);
      const data = await res.json();
      const out = data && data[0] && data[0].translations && data[0].translations[0] && data[0].translations[0].text;
      if (!out) throw new Error('FORMAT');
      return out;
    }

    const parts = patchUtf8Parts(text, 1600);
    const results = [];
    for (const part of parts) {
      const url = API_GOOGLE + encodeURIComponent(part);
      const res = await patchFetch(url, {method:'GET',headers:{'Accept':'application/json'}}, signal);
      const data = await res.json();
      if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('FORMAT');
      const out = data[0].map(x => Array.isArray(x) && x[0] ? x[0] : '').join('').trim();
      if (!out) throw new Error('KOSONG');
      results.push(out);
    }
    return results.join(' ');
  }


  /* ===== PENERJEMAH KITAB v6: kamus istilah + pemotongan kontekstual + pemeriksa ===== */
  const BUILTIN_GLOSSARY = window.KITAB_BUILTIN_GLOSSARY || {};
  function getGlossary() {
    const out = Object.assign({}, BUILTIN_GLOSSARY);
    try {
      const raw = localStorage.getItem('kitab_glossary_custom') || '';
      raw.split(/\r?\n/).forEach(line => {
        const i = line.indexOf('=');
        if (i > 0) { const a=line.slice(0,i).trim(), b=line.slice(i+1).trim(); if(a&&b) out[a]=b; }
      });
    } catch (_) {}
    return out;
  }
  function glossarySignature() {
    const g=getGlossary();
    const customContext = (()=>{try{return localStorage.getItem('kitab_context_custom')||'';}catch(_){return '';}})();
    return patchHash(Object.keys(g).sort().map(k=>k+'='+g[k]).join('|')+'|CTX:'+customContext+'|'+((window.KITAB_CONTEXT_ENGINE&&window.KITAB_CONTEXT_ENGINE.version)||'none')+'|'+ARABIC_KEEP_VERSION+'|AI:'+localStorage.getItem('kitab_ai_endpoint')+'|'+localStorage.getItem('kitab_ai_enabled'));
  }
  // Pemotongan internal mesin terjemahan juga mengutamakan tanda baca
  // setelah ambang karakter, sama untuk kitab berbab, tanpa bab, dan hadis.
  function splitContextual(text, limit) {
    const source = String(text || '').replace(/\s+/g, ' ').trim();
    if (!source) return [];
    if (source.length <= limit) return [source];
    const out = [];
    const boundary = /[.!?؟؛…:：,،;；»”’")\]}*—–]/g;
    let rest = source;
    while (rest.length > limit) {
      let cut = -1;
      boundary.lastIndex = limit;
      const match = boundary.exec(rest);
      if (match) cut = match.index + match[0].length;
      if (cut < 0) {
        const guard = Math.min(rest.length, Math.max(limit + 500, Math.floor(limit * 1.5)));
        const nextSpace = rest.indexOf(' ', limit);
        if (nextSpace > 0 && nextSpace <= guard) cut = nextSpace;
        else if (nextSpace > 0) {
          const safeSpace = rest.lastIndexOf(' ', guard);
          cut = safeSpace > 0 ? safeSpace : nextSpace;
        } else cut = rest.length;
      }
      const part = rest.slice(0, cut).trim();
      if (part) out.push(part);
      rest = rest.slice(cut).trim();
      if (!part) break;
    }
    if (rest) out.push(rest);
    return out;
  }

  // Samakan seluruh bentuk tanda petik (termasuk petik pembuka/terbalik)
  // menjadi petik standar agar mesin terjemahan dan TTS tidak memperlakukannya
  // sebagai simbol berbeda. Isi kata dan tanda baca lainnya tetap dipertahankan.
  function normalizeQuoteMarks(value) {
    return String(value ?? '')
      .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB\u2039\u203A\u301D\u301E\u301F\uFF02\u301D\u301F]/g, '"')
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035\uFF07]/g, "'")
      // Tanda grave/backtick ASCII (contoh: ru`usihim) juga dianggap petik biasa.
      .replace(/`/g, "'");
  }

  async function patchTranslateOne(text, engine, signal) {
    text = normalizeQuoteMarks(text);
    const glossary=getGlossary();
    const terms=Object.keys(glossary).sort((a,b)=>b.length-a.length);
    const chunks=splitContextual(text, engine==='microsoft'?4200:engine==='mymemory'?350:1300);
    const translated=[];
    for(let ci=0;ci<chunks.length;ci++){
      let chunk=chunks[ci], replacements=[];
      // أولاً: حماية التراكيب ذات الدلالة السياقية، ومنها عن في أسانيد الحديث.
      if(window.KITAB_CONTEXT_ENGINE){
        const protectedContext=window.KITAB_CONTEXT_ENGINE.protect(chunk);
        chunk=protectedContext.text;
        replacements.push(...protectedContext.replacements);
      }
      // ثانياً: حماية المصطلحات والأسماء المسجلة في القاموس.
      terms.forEach((term)=>{
        if(!chunk.includes(term)) return;
        const token='ZXQGLOSS'+String(replacements.length).padStart(4,'0')+'QXZ';
        chunk=chunk.split(term).join(token); replacements.push([token,glossary[term]]);
      });
      let out=await patchTranslateOneRaw(chunk,engine,signal);
      replacements.forEach(([token,value])=>{
        const escaped=token.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        out=out.replace(new RegExp(escaped,'gi'),value);
      });
      translated.push(out);
      if(ci<chunks.length-1) await patchDelay(180);
    }
    return translated.join('\n\n');
  }
  function assessTranslation(source, result) {
    const flags=[];
    if(/[\u0600-\u06FF]/.test(result)) flags.push('Masih ada huruf Arab pada hasil; periksa kemungkinan bagian belum diterjemahkan.');
    const srcWords=(String(source).match(/\s+/g)||[]).length+1;
    const dstWords=(String(result).match(/\s+/g)||[]).length+1;
    if(srcWords>18 && dstWords<Math.max(3,Math.floor(srcWords*0.18))) flags.push('Hasil jauh lebih pendek dari teks sumber; periksa kemungkinan ada bagian terlewat.');
    if(!String(result).trim()) flags.push('Hasil terjemahan kosong.');
    if(/\bعن\b/.test(String(source)) && /atas\s+(?:wewenang|otoritas)|berdasarkan\s+(?:otoritas|wewenang)/i.test(String(result))) flags.push('Kemungkinan salah makna: عن pada konteks sanad biasanya berarti “dari”. Periksa teks Arab dan konteks perawi.');
    if(/(?:^|\s)(?:من|على|في|إلى|عن|قد|إنّ?)(?:\s|$)/.test(String(source))) flags.push('Terdapat partikel Arab yang maknanya bergantung pada susunan kalimat; periksa kembali konteks nahwu.');
    return flags;
  }
  /* ===== PENYUNTING SEMANTIK AI: sumber Arab + draf mesin ===== */
  function aiEndpoint() {
    return (localStorage.getItem('kitab_ai_endpoint') || '').trim().replace(/\/$/, '');
  }
  function aiEnabled() {
    // AI adalah lapisan opsional; jangan menggagalkan MT utama bila endpoint belum diisi.
    return localStorage.getItem('kitab_ai_enabled') === 'true' && !!aiEndpoint();
  }
  async function aiReviseTranslation(sourceArabic, machineDraft, signal) {
    const endpoint = aiEndpoint();
    if (!endpoint) throw new Error('AI_BELUM_DIKONFIGURASI');
    const response = await patchFetch(endpoint + '/translate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: sourceArabic, draft: machineDraft, task: 'hadith_translation' })
    }, signal);
    const data = await response.json();
    if (!data || typeof data.translation !== 'string' || !data.translation.trim()) {
      throw new Error((data && data.error) || 'HASIL_AI_TIDAK_VALID');
    }
    return data.translation.trim();
  }
  function installAiSettings() {
    const panel = document.getElementById('settingsPanel');
    if (!panel || document.getElementById('kitabAiBox')) return;
    const box = document.createElement('div');
    box.id = 'kitabAiBox';
    box.style.cssText = 'margin-top:14px;padding:12px;border:1px solid var(--border);border-radius:8px';
    const title = document.createElement('strong');
    title.textContent = '🧠 Penyunting Terjemahan Hadis dengan AI';
    title.style.display = 'block'; title.style.marginBottom = '8px';
    const toggleLabel = document.createElement('label');
    toggleLabel.style.cssText = 'display:flex;gap:8px;align-items:center;margin:8px 0;font-weight:600';
    const toggle = document.createElement('input'); toggle.type = 'checkbox'; toggle.id = 'kitabAiEnabled'; toggle.checked = aiEnabled();
    toggleLabel.append(toggle, document.createTextNode('Aktifkan analisis dan perbaikan AI'));
    const endpointLabel = document.createElement('label');
    endpointLabel.textContent = 'Alamat layanan AI (Cloudflare Worker):';
    endpointLabel.style.cssText = 'display:block;margin:10px 0 5px;font-size:13px';
    const endpoint = document.createElement('input'); endpoint.type = 'url'; endpoint.id = 'kitabAiEndpoint';
    endpoint.placeholder = 'https://nama-worker.nama-akun.workers.dev';
    endpoint.value = aiEndpoint(); endpoint.style.cssText = 'width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text)';
    const save = document.createElement('button'); save.className='btn-baca'; save.style.marginTop='9px'; save.textContent='Simpan Pengaturan AI & Terapkan';
    save.onclick = () => {
      const url = endpoint.value.trim().replace(/\/$/, '');
      if (url && !/^https:\/\//i.test(url)) { if(typeof toast==='function') toast('Alamat layanan harus diawali https://'); return; }
      localStorage.setItem('kitab_ai_endpoint', url);
      localStorage.setItem('kitab_ai_enabled', toggle.checked ? 'true' : 'false');
      patchNewSession();
      Object.keys(cacheTerjemahan).filter(k => k.startsWith('v10_27_')).forEach(k => delete cacheTerjemahan[k]);
      cacheSave();
      if(typeof toast==='function') toast(toggle.checked ? (url ? 'AI disimpan. Tekan ulangi terjemah pada hadis untuk menerapkan.' : 'AI aktif, tetapi alamat layanan belum diisi.') : 'Penyunting AI dimatikan.');
    };
    const test = document.createElement('button'); test.className='btn-baca'; test.style.cssText='margin:9px 0 0 6px;background:#2563eb'; test.textContent='Tes koneksi AI';
    test.onclick = async () => {
      const url = endpoint.value.trim().replace(/\/$/, '');
      if (!url) { if(typeof toast==='function') toast('Isi alamat layanan AI terlebih dahulu.'); return; }
      test.disabled=true; test.textContent='Menguji...';
      try {
        const r=await fetch(url+'/health',{headers:{'Accept':'application/json'}});
        const d=await r.json();
        if(!r.ok || !d.ok) throw new Error(d.error || 'HTTP_'+r.status);
        if(typeof toast==='function') toast('Koneksi Worker berhasil. AI siap digunakan.');
      } catch(e) { if(typeof toast==='function') toast('Tes gagal: '+(e.message||'koneksi')); }
      finally { test.disabled=false; test.textContent='Tes koneksi AI'; }
    };
    const note=document.createElement('small');
    note.style.cssText='display:block;margin-top:8px;line-height:1.5;opacity:.85';
    note.textContent='AI menerima teks Arab asli dan draf Google/Bing, lalu menyunting makna serta bahasa Indonesia. Kunci API disimpan di server, bukan di browser. Jika AI aktif tetapi layanan belum terpasang, aplikasi tidak akan berpura-pura bahwa draf mesin sudah diperbaiki.';
    box.append(title,toggleLabel,endpointLabel,endpoint,document.createElement('br'),save,test,note);
    panel.appendChild(box);
  }
  const aiSettingsObserver = new MutationObserver(installAiSettings);
  aiSettingsObserver.observe(document.body,{childList:true,subtree:true});
  setTimeout(installAiSettings,600);

  function installGlossaryUI() {
    const panel=document.getElementById('settingsPanel');
    if(!panel || document.getElementById('kitabGlossaryBox')) return;
    const wrap=document.createElement('div'); wrap.id='kitabGlossaryBox';
    wrap.style.cssText='margin-top:12px;padding:12px;border:1px solid var(--border);border-radius:8px';
    const label=document.createElement('label'); label.textContent='📖 Kamus istilah tambahan (satu istilah per baris: Arab = Indonesia)'; label.style.cssText='display:block;font-weight:bold;margin-bottom:6px';
    const area=document.createElement('textarea'); area.id='kitabGlossaryInput'; area.rows=5; area.style.cssText='width:100%;box-sizing:border-box;padding:9px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--text)';
    area.placeholder='مثلا: الاستصحاب = istishab\nالمصلحة المرسلة = maslahat mursalah';
    area.value=localStorage.getItem('kitab_glossary_custom')||'';
    const save=document.createElement('button'); save.className='btn-baca'; save.style.marginTop='8px'; save.textContent='Simpan Kamus & Perbarui Terjemahan';
    save.onclick=()=>{localStorage.setItem('kitab_glossary_custom',area.value); patchNewSession(); Object.keys(cacheTerjemahan).filter(k=>k.startsWith('v9_')).forEach(k=>delete cacheTerjemahan[k]); cacheSave(); if(typeof toast==='function')toast('Kamus disimpan. Buka ulang bab agar terjemahan memakai kamus terbaru.');};
    const note=document.createElement('small'); note.style.cssText='display:block;margin-top:6px;opacity:.8'; note.textContent='Kamus bawaan mencakup istilah umum fikih, hadis, ibadah, dan nama ulama. Istilah tambahan akan dipertahankan saat Google/Bing menerjemahkan.';
    wrap.append(label,area,save,note);
    const ctxLabel=document.createElement('label'); ctxLabel.textContent='🧭 Padanan frasa kontekstual tambahan (satu frasa per baris: Arab = Indonesia)'; ctxLabel.style.cssText='display:block;font-weight:bold;margin:14px 0 6px';
    const ctxArea=document.createElement('textarea'); ctxArea.id='kitabContextInput'; ctxArea.rows=4; ctxArea.style.cssText=area.style.cssText;
    ctxArea.placeholder='عن فلان = Dari Fulan\nفي سبيل الله = di jalan Allah';
    ctxArea.value=localStorage.getItem('kitab_context_custom')||'';
    const ctxSave=document.createElement('button'); ctxSave.className='btn-baca'; ctxSave.style.marginTop='8px'; ctxSave.textContent='Simpan Padanan Kontekstual';
    ctxSave.onclick=()=>{localStorage.setItem('kitab_context_custom',ctxArea.value);patchNewSession();Object.keys(cacheTerjemahan).filter(k=>k.startsWith('v9_')).forEach(k=>delete cacheTerjemahan[k]);cacheSave();if(typeof toast==='function')toast('Padanan konteks disimpan. Terjemahkan ulang bab agar berlaku.');};
    const ctxNote=document.createElement('small'); ctxNote.style.cssText='display:block;margin-top:6px;opacity:.8'; ctxNote.textContent='Aturan otomatis hanya melindungi pola yang cukup jelas. Kata seperti عن، من، على، في tidak dipadankan tunggal karena maknanya berubah menurut konteks.';
    wrap.append(ctxLabel,ctxArea,ctxSave,ctxNote); panel.appendChild(wrap);
  }
  const glossaryObserver=new MutationObserver(installGlossaryUI);
  glossaryObserver.observe(document.body,{childList:true,subtree:true});
  setTimeout(installGlossaryUI,500);

  // Koreksi akhir untuk partikel عن. Proteksi token dilakukan sebelum MT,
  // tetapi AI penyunting dapat menulis ulang frasa tersebut; karena itu
  // normalisasi ini dijalankan sesudah seluruh tahap terjemahan/AI.
  function enforceAnMinSource(sourceArabic, translated) {
    if (!/(?:^|[^\u0621-\u064A])عن[\u064B-\u065F\u0670\u0640]*(?=\s|$)/.test(String(sourceArabic || ''))) return translated;
    return String(translated || '')
      .replace(/\b(?:atas\s+wewenang|atas\s+otoritas|berdasarkan\s+otoritas|berdasarkan\s+wewenang)\b/gi, 'dari');
  }

  // Pertahankan istilah nahwu/sharaf, contoh i'rab berbahasa Arab,
  // dan nama surah dalam aksara Arab. Bagian lain tetap diterjemahkan.
  const ARABIC_KEEP_VERSION = 'arabic-keep-v1';
  const SURAH_NAMES_AR = [
    'الفاتحة','البقرة','آل عمران','النساء','المائدة','الأنعام','الأعراف','الأنفال','التوبة','يونس',
    'هود','يوسف','الرعد','إبراهيم','الحجر','النحل','الإسراء','الكهف','مريم','طه','الأنبياء','الحج',
    'المؤمنون','النور','الفرقان','الشعراء','النمل','القصص','العنكبوت','الروم','لقمان','السجدة',
    'الأحزاب','سبأ','فاطر','يس','الصافات','ص','الزمر','غافر','فصلت','الشورى','الزخرف','الدخان',
    'الجاثية','الأحقاف','محمد','الفتح','الحجرات','ق','الذاريات','الطور','النجم','القمر','الرحمن',
    'الواقعة','الحديد','المجادلة','الحشر','الممتحنة','الصف','الجمعة','المنافقون','التغابن','الطلاق',
    'التحريم','الملك','القلم','الحاقة','المعارج','نوح','الجن','المزمل','المدثر','القيامة','الإنسان',
    'المرسلات','النبأ','النازعات','عبس','التكوير','الانفطار','المطففين','الانشقاق','البروج','الطارق',
    'الأعلى','الغاشية','الفجر','البلد','الشمس','الليل','الضحى','الشرح','التين','العلق','القدر',
    'البينة','الزلزلة','العاديات','القارعة','التكاثر','العصر','الهمزة','الفيل','قريش','الماعون',
    'الكوثر','الكافرون','النصر','المسد','الإخلاص','الفلق','الناس'
  ];
  const NAHW_SHARF_TERMS = [
    'الإعراب','النحو','الصرف','النحوي','الصرفي','الاسم','الفعل','الحرف','المبتدأ','الخبر',
    'الفاعل','المفعول به','المفعول المطلق','المفعول لأجله','المفعول فيه','نائب الفاعل',
    'الفاعل','المضاف إليه','النعت','الصفة','العطف','التوكيد','البدل','الحال','التمييز',
    'الاستثناء','النداء','المنادى','المجرور','المرفوع','المنصوب','المجزوم','المبني',
    'المعرب','الرفع','النصب','الجر','الجزم','الابتداء','الإضافة','التنوين','التثنية',
    'الجمع','المفرد','جمع التكسير','جمع المذكر السالم','جمع المؤنث السالم','الفعل الماضي',
    'الفعل المضارع','فعل الأمر','فعل ماض','فعل مضارع','فعل أمر','المصدر','اسم الفاعل',
    'اسم المفعول','اسم التفضيل','اسم الإشارة','الاسم الموصول','اسم الشرط','اسم الاستفهام',
    'حروف الجر','حروف النصب','حروف الجزم','حروف العطف','حروف العلة','حروف الزيادة',
    'الميزان الصرفي','وزن','صيغة','باب','الجذر','المجرد','المزيد','الصحيح','المعتل',
    'المثال','الأجوف','الناقص','اللفيف','الإعلال','الإبدال','الإدغام','التصريف','اشتقاق',
    'عامل','معمول','متعلق','جملة اسمية','جملة فعلية','شبه الجملة','خبر مقدم','مبتدأ مؤخر',
    'مضاف','مضاف إليه','منصوب','مجرور','مرفوع','مجزوم'
  ];
  function protectArabicStudyText(source) {
    let text = String(source || '');
    const replacements = [];
    const protect = value => {
      if (!value || !/[\u0600-\u06FF]/.test(value)) return value;
      const token = 'ZXQARKEEP' + String(replacements.length).padStart(4, '0') + 'QXZ';
      replacements.push([token, value]);
      return token;
    };
    // Nama surah: lindungi nama setelah kata سورة, tanpa mengunci kalimat sekitarnya.
    const arabicFlexPattern = value => Array.from(value).map(ch => {
      if (/\s/.test(ch)) return '\\s+';
      const escaped = ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return escaped + '[\\u064B-\\u065F\\u0670\\u0640]*';
    }).join('');
    const surahAlternation = SURAH_NAMES_AR.slice().sort((a,b)=>b.length-a.length)
      .map(arabicFlexPattern).join('|');
    const surahRe = new RegExp('(?<=سورة\\s)(?:' + surahAlternation + ')(?=\\s|[،,:؛.؟!?)]|$)', 'g');
    text = text.replace(surahRe, m => protect(m));

    // Kenali blok pembahasan nahwu/sharaf, termasuk teks yang berharakat.
    const grammarProbe = String(source || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '');
    const grammarContext = /(?:النحو|الصرف|الإعراب|إعراب|الميزان الصرفي|التصريف|حروف الجر|المبتدأ|الخبر|الفاعل|المفعول|منصوب|مرفوع|مجرور|مجزوم|اسم الفاعل|اسم المفعول|الفعل الماضي|الفعل المضارع)/.test(grammarProbe);
    if (grammarContext) {
      // Istilah teknis hanya dikunci bila konteksnya memang pelajaran nahwu/sharaf,
      // agar kata umum seperti الاسم atau الفعل tetap diterjemahkan pada hadis biasa.
      const technicalAlternation = NAHW_SHARF_TERMS.slice().sort((a,b)=>b.length-a.length)
        .map(arabicFlexPattern).join('|');
      const technicalRe = new RegExp('(?<![\u0621-\u064A])(?:' + technicalAlternation + ')(?![\u0621-\u064A])', 'g');
      text = text.replace(technicalRe, m => protect(m));
      const quoteRe = /([«“"])([\u0600-\u06FF][\u0600-\u06FF\s،؛:,.!?؟ـًٌٍَُِّْٰ]*)[»”"]/g;
      text = text.replace(quoteRe, (whole, open, inside) => open + protect(inside) + whole.slice(open.length + inside.length, whole.length));
      // Contoh sesudah penanda seperti مثل / نحو / قولنا juga dipertahankan
      // sampai tanda baca, maksimal 5 kata agar tidak mengunci satu paragraf.
      const exampleRe = /((?:مثل|نحو|كقولنا|قولنا|مثاله|مثال ذلك)\s+)([\u0600-\u06FF][\u0600-\u06FF\sـًٌٍَُِّْٰ]{0,100})/g;
      text = text.replace(exampleRe, (whole, lead, sample) => {
        const words = sample.trim().split(/\s+/);
        const kept = words.slice(0, 5).join(' ');
        const rest = words.slice(5).join(' ');
        return lead + protect(kept) + (rest ? ' ' + rest : '');
      });
    }
    return { text, restore(value) {
      let out = String(value || '');
      replacements.forEach(([token, original]) => {
        const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        out = out.replace(new RegExp(escaped, 'g'), original);
      });
      return out;
    }};
  }

  async function patchTranslate(text, cacheKey, session) {
    if (!text) return '';
    if (cacheTerjemahan[cacheKey]) {
      const normalizedCached = normalizeQuoteMarks(cacheTerjemahan[cacheKey]);
      if (normalizedCached !== cacheTerjemahan[cacheKey]) {
        cacheTerjemahan[cacheKey] = normalizedCached;
        cacheSave(cacheKey);
      }
      return normalizedCached;
    }
    const engine = localStorage.getItem('pilihan_mesin') || 'google';
    const controller = new AbortController();
    activeController = controller;
    let result = '';
    try {
      const protectedText = protectArabicStudyText(text);
      try {
        result = await patchTranslateOne(protectedText.text, engine, controller.signal);
        if (aiEnabled()) {
          result = await aiReviseTranslation(protectedText.text, result, controller.signal);
        }
        result = protectedText.restore(result);
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        const status = err && err.status;
        const permanent = ['LIMIT','FORMAT','KOSONG'].includes(err.message) ||
          status === 400 || status === 401 || status === 403 || status === 404 || status === 413 || status === 429;
        if (!permanent && session === patchSession) {
          await patchDelay(1200);
          const protectedText = protectArabicStudyText(text);
          result = await patchTranslateOne(protectedText.text, engine, controller.signal);
          if (aiEnabled()) result = await aiReviseTranslation(protectedText.text, result, controller.signal);
          result = protectedText.restore(result);
        } else {
          throw err;
        }
      }
      if (session !== patchSession || controller.signal.aborted) return '__CANCELLED__';
      result = normalizeQuoteMarks(enforceAnMinSource(text, result));
      cacheTerjemahan[cacheKey] = result;
      cacheSave();
      return result;
    } catch (err) {
      if (err && err.name === 'AbortError') return '__CANCELLED__';
      return '__ERROR__' + (err && err.message || 'GAGAL');
    } finally {
      if (activeController === controller) activeController = null;
    }
  }

  window.queueTranslation = function(index, text, oldKey) {
    const key = patchCacheKey(index, text);
    patchAdoptLegacyCache(index, text, false);
    if (cacheTerjemahan[key]) {
      const el = document.getElementById('trans-' + index);
      if (el) el.textContent = cacheTerjemahan[key];
      return;
    }
    if (patchQueue.some(t => t.key === key)) return;
    patchQueue.push({index, text, key, session:patchSession});
    if (typeof translationQueue !== 'undefined') translationQueue = patchQueue;
    patchProcessQueue();
  };

  async function patchProcessQueue() {
    if (patchWorkerRunning) return;
    patchWorkerRunning = true;
    try {
      while (patchQueue.length && !(typeof isUserScrolling !== 'undefined' && isUserScrolling)) {
        const task = patchQueue.shift();
        if (task.session !== patchSession || task.key in cacheTerjemahan) continue;
        const el = document.getElementById('trans-' + task.index);
        if (!el) continue;
        el.classList.remove('error');
        el.textContent = 'Menerjemahkan...';
        const result = await patchTranslate(task.text, task.key, task.session);
        if (task.session !== patchSession || result === '__CANCELLED__') continue;
        const liveEl = document.getElementById('trans-' + task.index);
        if (!liveEl) continue;
        if (result.startsWith('__ERROR__')) {
          liveEl.classList.add('error');
          const errCode = result.slice(9);
          liveEl.textContent = errCode === 'AI_BELUM_DIKONFIGURASI'
            ? '⚠️ Penyunting AI belum terhubung. Buka ⚙️ Pengaturan, isi alamat layanan AI, lalu simpan. Draf mesin tidak ditampilkan sebagai hasil akhir.'
            : '⚠️ Gagal memproses terjemahan (' + errCode + '). Periksa koneksi layanan AI atau tekan Coba Lagi.';
          const retry = document.createElement('button');
          retry.className = 'btn-baca';
          retry.style.marginTop = '8px';
          retry.textContent = '🔄 Coba Lagi';
          retry.onclick = () => {
            liveEl.classList.remove('error');
            liveEl.textContent = 'Menunggu antrean terjemahan...';
            window.queueTranslation(task.index, task.text, task.key);
          };
          liveEl.appendChild(document.createElement('br'));
          liveEl.appendChild(retry);
        } else {
          liveEl.classList.remove('error');
          liveEl.textContent = result;
          // Pemeriksaan heuristik tidak ditampilkan kepada pembaca; koreksi semantik dilakukan oleh AI.
        }
        await patchDelay(350);
      }
    } finally {
      patchWorkerRunning = false;
      if (patchQueue.length && !(typeof isUserScrolling !== 'undefined' && isUserScrolling)) patchProcessQueue();
    }
  }
  window.processQueue = patchProcessQueue;

  /* Cache judul juga dipisahkan berdasarkan kitab. */
  window.terjemahkanAPI = async function(text, oldKey) {
    // Cache baru mengikat teks sumber + aturan konteks + kamus + setelan AI.
    // Cache lama tidak boleh melewati saringan yang sekarang diperbaiki.
    const key = String(oldKey || '').startsWith('judul_')
      ? patchTitleKey(text)
      : (String(oldKey || '').startsWith('v10_27_')
          ? oldKey
          : 'v10_27_' + patchBookKey() + '_src_' + patchHash(String(oldKey || '') + '|' + String(text || '') + '|' + glossarySignature()));
    return patchTranslate(text, key, patchSession);
  };

  /* Pindah bab/kitab membatalkan permintaan lama; worker lama tidak boleh menulis ke layar baru. */
  const originalBukaBab = window.bukaBab;
  if (typeof originalBukaBab === 'function') {
    window.bukaBab = async function(...args) {
      patchNewSession();
      return originalBukaBab.apply(this, args);
    };
  }
  const originalProsesTeks = window.prosesTeks;
  if (typeof originalProsesTeks === 'function') {
    window.prosesTeks = function(...args) {
      patchNewSession();
      return originalProsesTeks.apply(this, args);
    };
  }
  const originalKembaliAwal = window.kembaliKeAwal;
  if (typeof originalKembaliAwal === 'function') {
    window.kembaliKeAwal = function(...args) {
      patchNewSession();
      return originalKembaliAwal.apply(this, args);
    };
  }

  /* Pergantian mesin mengulang hanya blok yang sedang terlihat/belum selesai. */
  window.ubahMesinPenerjemah = function() {
    const select = document.getElementById('mesinSelect');
    if (!select) return;
    localStorage.setItem('pilihan_mesin', select.value);
    patchNewSession();
    document.querySelectorAll('.hadis-block').forEach(block => {
      const rect = block.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return;
      const idx = Number(block.getAttribute('data-index'));
      const arabic = block.querySelector('.arabic');
      const trans = document.getElementById('trans-' + idx);
      if (!arabic || !trans) return;
      trans.classList.remove('error');
      trans.textContent = 'Menunggu antrean terjemahan...';
      window.queueTranslation(idx, arabic.textContent, '');
    });
    if (typeof toast === 'function') toast('🔄 Mesin penerjemah diganti. Blok yang terlihat akan diproses ulang.');
    if (typeof isAutoPlaying !== 'undefined' && isAutoPlaying) {
      window.speechSynthesis.cancel();
      if (!isPaused) setTimeout(() => bacakanOtomatis(currentPlayingIndex), 400);
    }
  };

  /* Gunakan cache v3 saat membuka bab: cache lama tetap disimpan dan tidak dihapus. */
  const originalUlangi = window.ulangiTerjemah;
  window.ulangiTerjemah = function(index) {
    const block = document.getElementById('hadis-block-' + index);
    const arabic = block && block.querySelector('.arabic');
    const trans = document.getElementById('trans-' + index);
    if (!arabic || !trans) return;
    const key = patchCacheKey(index, arabic.textContent);
    delete cacheTerjemahan[key];
    trans.textContent = 'Menunggu antrean terjemahan...';
    trans.classList.remove('error');
    window.queueTranslation(index, arabic.textContent, key);
  };

  /* Cache judul bab v3 ditampilkan konsisten pada daftar isi dan header. */
  const originalTampilkanDaftarIsi = window.tampilkanDaftarIsi;
  if (typeof originalTampilkanDaftarIsi === 'function') {
    window.tampilkanDaftarIsi = async function(...args) {
      const result = await originalTampilkanDaftarIsi.apply(this, args);
      parsedData.forEach((bab, i) => {
        const el = document.getElementById('bab-trans-' + i);
        const cached = patchAdoptLegacyCache(i, bab.namaBab, true);
        if (el && cached) el.textContent = cached;
      });
      return result;
    };
  }

  console.info('Penerjemah Kitab v10.27 aktif — konteks frasa dan pemeriksa makna (kamus, konteks, pemeriksa).');
})();
