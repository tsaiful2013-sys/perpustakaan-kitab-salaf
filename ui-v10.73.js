/* Navigasi antarmuka v10.73 — hanya mengatur perpindahan layar. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const home = $('screenHome');
  if (!home || $('appFrontPage')) return;

  const settingsCard = $('homeSettingsCard');
  const downloaderCard = $('globalDownloaderCard');
  const savedCard = [...home.children].find(el => el.classList?.contains('card') && el.querySelector('#kitabListContainer'));
  const importCard = [...home.children].find(el => el.classList?.contains('card') && (el.querySelector('h3')?.textContent || '').includes('Pilih Kitab Baru'));
  const splash = $('appSplash');
  const nav = $('appNavControls');
  const toc = $('tocSection');
  const output = $('output');
  const status = $('status');
  const player = $('audioPlayer');
  const kitabHeader = $('globalKitabHeader');

  // Hapus tombol lama yang membuka modal pengelolaan dari kartu Pengaturan.
  settingsCard?.querySelector('button[onclick="bukaKelolaKitab()"]')?.remove();

  const style = document.createElement('style');
  style.textContent = `
    #appFrontPage{position:fixed;inset:0;z-index:7000;display:flex;flex-direction:column;align-items:center;justify-content:center;box-sizing:border-box;padding:100px 22px 30px;color:#fff;text-align:center;overflow:auto;background:#302114}
    #appFrontPage:before{content:"";position:absolute;inset:0;z-index:-2;background:url("Images/splash-books.jpg") center/cover no-repeat}
    #appFrontPage:after{content:"";position:absolute;inset:0;z-index:-1;background:linear-gradient(180deg,#0008,#000b)}
    #appFrontPage h1{margin:0 0 12px;font-size:clamp(28px,7vw,42px);line-height:1.2;color:#fff;text-shadow:0 2px 10px #000}
    #appFrontPage p{max-width:440px;margin:0 0 28px;font-size:16px;line-height:1.55;color:#fff;text-shadow:0 2px 7px #000}
    .v1073-front-top{position:absolute;top:calc(12px + env(safe-area-inset-top));right:12px}
    .v1073-front-top button,.v1073-front-actions button{border:1px solid #ffffff99;border-radius:11px;padding:13px 17px;font-weight:700;font-size:15px}
    .v1073-front-top button{background:#fff;color:#263445}
    .v1073-front-actions{display:flex;gap:12px;flex-wrap:wrap;justify-content:center}
    #v1073Enter{background:#198754;color:#fff;min-width:145px}#v1073Exit{background:#fff;color:#333;min-width:120px}
    .v1073-screen{display:none;box-sizing:border-box;min-height:100vh;padding:calc(12px + env(safe-area-inset-top)) 12px 28px;background:var(--bg,#f4f4f4);color:var(--text,#333)}
    .v1073-screen.active{display:block}
    .v1073-screen-head{display:flex;align-items:center;gap:12px;margin:0 0 14px;padding:4px 0 10px;border-bottom:1px solid var(--border,#ddd)}
    .v1073-screen-head h2{flex:1;margin:0;font-size:19px;color:var(--header,#2c3e50)}
    .v1073-back{width:auto;margin:0;padding:9px 13px;border-radius:8px;background:#6c757d;color:#fff;font-size:13px}
    #v1073AboutPage{color:#202124!important;background:#f3f4f6!important}
    #v1073AboutPage .v1073-screen-head h2{color:#172554!important}
    #v1073AboutPage .v1073-about-copy{max-width:720px;margin:18px auto;padding:20px;border:1px solid #d1d5db;border-radius:12px;background:#fff!important;color:#202124!important;line-height:1.75;box-shadow:0 2px 10px #00000012}
    #v1073AboutPage .v1073-about-copy h3,#v1073AboutPage .v1073-about-copy p{color:#202124!important}
    #v1073HomeTop{display:flex;gap:10px;align-items:center;justify-content:space-between;margin:0 0 12px}
    #v1073HomeTop button{width:auto;flex:1;margin:0;padding:12px 8px;font-size:14px}
    #screenHome>h2{margin:8px 0 14px;text-align:center}
    #screenHome>#savedKitabCard{display:block!important}
    #screenHome .home-main-tabs,#screenHome #mainPaneSettings,#screenHome #mainPaneBooks{display:none!important}
    #v1073SearchPage #globalDownloaderCard,#v1073SearchPage #savedKitabCard{display:block}
    #v1073SearchPage #savedKitabCard{margin-top:18px}
    #v1073SearchPage .v1073-list-note{font-size:12px;color:var(--muted,#777);margin:0 0 10px}
    body.v1073-menu-open{overflow:hidden}
    #appNavControls.v1073-hidden,#globalKitabHeader.v1073-hidden{display:none!important}
    #appSplash{display:none!important}
    @media(min-width:700px){.v1073-screen{max-width:900px;margin:0 auto}#screenHome{max-width:900px;margin:0 auto}}
  `;
  document.head.appendChild(style);

  function makeScreen(id, title) {
    const page = document.createElement('section');
    page.id = id; page.className = 'v1073-screen';
    const head = document.createElement('header'); head.className = 'v1073-screen-head';
    const back = document.createElement('button'); back.type = 'button'; back.className = 'v1073-back'; back.textContent = '◀ Kembali';
    back.addEventListener('click', () => goBack());
    const h = document.createElement('h2'); h.textContent = title;
    head.append(back, h); page.appendChild(head); document.body.appendChild(page);
    return page;
  }

  const front = document.createElement('section'); front.id = 'appFrontPage';
  front.innerHTML = `<div class="v1073-front-top"><button type="button" id="v1073About">ℹ️ Tentang</button></div><h1>Perpustakaan Kitab Salaf</h1><p>Perpustakaan pribadi untuk membaca, menerjemahkan, dan mendengarkan kitab-kitab berbahasa Arab.</p><div class="v1073-front-actions"><button type="button" id="v1073Enter">▶ Masuk</button><button type="button" id="v1073Exit">Keluar</button></div>`;
  document.body.appendChild(front);

  const settingsPage = makeScreen('v1073SettingsPage', '⚙️ Pengaturan');
  const searchPage = makeScreen('v1073SearchPage', '🔎 Cari & Unduh Kitab');
  const aboutPage = makeScreen('v1073AboutPage', 'ℹ️ Tentang Aplikasi');
  const aboutCopy = document.createElement('div'); aboutCopy.className = 'v1073-about-copy';
  aboutCopy.innerHTML = `<h3>Perpustakaan Kitab Salaf</h3><p>Aplikasi ini membantu membaca kitab-kitab Arab, menampilkan terjemahan Indonesia, dan membacakan teks melalui fitur suara (TTS) pada perangkat.</p><p>Kitab dapat dimasukkan dari berkas TXT/Markdown atau dicari dan diunduh melalui sumber yang tersedia di dalam aplikasi. Kitab dan cache bacaan disimpan pada penyimpanan browser/perangkat ini.</p><p>Aplikasi ini merupakan salinan pribadi. Jaga cadangan data kitab secara berkala melalui menu Pengaturan.</p>`;
  aboutPage.appendChild(aboutCopy);

  // Pindahkan kartu asli; elemen input dan event handler tidak dibuat ulang.
  if (settingsCard) settingsPage.appendChild(settingsCard);
  if (downloaderCard) searchPage.appendChild(downloaderCard);
  if (savedCard) {
    // Daftar kitab asli tetap di halaman utama agar kitab bisa langsung dibuka.
    // Halaman Cari & Unduh mendapat tabel ringkas terpisah.
    const searchSavedCard = document.createElement('div');
    searchSavedCard.id = 'savedKitabCard';
    searchSavedCard.className = 'card';
    const title = document.createElement('h3');
    title.textContent = '📚 Daftar Kitab Tersimpan';
    searchSavedCard.appendChild(title);
    const note = document.createElement('p'); note.className = 'v1073-list-note';
    note.textContent = 'Daftar kitab tersimpan pada perangkat ini. Ketuk nama kitab untuk membacanya; gunakan tombol untuk mengunduh TXT, mengubah kategori, atau menghapus.';
    const tableWrap = document.createElement('div'); tableWrap.id = 'v1073StoredTableWrap'; tableWrap.style.cssText = 'overflow-x:auto;width:100%;';
    tableWrap.innerHTML = '<table id="v1073StoredTable" style="width:100%;border-collapse:collapse;font-size:12px;min-width:420px;"><thead><tr><th style="padding:9px;border:1px solid var(--border,#ddd)">Unduh</th><th style="padding:9px;border:1px solid var(--border,#ddd)">Nama Kitab</th><th style="padding:9px;border:1px solid var(--border,#ddd)">Kategori</th><th style="padding:9px;border:1px solid var(--border,#ddd)">Hapus</th></tr></thead><tbody id="v1073StoredTableBody"><tr><td colspan="4" style="padding:12px;text-align:center">Memuat daftar kitab…</td></tr></tbody></table>';
    searchSavedCard.append(note, tableWrap);
    searchPage.appendChild(searchSavedCard);
  }

  const homeTop = document.createElement('div'); homeTop.id = 'v1073HomeTop';
  homeTop.innerHTML = `<button type="button" class="btn-theme" id="v1073HomeSettings">⚙️ Pengaturan</button><button type="button" class="btn-search" id="v1073HomeSearch">🔎 Cari & Unduh Kitab</button>`;
  home.insertBefore(homeTop, home.firstChild);
  const homeTitle = home.querySelector(':scope > h2'); if (homeTitle) homeTitle.textContent = '📖 Perpustakaan Kitab Salaf';

  let current = 'front';
  let readerActive = false;
  function hideReader() {
    if (toc) toc.style.display = 'none';
    if (output) output.style.display = 'none';
    if (status) status.style.display = 'none';
    if (player) player.style.display = 'none';
    kitabHeader?.classList.add('v1073-hidden');
  }
  function hideScreens() {
    front.style.display = 'none'; home.style.display = 'none';
    [settingsPage, searchPage, aboutPage].forEach(p => p.classList.remove('active'));
    nav?.classList.add('v1073-hidden'); hideReader();
    document.body.classList.add('v1073-menu-open');
  }
  function showFront(push = true) {
    hideScreens(); front.style.display = 'flex'; current = 'front'; readerActive = false;
    document.body.classList.add('app-ready');
    if (push) history.pushState({v1073:'front'}, '', location.href);
    window.scrollTo(0,0);
  }
  function showScreen(name, page) {
    hideScreens(); page.classList.add('active'); current = name; readerActive = false;
    history.pushState({v1073:name}, '', location.href); window.scrollTo(0,0);
    if (name === 'search') renderStoredTable();
  }
  async function renderStoredTable() {
    const body = $('v1073StoredTableBody'); if (!body) return;
    body.innerHTML = '<tr><td colspan="4" style="padding:12px;text-align:center">Memuat daftar kitab…</td></tr>';
    let db;
    try {
      db = await new Promise((resolve,reject) => { const req=indexedDB.open('kitab_db_v1',2); req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error); req.onblocked=()=>reject(new Error('Database sedang dipakai tab lain.')); });
      const metas = await new Promise((resolve,reject) => { const tx=db.transaction('meta','readonly'); const req=tx.objectStore('meta').getAll(); req.onsuccess=()=>resolve(req.result||[]); req.onerror=()=>reject(req.error); });
      metas.sort((a,b)=>(a.folder||'').localeCompare(b.folder||'','id')||(a.nama||'').localeCompare(b.nama||'','id'));
      body.innerHTML='';
      if (!metas.length) { body.innerHTML='<tr><td colspan="4" style="padding:14px;text-align:center;color:#888">Belum ada kitab tersimpan.</td></tr>'; return; }
      metas.forEach(k => {
        const tr=document.createElement('tr');
        const tdDownload=document.createElement('td'); const down=document.createElement('button'); down.type='button'; down.textContent='⬇️ TXT'; down.style.cssText='width:auto;margin:3px;padding:7px 9px;font-size:11px;background:#168a50'; down.onclick=()=>window.eksporKitabKeDownload?.(k.id); tdDownload.appendChild(down);
        const tdName=document.createElement('td'); tdName.style.cssText='padding:8px;border:1px solid var(--border,#ddd)'; const name=document.createElement('button'); name.type='button'; name.textContent=k.nama||k.namaAsli||'Kitab tanpa nama'; name.style.cssText='width:auto;margin:0;padding:5px;background:transparent;color:var(--primary);text-align:left;font-size:12px'; name.onclick=()=>window.bukaKitabDariDB?.(k.id); tdName.appendChild(name);
        const tdCategory=document.createElement('td'); const cat=document.createElement('button'); cat.type='button'; cat.textContent='🏷️ '+(k.folder||'Tanpa Kategori'); cat.style.cssText='width:auto;margin:3px;padding:7px 9px;font-size:11px;background:#64748b'; cat.onclick=()=>window.kelolaKategoriKitab?.(k.id); tdCategory.appendChild(cat);
        const tdDelete=document.createElement('td'); const del=document.createElement('button'); del.type='button'; del.textContent='🗑️'; del.title='Hapus kitab'; del.style.cssText='width:auto;margin:3px;padding:7px 10px;font-size:12px;background:#dc3545'; del.onclick=async()=>{ await window.hapusKitabDB?.(k.id); renderStoredTable(); }; tdDelete.appendChild(del);
        [tdDownload,tdCategory,tdDelete].forEach(td=>td.style.cssText='padding:5px;text-align:center;border:1px solid var(--border,#ddd)'); tr.append(tdDownload,tdName,tdCategory,tdDelete); body.appendChild(tr);
      });
    } catch(e) { body.innerHTML='<tr><td colspan="4" style="padding:12px;color:#b91c1c">Daftar kitab belum dapat dimuat: '+String(e.message||e)+'</td></tr>'; }
    finally { if(db) db.close(); }
  }
  function showHome(push = true) {
    hideScreens(); document.body.classList.add('app-ready'); home.style.display = 'block'; current = 'home'; readerActive = false;
    document.body.classList.remove('v1073-menu-open');
    nav?.classList.add('v1073-hidden');
    if (push) history.pushState({v1073:'home'}, '', location.href);
    window.scrollTo(0,0);
    if (typeof window.renderKitabList === 'function') window.renderKitabList();
  }
  function goBack() {
    if (current === 'about') { showFront(); return; }
    if (current === 'search' || current === 'settings') { showHome(); return; }
    if (current === 'home') { showFront(); return; }
    if (current === 'reading') { showHome(); return; }
    if (current === 'front') {
      // Pada PWA/tab yang dibuka langsung, browser tidak mengizinkan halaman menutup dirinya.
      // Biarkan tombol Back perangkat menutup aplikasi secara normal tanpa dialog situs.
      return;
    }
  }
  $('v1073About').addEventListener('click', () => showScreen('about', aboutPage));
  $('v1073Enter').addEventListener('click', () => showHome());
  $('v1073Exit').addEventListener('click', () => {
    alert('Untuk keluar, gunakan tombol Kembali pada HP. Browser tidak mengizinkan aplikasi menutup dirinya sendiri.');
  });
  $('v1073HomeSettings').addEventListener('click', () => showScreen('settings', settingsPage));
  $('v1073HomeSearch').addEventListener('click', () => showScreen('search', searchPage));

  // Saat kitab dibuka oleh app-core, layar pembaca tetap memakai fungsi aslinya.
  const originalProsesTeks = window.prosesTeks;
  if (typeof originalProsesTeks === 'function') {
    window.prosesTeks = function () {
      const result = originalProsesTeks.apply(this, arguments);
      hideScreens(); current = 'reading'; readerActive = true;
      document.body.classList.remove('v1073-menu-open');
      nav?.classList.remove('v1073-hidden');
      if (status) status.style.display = '';
      if (player) player.style.display = '';
      kitabHeader?.classList.remove('v1073-hidden');
      return result;
    };
  }
  // Satu entri awal untuk menangkap Back pertama; jangan membuat perangkap history
  // berulang yang memunculkan dialog/peringatan saat pengguna keluar dari front page.
  history.replaceState({v1073:'front'}, '', location.href);
  history.pushState({v1073:'front-guard'}, '', location.href);
  window.addEventListener('popstate', function () {
    if (current === 'reading') return; // navigasi isi kitab tetap milik app-core
    if (current === 'front') return;   // biarkan Android/browser menutup PWA/tab secara normal
    goBack();
  });
  // Menangkap tombol Back di bilah navigasi saat sedang berada pada menu.
  const appBack = $('appNavBack');
  if (appBack) appBack.onclick = function (ev) { ev.preventDefault(); if (current === 'reading') { if (typeof window.navigasiMundur === 'function') window.navigasiMundur(); } else goBack(); };

  hideScreens(); showFront(false);
  // Splash lama tidak dipakai; front page gambar menjadi halaman pembuka permanen.
  splash?.remove();
})();
