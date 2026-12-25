/* UI navigasi v10.73 — Perpustakaan Kitab Salaf */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const home = $('screenHome');
  if (!home || $('appFrontPage')) return;

  const splash = $('appSplash');
  const nav = $('appNavControls');
  const kitabHeader = $('globalKitabHeader');
  const toc = $('tocSection');
  const output = $('output');
  const audio = $('audioPlayer');
  const status = $('status');

  const cards = [...home.children].filter(el => el.classList?.contains('card'));
  const settingsCard = $('homeSettingsCard');
  const downloaderCard = $('globalDownloaderCard');
  const importCard = cards.find(el => (el.querySelector('h3')?.textContent || '').includes('Pilih Kitab Baru'));
  const savedCard = cards.find(el => !!el.querySelector('#kitabListContainer'));

  // Lepas kerangka tab lama, tetapi pertahankan semua kartu dan kontrol asli.
  [
    home.querySelector(':scope > h2'),
    home.querySelector(':scope > .home-main-tabs'),
    $('mainPaneSettings'),
    $('mainPaneBooks')
  ].forEach(el => el?.remove());

  const style = document.createElement('style');
  style.textContent = `
    #appFrontPage{position:fixed;inset:0;z-index:6000;display:flex;flex-direction:column;
      align-items:center;justify-content:center;box-sizing:border-box;padding:92px 20px 28px;
      color:#fff;text-align:center;overflow:auto;background:#352516}
    #appFrontPage:before{content:"";position:absolute;inset:0;z-index:-2;
      background:url("images/splash-books.jpg") center/cover no-repeat}
    #appFrontPage:after{content:"";position:absolute;inset:0;z-index:-1;
      background:linear-gradient(180deg,#0007,#000b)}
    #appFrontPage h1{margin:0 0 13px;font-size:clamp(28px,7vw,42px);line-height:1.2;
      color:#fff;text-shadow:0 2px 9px #000}
    #appFrontPage .v1073-subtitle{max-width:440px;margin:0 0 30px;font-size:16px;
      line-height:1.55;color:#fff;text-shadow:0 2px 6px #000}
    .v1073-top-actions{position:absolute;top:calc(14px + env(safe-area-inset-top));
      left:14px;right:14px;display:flex;gap:10px}
    .v1073-top-actions button{flex:1;min-width:0;margin:0;padding:13px 8px;
      border:1px solid #ffffff80;border-radius:10px;background:#fff;color:#263445;
      font-size:14px;font-weight:700}
    #v1073StartReading{width:min(270px,90%);margin:0;padding:15px 18px;border:0;
      border-radius:12px;background:#198754;color:#fff;font-size:18px;font-weight:700}
    .v1073-page{display:none;box-sizing:border-box;min-height:100vh;padding:12px 12px 100px;
      background:var(--bg,#f4f4f4);color:var(--text,#333)}
    .v1073-page.v1073-active{display:block}
    .v1073-page-head{position:sticky;top:0;z-index:100;display:flex;align-items:center;
      gap:12px;margin:-2px -2px 14px;padding:7px 2px 10px;background:var(--bg,#f4f4f4)}
    .v1073-page-head h2{flex:1;margin:0;text-align:left;font-size:19px;color:var(--header,#2c3e50)}
    .v1073-back{width:auto;margin:0;padding:9px 13px;border-radius:8px;
      background:#6c757d;color:#fff;font-size:13px}
    .v1073-menu-choices{display:flex;flex-direction:column;gap:13px;max-width:620px;margin:28px auto}
    .v1073-menu-choices button{width:100%;margin:0;padding:18px 15px;text-align:left;
      border-radius:10px;background:var(--card,#fff);color:var(--text,#333);
      border:1px solid var(--border,#ddd)}
    .v1073-menu-choices strong{display:block;font-size:16px;margin-bottom:5px}
    .v1073-menu-choices small{font-size:12px;font-weight:400;opacity:.8}
    body.v1073-menu-open{overflow:hidden}
    #appNavControls.v1073-nav-hidden{display:none!important}
    #globalKitabHeader.v1073-hidden{display:none!important}
    @media(min-width:700px){.v1073-page{max-width:900px;margin:0 auto}}
  `;
  document.head.appendChild(style);

  function makePage(id, title) {
    const page = document.createElement('section');
    page.id = id;
    page.className = 'v1073-page';
    const head = document.createElement('header');
    head.className = 'v1073-page-head';
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'v1073-back';
    back.textContent = '◀ Kembali';
    back.addEventListener('click', goBack);
    const h = document.createElement('h2');
    h.textContent = title;
    head.append(back, h);
    page.appendChild(head);
    document.body.insertBefore(page, toc || output || null);
    return page;
  }

  const front = document.createElement('section');
  front.id = 'appFrontPage';
  front.innerHTML = `
    <div class="v1073-top-actions">
      <button type="button" id="v1073SettingsButton">⚙️ Pengaturan</button>
      <button type="button" id="v1073ManageButton">📚 Kelola Kitab</button>
    </div>
    <h1>Baca Kitab Terjemahan</h1>
    <p class="v1073-subtitle">Pilih Kitab Anda, Kami Terjemahkan dan Kami Bacakan.</p>
    <button type="button" id="v1073StartReading">▶ Mulai Membaca</button>`;
  document.body.appendChild(front);

  const settingsPage = makePage('v1073SettingsPage', 'Pengaturan');
  const managePage = makePage('v1073ManagePage', 'Kelola Kitab');
  const downloadedPage = makePage('v1073DownloadedPage', 'Kitab Terunduh');
  const searchPage = makePage('v1073SearchPage', 'Cari & Unduh Kitab');
  if (settingsCard) settingsPage.appendChild(settingsCard);
  if (downloaderCard) searchPage.appendChild(downloaderCard);

  const choices = document.createElement('div');
  choices.className = 'v1073-menu-choices';
  choices.innerHTML = `
    <button type="button" id="v1073DownloadedButton">
      <strong>📚 Kitab Terunduh</strong><small>Lihat kitab yang sudah tersimpan di aplikasi.</small>
    </button>
    <button type="button" id="v1073SearchButton">
      <strong>🔎 Cari & Unduh Kitab</strong><small>Cari kitab dari sumber yang tersedia.</small>
    </button>`;
  managePage.appendChild(choices);

  const homeTitle = document.createElement('h2');
  homeTitle.textContent = '📖 Perpustakaan Kitab Salaf';
  homeTitle.style.margin = '0 0 16px';
  home.insertBefore(homeTitle, home.firstChild);

  let current = 'front';
  const previousPopstate = window.onpopstate;

  function moveSavedCard(target) {
    if (savedCard && target && savedCard.parentElement !== target) target.appendChild(savedCard);
  }
  function hideReaderParts() {
    if (toc) toc.style.display = 'none';
    if (output) output.style.display = 'none';
    if (audio) audio.style.display = 'none';
    if (status) status.style.display = 'none';
    if (kitabHeader) kitabHeader.classList.add('v1073-hidden');
  }
  function hideMenus() {
    front.style.display = 'none';
    [settingsPage, managePage, downloadedPage, searchPage].forEach(p => p.classList.remove('v1073-active'));
    home.style.display = 'none';
    hideReaderParts();
    if (nav) nav.classList.add('v1073-nav-hidden');
    document.body.classList.add('v1073-menu-open');
  }
  function showPage(name, page, addHistory = true) {
    hideMenus();
    page.classList.add('v1073-active');
    current = name;
    if (addHistory) history.pushState({v1073Page:name}, '', location.href);
    window.scrollTo(0, 0);
  }
  function showFront(addHistory = true) {
    hideMenus();
    front.style.display = 'flex';
    current = 'front';
    if (addHistory) history.pushState({v1073Page:'front'}, '', location.href);
    window.scrollTo(0, 0);
  }
  function showReading(addHistory = true) {
    hideMenus();
    moveSavedCard(home);
    if (importCard && importCard.parentElement !== home) home.appendChild(importCard);
    home.style.display = 'block';
    current = 'reading';
    document.body.classList.remove('v1073-menu-open');
    if (nav) nav.classList.remove('v1073-nav-hidden');
    if (status) status.style.display = '';
    if (addHistory) history.pushState({v1073Page:'reading'}, '', location.href);
    const back = $('appNavBack');
    if (back) {
      back.disabled = false;
      back.style.opacity = '1';
      back.onclick = function (ev) {
        ev.preventDefault();
        if ((toc && toc.style.display === 'block') || (output && output.style.display === 'block')) {
          if (typeof window.navigasiMundur === 'function') window.navigasiMundur();
        } else {
          goBack();
        }
      };
    }
    window.scrollTo(0, 0);
  }
  function goBack() {
    if (current === 'front') {
      if (confirm('Keluar dari aplikasi?\\nPilih OK untuk keluar, atau Batal untuk tetap.')) {
        window.location.href = 'about:blank';
      }
      return;
    }
    if (current === 'downloaded' || current === 'search') {
      showPage('manage', managePage, false);
      return;
    }
    if (current === 'settings' || current === 'manage' || current === 'reading') {
      showFront(false);
    }
  }
  function openDownloaded() {
    showPage('downloaded', downloadedPage);
    moveSavedCard(downloadedPage);
  }

  $('v1073SettingsButton').addEventListener('click', () => showPage('settings', settingsPage));
  $('v1073ManageButton').addEventListener('click', () => showPage('manage', managePage));
  $('v1073StartReading').addEventListener('click', () => showReading(true));
  $('v1073DownloadedButton').addEventListener('click', openDownloaded);
  $('v1073SearchButton').addEventListener('click', () => showPage('search', searchPage));

  window.onpopstate = function (event) {
    const tocOpen = toc && toc.style.display === 'block';
    const readerOpen = output && output.style.display === 'block';
    if (current === 'reading' && (tocOpen || readerOpen)) {
      if (typeof previousPopstate === 'function') return previousPopstate.call(window, event);
      return;
    }
    if (current === 'downloaded' || current === 'search') {
      showPage('manage', managePage, false);
      history.pushState({v1073Page:'manage'}, '', location.href);
    } else if (current !== 'front') {
      showFront(false);
      history.pushState({v1073Page:'front'}, '', location.href);
    } else {
      goBack();
      history.pushState({v1073Page:'front'}, '', location.href);
    }
  };

  splash?.remove();
  showFront(false);
  history.pushState({v1073Page:'front'}, '', location.href);
})();
