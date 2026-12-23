/* Proteksi konteks nahwu/hadis yang konservatif; tidak menggantikan i'rab atau tahqiq manusia. */
(function(){
  const cfg = window.KITAB_CONTEXT_RULES || {phrases:{},isnadNames:[]};
  const DIAC = '[\\u064B-\\u065F\\u0670\\u0640]*';
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  function arabicPattern(phrase){
    return phrase.trim().split(/\s+/).map(w=>Array.from(w).map(ch=>esc(ch)+DIAC).join('')).join('\\s+');
  }
  function customPhrases(){
    const out={};
    try { (localStorage.getItem('kitab_context_custom')||'').split(/\r?\n/).forEach(line=>{
      const i=line.indexOf('='); if(i>0){const a=line.slice(0,i).trim(),b=line.slice(i+1).trim();if(a&&b)out[a]=b;}
    }); } catch(_){}
    return out;
  }
  function protect(text){
    let value=String(text||''), replacements=[], n=0;
    const add=(regex, replacement)=>{
      value=value.replace(regex, match=>{
        const token='ZXQCTX'+String(n++).padStart(4,'0')+'QXZ';
        replacements.push([token,replacement]); return token;
      });
    };
    // Frasa lengkap yang stabil: diproses terpanjang lebih dahulu.
    const phrases=Object.assign({},cfg.phrases||{},customPhrases());
    Object.keys(phrases).sort((a,b)=>b.length-a.length).forEach(phrase=>{
      try { add(new RegExp(arabicPattern(phrase),'g'), phrases[phrase]); } catch(_){}
    });
    // Dalam sanad, عن bermakna periwayatan "dari". Lindungi hanya bila sesudahnya
    // terdapat nama/perawi yang dikenal atau konstruksi nama (ابن/أبي/أم/أبو).
    const known=(cfg.isnadNames||[]).map(arabicPattern).join('|');
    const nameLead='(?:أبي|أبو|ابن|بنت|أم|الإمام|الشيخ)'+DIAC+'\\s+[\\u0621-\\u064A\\u064B-\\u065F\\u0670 ]{1,38}';
    const next='(?:'+known+'|'+nameLead+')';
    const isnadRe=new RegExp('عن'+DIAC+'\\s+(?='+next+')','g');
    add(isnadRe,'dari ');
    // Tangani huruf ح yang berdiri sendiri sebagai tanda perpindahan jalur sanad,
    // bukan huruf 'H.' yang diterjemahkan mesin.
    value=value.replace(/(^|\s)ح(?=\s|$)/g,(match,lead)=>{
      const token='ZXQCTX'+String(n++).padStart(4,'0')+'QXZ';
      replacements.push([token,'(perpindahan jalur periwayatan)']);
      return lead+token;
    });
    // Jangan mengartikan setiap عن secara membabi buta. Hanya nama/perawi yang
    // dikenal atau konstruksi nama setelah عن yang diproteksi di atas.
    return {text:value,replacements};
  }
  function restore(text, replacements){
    let out=String(text||'');
    (replacements||[]).forEach(([token,value])=>{
      const re=new RegExp(token.replace(/[.*+?^${}()|[\\]\\\\]/g,'\\$&'),'gi');
      out=out.replace(re,value);
    });
    return out;
  }
  window.KITAB_CONTEXT_ENGINE={protect,restore,version:cfg.version||'8.3.0'};
})();
