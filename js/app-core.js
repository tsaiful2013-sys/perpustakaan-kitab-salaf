// Inti aplikasi pembaca kitab — dipertahankan dari versi v6.
// v10.37: indikator aktivitas untuk navigasi dan antrean penerjemahan.
// ============================================================
        // ⚙️ KONFIGURASI MESIN PENERJEMAH
        // ============================================================
        const API_GOOGLE = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=ar&tl=id&dt=t&q=";
        const API_MYMEMORY = "https://api.mymemory.translated.net/get?q=";
        const MY_EMAIL = "tsaiful2014@gmail.com"; // GANTI DENGAN EMAIL ANDA
        const API_MICROSOFT = "https://edge.microsoft.com/translate/translatetext?from=ar&to=id";

        const CACHE_KEY = 'kitab_cache_v4'; // cache baru: kunci ikut identitas teks agar terjemahan antarhadis/kitab tidak tertukar
        const CACHE_MAX_ITEMS = 12000; // pertahankan lebih banyak terjemahan saat pengguna kembali ke bagian sebelumnya
        const FORCE_SEGMENT_SIZE = 750;
        const SEGMENT_SIZE = 250;

        let parsedData = [];
        let cacheTerjemahan = {};
        let currentBabIndex = -1;
        let isAutoPlaying = false;
        let isPaused = false;
        let currentPlayingIndex = 0;
        let isMelanjutkan = false;
        let wakeLock = null;
        let cacheSaveTimer = null;
        const cachePendingWrites = new Set();
        let cacheHydratedFromDB = false;
        let kitabMode = 'hadis';
        // Profil format dikenali otomatis setiap kali file kitab dimuat.
        let kitabFormatInfo = { format: 'Belum dikenali', heading: 'otomatis', confidence: 'rendah', numberedRecords: 0, headingMarkers: 0 };
        
        let currentBabDataBlocks = [];
        // Mencegah judul bab yang sama dibacakan dua kali, tetapi tetap
        // membacakan subbab baru ketika pembaca mencapai hadis pertamanya.
        let ttsBabHeadingTerakhir = '';
        let translationSessionId = 0;
        let lazyObserver = null;
        let scrollIdleTimer = null;
        let isUserScrolling = false;
        let readerScrollHandlerReady = false;

        // === ANTREAN BERDASARKAN JENDELA BACA (HALAMAN AKTIF + 1 HALAMAN DEPAN) ===
        let translationQueue = [];
        let isProcessingQueue = false;
        // Prefetch terjemahan tiga halaman/bab: aktif, satu sebelumnya, satu sesudahnya.
        let isPagePrefetching = false;
        let pagePrefetchToken = 0;
        // Mencegah permintaan ganda saat judul kitab/bab disiapkan di latar.
        const judulPrefetchInFlight = new Set();
        // Fokus awal halaman berpindah sekali ke elemen pertama yang selesai diterjemahkan.
        let pageTranslationFocusDone = false;

        // Kunci cache harus terikat pada isi Arab, bukan hanya nomor indeks.
        // Nomor blok dapat berubah antar kitab/hasil parsing; tanpa sidik teks,
        // terjemahan blok lama bisa tampil pada hadis yang berbeda.
        function buatCacheKeyTerjemahan(babIndex, blockIndex, teks) {
            const source = String(teks || '');
            let h1 = 0x811c9dc5;
            let h2 = 0x9e3779b9;
            for (let i = 0; i < source.length; i++) {
                const c = source.charCodeAt(i);
                h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
                h2 = (Math.imul(h2 ^ (c + i), 0x85ebca6b) + 0xc2b2ae35) >>> 0;
            }
            const kitab = String(currentKitabId || 'kitab-lokal').replace(/[^a-zA-Z0-9_-]/g, '_');
            return `v10_27_${kitab}_bab_${babIndex}_blk_${blockIndex}_${source.length}_${h1.toString(36)}${h2.toString(36)}`;
        }

        // ====== INDEXEDDB MULTI-KITAB ======
        const DB_NAME = 'kitab_db_v1';
        const DB_STORE_FILES = 'files';
        const DB_STORE_META = 'meta';
        const DB_STORE_CACHE = 'translations';
        let dbInstance = null;
        let currentKitabId = null;
        let isFromIndexedDB = false;

        // ====== RIWAYAT NAVIGASI BACK / FORWARD ======
        let appNavStack = [];
        let appNavIndex = -1;
        let appNavRestoring = false;

        function ambilStatusLayar() {
            const home = document.getElementById('screenHome');
            const toc = document.getElementById('tocSection');
            const output = document.getElementById('output');
            let screen = output && output.style.display === 'block' ? 'reader' :
                         toc && toc.style.display === 'block' ? 'toc' : 'home';
            return {
                screen,
                bab: currentBabIndex,
                scrollY: window.scrollY || 0,
                kitabId: currentKitabId,
                kitabMode,
                data: parsedData,
                timestamp: Date.now()
            };
        }

        function perbaruiTombolNavigasi() {
            const back = document.getElementById('appNavBack');
            const forward = document.getElementById('appNavForward');
            if (!back || !forward) return;
            const homeNow = document.getElementById('screenHome')?.style.display !== 'none';
            const readerNow = document.getElementById('output')?.style.display === 'block';
            const tocNow = document.getElementById('tocSection')?.style.display === 'block';
            // Back hanya berpindah antar-layar menu: Reader -> Daftar Isi -> Menu Utama.
            back.disabled = homeNow || (!readerNow && !tocNow);
            const pagePrev = document.getElementById('pagePrev');
            const pageNext = document.getElementById('pageNext');
            if (pagePrev) pagePrev.style.display = readerNow ? 'block' : 'none';
            if (pageNext) pageNext.style.display = readerNow ? 'block' : 'none';
            if (pagePrev) pagePrev.disabled = !readerNow || currentBabIndex <= 0;
            if (pageNext) pageNext.disabled = !readerNow || currentBabIndex >= parsedData.length - 1;
            const selectedBookId = localStorage.getItem('kitab_last_selected_id');
            forward.disabled = !(homeNow && selectedBookId) && (appNavIndex < 0 || appNavIndex >= appNavStack.length - 1);
            back.style.opacity = back.disabled ? '.45' : '1';
            forward.style.opacity = forward.disabled ? '.45' : '1';
        }

        function posisikanNavigasiBawah() {
            const nav = document.getElementById('appNavControls');
            const player = document.getElementById('audioPlayer');
            if (!nav) return;
            // Tombol Back/Forward selalu menjadi baris paling bawah.
            nav.style.bottom = 'env(safe-area-inset-bottom)';
            if (player) {
                if (player.style.display !== 'none') {
                    const h = nav.getBoundingClientRect().height || 58;
                    player.style.bottom = `calc(${Math.ceil(h)}px + env(safe-area-inset-bottom))`;
                } else {
                    player.style.bottom = '0px';
                }
            }
        }

        function simpanStatusNavigasi() {
            if (appNavRestoring) return;
            const state = ambilStatusLayar();
            const last = appNavStack[appNavIndex];
            if (last && last.screen === state.screen && last.kitabId === state.kitabId &&
                last.bab === state.bab) {
                appNavStack[appNavIndex] = state;
            } else {
                appNavStack = appNavStack.slice(0, appNavIndex + 1);
                appNavStack.push(state);
                appNavIndex = appNavStack.length - 1;
            }
            perbaruiTombolNavigasi();
        }

        async function pulihkanStatusNavigasi(state, autoReadAfterRestore = false) {
            if (!state) return;
            appNavRestoring = true;
            try {
                parsedData = state.data || parsedData;
                currentKitabId = state.kitabId;
                kitabMode = state.kitabMode || kitabMode;
                if (state.screen === 'home') {
                    hentikanBacaan();
                    document.getElementById('screenHome').style.display = 'block';
                    document.getElementById('tocSection').style.display = 'none';
                    document.getElementById('output').style.display = 'none';
                    document.getElementById('babHeader').style.display = 'none';
                    document.getElementById('status').innerText = '';
                    updateGlobalKitabHeader('');
                    renderKitabList();
                } else if (state.screen === 'toc') {
                    hentikanBacaan();
                    await tampilkanDaftarIsi();
                } else if (state.screen === 'reader') {
                    await bukaBab(state.bab, false, autoReadAfterRestore ? 0 : null, autoReadAfterRestore);
                    if (!autoReadAfterRestore) requestAnimationFrame(() => window.scrollTo(0, state.scrollY || 0));
                }
            } finally {
                appNavRestoring = false;
                perbaruiTombolNavigasi();
            }
        }

        async function navigasiMundur() {
            const current = ambilStatusLayar();
            // Tombol Back tidak menelusuri hadis, bab, atau segmen. Perpindahan
            // antarbagian bacaan tetap menjadi tugas tombol <page / page>.
            if (current.screen === 'reader') {
                translationSessionId++;
                if (isAutoPlaying) hentikanBacaan();
                await tampilkanDaftarIsi();
                return;
            }
            if (current.screen === 'toc') {
                translationSessionId++;
                if (isAutoPlaying) hentikanBacaan();
                kembaliKeAwal();
            }
        }

        async function navigasiMaju() {
            const homeNow = document.getElementById('screenHome')?.style.display !== 'none';
            const readerNow = document.getElementById('output')?.style.display === 'block';
            const pagePrev = document.getElementById('pagePrev');
            const pageNext = document.getElementById('pageNext');
            if (pagePrev) pagePrev.style.display = readerNow ? 'block' : 'none';
            if (pageNext) pageNext.style.display = readerNow ? 'block' : 'none';
            if (pagePrev) pagePrev.disabled = !readerNow || currentBabIndex <= 0;
            if (pageNext) pageNext.disabled = !readerNow || currentBabIndex >= parsedData.length - 1;
            const selectedBookId = localStorage.getItem('kitab_last_selected_id');
            if (homeNow && selectedBookId) {
                const exists = await dbGet(DB_STORE_META, selectedBookId);
                if (exists) { await bukaKitabDariDB(selectedBookId); return; }
                localStorage.removeItem('kitab_last_selected_id');
                perbaruiTombolNavigasi();
            }
            if (appNavIndex >= appNavStack.length - 1) return;
            if (appNavStack[appNavIndex]) appNavStack[appNavIndex] = ambilStatusLayar();
            appNavIndex++;
            await pulihkanStatusNavigasi(appNavStack[appNavIndex], true);
        }

        function openDB() {
            return new Promise((resolve, reject) => {
                if (dbInstance) {
                    try {
                        if (dbInstance.objectStoreNames.contains(DB_STORE_FILES) && dbInstance.objectStoreNames.contains(DB_STORE_META)) return resolve(dbInstance);
                    } catch (_) {}
                    try { dbInstance.close(); } catch (_) {}
                    dbInstance = null;
                }
                if (!window.indexedDB) return reject(new Error('IndexedDB tidak tersedia pada browser/lokasi aplikasi ini.'));
                let settled = false;
                let req;
                const finishError = (err) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    reject(err instanceof Error ? err : new Error(String(err || 'Gagal membuka database')));
                };
                const timer = setTimeout(() => finishError(new Error('Database HP tidak merespons dalam 8 detik. Tutup tab aplikasi versi lama, lalu coba lagi.')), 8000);
                try { req = indexedDB.open(DB_NAME, 2); }
                catch (e) { finishError(e); return; }
                req.onupgradeneeded = (e) => {
                    let db = e.target.result;
                    if (!db.objectStoreNames.contains(DB_STORE_FILES)) db.createObjectStore(DB_STORE_FILES, { keyPath: 'id' });
                    if (!db.objectStoreNames.contains(DB_STORE_META)) db.createObjectStore(DB_STORE_META, { keyPath: 'id' });
                    if (!db.objectStoreNames.contains(DB_STORE_CACHE)) db.createObjectStore(DB_STORE_CACHE, { keyPath: 'id' });
                };
                req.onblocked = () => finishError(new Error('Penyimpanan sedang dikunci tab aplikasi lain. Tutup semua tab Perpustakaan Salaf, lalu buka satu tab saja.'));
                req.onerror = (e) => finishError(e.target.error || new Error('Browser menolak akses database.'));
                req.onsuccess = (e) => {
                    const db = e.target.result;
                    if (settled) { try { db.close(); } catch (_) {} return; }
                    settled = true;
                    clearTimeout(timer);
                    db.onversionchange = () => {
                        try { db.close(); } catch (_) {}
                        if (dbInstance === db) dbInstance = null;
                    };
                    db.onclose = () => { if (dbInstance === db) dbInstance = null; };
                    dbInstance = db;
                    resolve(db);
                };
            });
        }
        async function dbPut(store, data) {
            let db = await openDB();
            return new Promise((resolve, reject) => {
                let tx = db.transaction(store, 'readwrite');
                tx.objectStore(store).put(data);
                tx.oncomplete = () => resolve(true);
                tx.onerror = (e) => reject(e.target.error);
            });
        }
        async function dbGet(store, id) {
            let db = await openDB();
            return new Promise((resolve, reject) => {
                let tx = db.transaction(store, 'readonly');
                let req = tx.objectStore(store).get(id);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = (e) => reject(e.target.error);
            });
        }
        async function dbDelete(store, id) {
            let db = await openDB();
            return new Promise((resolve, reject) => {
                let tx = db.transaction(store, 'readwrite');
                tx.objectStore(store).delete(id);
                tx.oncomplete = () => resolve(true);
                tx.onerror = (e) => reject(e.target.error);
            });
        }
        async function dbGetAll(store) {
            let db = await openDB();
            return new Promise((resolve, reject) => {
                let tx = db.transaction(store, 'readonly');
                let req = tx.objectStore(store).getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = (e) => reject(e.target.error);
            });
        }
        async function dbClear(store) {
            let db = await openDB();
            return new Promise((resolve, reject) => {
                let tx = db.transaction(store, 'readwrite');
                tx.objectStore(store).clear();
                tx.oncomplete = () => resolve(true);
                tx.onerror = (e) => reject(e.target.error);
            });
        }
        async function simpanCacheKeIndexedDB(keys) {
            if (!keys || !keys.length) return;
            try {
                let db = await openDB();
                await new Promise((resolve, reject) => {
                    let tx = db.transaction(DB_STORE_CACHE, 'readwrite');
                    let store = tx.objectStore(DB_STORE_CACHE);
                    const now = Date.now();
                    keys.forEach(key => {
                        if (cacheTerjemahan[key]) store.put({ id: key, value: cacheTerjemahan[key], updatedAt: now });
                    });
                    tx.oncomplete = resolve;
                    tx.onerror = (e) => reject(e.target.error);
                    tx.onabort = (e) => reject(e.target.error || new Error('Cache transaction aborted'));
                });
                // Batasi ukuran cache lintas kitab agar penyimpanan HP tetap terkendali.
                const all = await dbGetAll(DB_STORE_CACHE);
                if (all.length > 30000) {
                    all.sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
                    const remove = all.slice(0, all.length - 30000);
                    await new Promise((resolve, reject) => {
                        let tx = db.transaction(DB_STORE_CACHE, 'readwrite');
                        const store = tx.objectStore(DB_STORE_CACHE);
                        remove.forEach(item => store.delete(item.id));
                        tx.oncomplete = resolve;
                        tx.onerror = (e) => reject(e.target.error);
                    });
                }
            } catch (e) { console.warn('Cache IndexedDB belum tersimpan:', e); }
        }

        async function pulihkanCacheDariIndexedDB() {
            try {
                const rows = await dbGetAll(DB_STORE_CACHE);
                for (const row of rows) {
                    if (row && row.id && row.value && !cacheTerjemahan[row.id]) {
                        cacheTerjemahan[row.id] = bersihkanSimbolTerjemahan(row.value);
                    }
                }
                cacheHydratedFromDB = true;
                // Sinkronkan salinan cepat localStorage setelah pemulihan.
                try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); } catch (_) {}
            } catch (e) { console.warn('Pemulihan cache IndexedDB gagal:', e); }
        }
        async function mintaPersistentStorage() {
            if (navigator.storage && navigator.storage.persist) {
                try {
                    let sudah = await navigator.storage.persisted();
                    if (!sudah) {
                        let granted = await navigator.storage.persist();
                        if (granted) toast("✅ Data kitab dilindungi dari pembersihan otomatis");
                    }
                } catch(e) { console.log('persist error:', e); }
            }
        }
        async function cekKuotaStorage() {
            if (navigator.storage && navigator.storage.estimate) {
                try {
                    let est = await navigator.storage.estimate();
                    let usedMB = (est.usage / 1024 / 1024).toFixed(1);
                    let quotaMB = (est.quota / 1024 / 1024).toFixed(0);
                    let el = document.getElementById('storageInfo');
                    if (el) el.innerText = `💾 Terpakai: ${usedMB} MB / ${quotaMB} MB`;
                    return est;
                } catch(e) {}
            }
            return null;
        }
        function kitabIdFromName(name) {
            return 'k_' + btoa(unescape(encodeURIComponent(name))).replace(/=/g,'').slice(0, 40);
        }

        // ====== PEMBERITAHUAN AKTIVITAS RINGAN ======
        let activityNoticeTimer = null;
        function showActivityNotice(message, duration = 12000) {
            const box = document.getElementById('activityNotice');
            const label = document.getElementById('activityNoticeText');
            if (!box || !label) return;
            label.textContent = message || 'Sedang memproses, mohon tunggu...';
            box.hidden = false;
            if (activityNoticeTimer) clearTimeout(activityNoticeTimer);
            if (duration > 0) activityNoticeTimer = setTimeout(hideActivityNotice, duration);
        }
        function hideActivityNotice() {
            const box = document.getElementById('activityNotice');
            if (box) box.hidden = true;
            if (activityNoticeTimer) { clearTimeout(activityNoticeTimer); activityNoticeTimer = null; }
        }

        // ====== LOADING OVERLAY ======
        let loadingVisible = false;
        let loadingTimeout = null;
        function showLoading(title, detail, progress) {
            let el = document.getElementById('loadingOverlay');
            if (!el) return;
            document.getElementById('loadingTitle').innerText = title || "Memproses...";
            document.getElementById('loadingDetail').innerText = detail || "Mohon tunggu, jangan tekan tombol back.";
            document.getElementById('loadingProgress').innerText = progress || "";
            el.style.display = 'flex';
            loadingVisible = true;
            if (loadingTimeout) clearTimeout(loadingTimeout);
            loadingTimeout = setTimeout(() => {
                if (loadingVisible) {
                    hideLoading();
                    toast("⚠️ Proses lama, overlay ditutup otomatis");
                }
            }, 90000);
        }
        function updateLoadingProgress(text) {
            let el = document.getElementById('loadingProgress');
            if (el) el.innerText = text || "";
        }
        function hideLoading() {
            let el = document.getElementById('loadingOverlay');
            if (el) el.style.display = 'none';
            loadingVisible = false;
            if (loadingTimeout) { clearTimeout(loadingTimeout); loadingTimeout = null; }
        }

        // ====== UTIL ======
        function toast(msg, dur = 2200) {
            const t = document.getElementById('toast');
            t.innerText = msg;
            t.classList.add('show');
            clearTimeout(t._tm);
            t._tm = setTimeout(() => t.classList.remove('show'), dur);
        }
        async function requestWakeLock() {
            try {
                // Hindari membuat permintaan berulang jika kunci layar masih aktif.
                if (!('wakeLock' in navigator)) return false;
                if (wakeLock && !wakeLock.released) return true;
                const lock = await navigator.wakeLock.request('screen');
                wakeLock = lock;
                lock.addEventListener('release', () => {
                    // Jangan mengosongkan referensi kunci baru jika event berasal
                    // dari kunci lama yang baru saja dilepas.
                    if (wakeLock === lock) wakeLock = null;
                });
                return true;
            } catch (e) {
                console.log('WakeLock:', e);
                wakeLock = null;
                return false;
            }
        }
        function releaseWakeLock() { if (wakeLock) { try { wakeLock.release(); } catch(e){} wakeLock = null; } }
        function terapkanTemaPilihan() {
            const pilih = document.getElementById('themeSelect');
            const tema = pilih?.value || localStorage.getItem('kitab_theme') || 'light-blue';
            document.body.dataset.theme = tema;
            document.body.classList.toggle('dark', tema.startsWith('dark-'));
            localStorage.setItem('kitab_theme', tema);
            localStorage.setItem('kitab_dark', tema.startsWith('dark-') ? '1' : '0');
        }
        function loadTheme() {
            const lama = localStorage.getItem('kitab_theme');
            const tema = lama || (localStorage.getItem('kitab_dark') === '1' ? 'dark-blue' : 'light-blue');
            document.body.dataset.theme = tema;
            document.body.classList.toggle('dark', tema.startsWith('dark-'));
            const pilih = document.getElementById('themeSelect'); if (pilih) pilih.value = tema;
        }

        // Timer tidur: mulai menghitung setelah 10 menit tanpa interaksi pengguna.
        let sleepIdleTimer = null;
        let sleepStopTimer = null;
        const SLEEP_IDLE_DELAY = 10 * 60 * 1000;
        function simpanWaktuMendengar() {
            const el = document.getElementById('sleepTimerSelect');
            if (el) localStorage.setItem('kitab_sleep_minutes', el.value);
            jadwalkanTimerTidur();
        }
        function muatWaktuMendengar() {
            const el = document.getElementById('sleepTimerSelect');
            const saved = localStorage.getItem('kitab_sleep_minutes');
            if (el && saved !== null) el.value = saved;
            jadwalkanTimerTidur();
        }
        function jadwalkanTimerTidur() {
            clearTimeout(sleepIdleTimer); clearTimeout(sleepStopTimer);
            const el = document.getElementById('sleepTimerSelect');
            const menit = Number(el?.value ?? localStorage.getItem('kitab_sleep_minutes') ?? 30);
            if (!menit || !isAutoPlaying) return;
            sleepIdleTimer = setTimeout(() => {
                if (!isAutoPlaying) return;
                sleepStopTimer = setTimeout(() => {
                    if (isAutoPlaying) { hentikanBacaan(); toast('⏰ Waktu mendengar selesai. Bacaan dihentikan otomatis.'); }
                }, menit * 60 * 1000);
            }, SLEEP_IDLE_DELAY);
        }
        function resetTimerTidurKarenaAktivitas() { if (isAutoPlaying) jadwalkanTimerTidur(); }
        ['pointerdown','touchstart','touchmove','keydown','wheel'].forEach(evt => {
            window.addEventListener(evt, resetTimerTidurKarenaAktivitas, {passive:true});
        });

        // ====== INIT ======
        window.addEventListener('resize', posisikanNavigasiBawah);
        window.onload = async function() {
            loadTheme();
            muatWaktuMendengar();
            try { openitiSearchCache = JSON.parse(localStorage.getItem('openiti_author_cache_v1') || '{}'); } catch(e) { openitiSearchCache = {}; }
            posisikanNavigasiBawah();
            // === RESET ANTREAN SAAT APLIKASI DIBUKA ===
            isProcessingQueue = false;
            translationQueue = [];

            loadTheme();
            renderKitabList();
            cekKuotaStorage();
            let savedCache = localStorage.getItem(CACHE_KEY);
            if (savedCache) {
                try {
                    cacheTerjemahan = JSON.parse(savedCache) || {};
                    // Bersihkan juga seluruh terjemahan lama yang tersimpan sebelum ditampilkan.
                    for (const key of Object.keys(cacheTerjemahan)) {
                        cacheTerjemahan[key] = bersihkanSimbolTerjemahan(cacheTerjemahan[key]);
                    }
                    try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); } catch (_) {}
                } catch(e) { cacheTerjemahan = {}; }
            }
            await pulihkanCacheDariIndexedDB();
            window.speechSynthesis.getVoices();
            window.speechSynthesis.onvoiceschanged = () => { 
                window.speechSynthesis.getVoices(); 
                populateVoiceList();
            };
            
            initLazyObserver();
        };

        // ====== ANTREAN TERBATAS: AREA LAYAR AKTIF + SATU LAYAR BERIKUTNYA ======
        function initLazyObserver() {
            if (lazyObserver) lazyObserver.disconnect();
            // Observer hanya memantau elemen. Penjadwalan antrean dilakukan
            // terpusat oleh scheduleVisibleTranslations(), bukan per elemen.
            lazyObserver = new IntersectionObserver(() => {}, { threshold: 0.1 });

            if (!readerScrollHandlerReady) {
                const onReaderScroll = () => {
                    if (currentBabIndex < 0 || document.getElementById('output')?.style.display === 'none') return;
                    isUserScrolling = true;
                    // Batalkan semua tugas yang belum mulai. Permintaan yang sedang
                    // berjalan dibiarkan selesai agar hasilnya tetap dapat disimpan.
                    translationQueue = [];
                    // Worker tambahan memakai antrean tersendiri; buang tugas yang belum mulai
                    // saat pengguna menggulir. Hasil permintaan yang sedang berjalan tetap disimpan.
                    if (typeof window.clearPendingTranslationQueue === 'function') window.clearPendingTranslationQueue();
                    if (scrollIdleTimer) clearTimeout(scrollIdleTimer);
                    scrollIdleTimer = setTimeout(() => {
                        isUserScrolling = false;
                        scheduleVisibleTranslations();
                    }, 3000);
                };
                window.addEventListener('scroll', onReaderScroll, { passive: true });
                window.addEventListener('resize', () => {
                    if (!isUserScrolling) scheduleVisibleTranslations();
                }, { passive: true });
                readerScrollHandlerReady = true;
            }
        }

        function scheduleVisibleTranslations() {
            if (isUserScrolling || isPagePrefetching || currentBabIndex < 0) return;
            if (document.getElementById('output')?.style.display === 'none') return;
            const viewportHeight = Math.max(window.innerHeight || 0, 1);
            const batasBawah = viewportHeight * 2; // layar aktif + satu layar setelahnya
            const blocks = document.querySelectorAll('.hadis-block');
            blocks.forEach(block => {
                const rect = block.getBoundingClientRect();
                if (rect.bottom <= 0 || rect.top >= batasBawah) return;
                const idx = Number(block.getAttribute('data-index'));
                if (!Number.isInteger(idx) || idx < 0) return;
                const item = currentBabDataBlocks[idx];
                if (!item) return;
                const cacheKey = typeof window.kitabTranslationCacheKey === 'function'
                    ? window.kitabTranslationCacheKey(idx, item.teks)
                    : buatCacheKeyTerjemahan(currentBabIndex, idx, item.teks);
                if (cacheTerjemahan[cacheKey]) {
                    const el = document.getElementById(`trans-${idx}`);
                    if (el && el.innerText.includes('Menunggu antrean')) el.innerText = cacheTerjemahan[cacheKey];
                    return;
                }
                queueTranslation(idx, item.teks, cacheKey, currentBabIndex);
            });
        }

        function queueTranslation(index, teks, cacheKey, babIndex = currentBabIndex) {
            if (isUserScrolling || isPagePrefetching || babIndex !== currentBabIndex) return;
            const block = document.getElementById(`hadis-block-${index}`);
            if (!block) return;
            const rect = block.getBoundingClientRect();
            const batasBawah = Math.max(window.innerHeight || 0, 1) * 2;
            // Tolak antrean dari blok di luar dua layar yang sedang diprioritaskan.
            if (rect.bottom <= 0 || rect.top >= batasBawah) return;
            const exists = translationQueue.some(q => q.cacheKey === cacheKey);
            if (!exists && !cacheTerjemahan[cacheKey]) {
                translationQueue.push({ index, teks, cacheKey, babIndex });
                processQueue();
            }
        }

        // Siapkan judul-judul yang akan segera ditemui saat bacaan bergerak.
        // Jendela kecil bergulir ini membuat judul bab/kelompok berikutnya
        // sudah tersedia sebelum TTS mencapainya, tanpa mengubah antrean hadis.
        function prefetchJudulDekat(index, babIndex = currentBabIndex) {
            if (babIndex !== currentBabIndex || isUserScrolling) return;
            const jobs = [];
            const tambah = (teks, blockIndex = null, pageIndex = babIndex) => {
                const judul = String(teks || '').trim();
                if (!judul || !/[\u0600-\u06FF]/.test(judul)) return;
                const key = 'judul_' + judul;
                if (!cacheTerjemahan[key] && !judulPrefetchInFlight.has(key) && !jobs.some(j => j.key === key)) {
                    jobs.push({ judul, key, blockIndex, pageIndex });
                }
            };
            const aktif = parsedData[babIndex];
            if (aktif) tambah(aktif.namaBab, null, babIndex);
            // Ambil judul bab dalam rentang bacaan berikutnya.
            const akhir = Math.min(currentBabDataBlocks.length, Math.max(index + 18, 18));
            for (let i = Math.max(0, index); i < akhir; i++) {
                const item = currentBabDataBlocks[i];
                if (item && item.judulBab) tambah(item.judulBab, i, babIndex);
            }
            // Nama kelompok kitab berikutnya dan beberapa bab pertamanya.
            const berikutnya = parsedData[babIndex + 1];
            if (berikutnya) {
                tambah(berikutnya.namaBab, null, babIndex + 1);
                let jumlah = 0;
                for (let i = 0; i < (berikutnya.hadisList || []).length && jumlah < 4; i++) {
                    const item = berikutnya.hadisList[i];
                    if (item && item.judulBab) {
                        tambah(item.judulBab, null, babIndex + 1);
                        jumlah++;
                    }
                }
            }
            (async () => {
                for (const job of jobs) {
                    if (babIndex !== currentBabIndex && job.pageIndex === babIndex) break;
                    if (cacheTerjemahan[job.key] || judulPrefetchInFlight.has(job.key)) continue;
                    judulPrefetchInFlight.add(job.key);
                    try {
                        const hasil = await terjemahkanAPI(job.judul, job.key);
                        if (hasil.startsWith('__ERROR__')) continue;
                        if (job.pageIndex === currentBabIndex && job.blockIndex !== null) {
                            const el = document.getElementById(`subheading-trans-${job.blockIndex}`);
                            if (el) el.textContent = hasil;
                        }
                        const tocTitle = document.getElementById(`bab-trans-${job.pageIndex}`);
                        if (tocTitle) tocTitle.textContent = hasil;
                        if (job.pageIndex === currentBabIndex && parsedData[job.pageIndex]?.namaBab === job.judul) {
                            const headerId = document.getElementById('headerId');
                            if (headerId && document.getElementById('babHeader')?.style.display !== 'none') headerId.textContent = hasil;
                        }
                    } catch (err) {
                        console.warn('Prefetch judul bab:', err);
                    } finally {
                        judulPrefetchInFlight.delete(job.key);
                    }
                }
            })();
        }

        // Pemanggilan lama (prefetch/audio) diarahkan ke penjadwal jendela baca.
        // Terjemahan hadis tetap memakai antrean aslinya; judul disiapkan terpisah.
        function prefetchTerjemahanBerikutnya(index, babIndex = currentBabIndex) {
            if (babIndex !== currentBabIndex || isUserScrolling) return;
            scheduleVisibleTranslations();
            prefetchJudulDekat(index + 1, babIndex);
        }

        async function processQueue() {
            if (isProcessingQueue || isUserScrolling || translationQueue.length === 0) return;
            isProcessingQueue = true;
            showActivityNotice(`Sedang menerjemahkan ${translationQueue.length} bagian bacaan...`, 0);
            try {
                while (translationQueue.length > 0 && !isUserScrolling) {
                    const task = translationQueue.shift();
                    if (task.babIndex !== currentBabIndex || cacheTerjemahan[task.cacheKey]) continue;
                    const block = document.getElementById(`hadis-block-${task.index}`);
                    if (!block) continue;
                    const rect = block.getBoundingClientRect();
                    if (rect.bottom <= 0 || rect.top >= Math.max(window.innerHeight || 0, 1) * 2) continue;
                    const el = document.getElementById(`trans-${task.index}`);
                    if (el) el.innerHTML = '<i>Menerjemahkan...</i>';
                    const hasil = await terjemahkanAPI(task.teks, task.cacheKey);
                    // Simpanan cache tetap dipertahankan meski pengguna mulai scroll
                    // atau berpindah bab ketika permintaan sedang berlangsung.
                    if (el && task.babIndex === currentBabIndex && document.getElementById(`trans-${task.index}`) === el) {
                        if (hasil.startsWith('__ERROR__')) {
                            el.classList.add('error');
                            el.innerHTML = `⚠️ Gagal terjemah (${hasil.replace('__ERROR__','')})<br><button class="btn-baca" style="margin-top:8px;" onclick="ulangiTerjemah(${task.index}, '${task.cacheKey}')">🔄 Coba Lagi</button>`;
                        } else {
                            el.classList.remove('error');
                            el.innerText = hasil;
                            fokusTerjemahanPertama('blok', task.index);
                        }
                    }
                    if (isUserScrolling) {
                        translationQueue = [];
                        break;
                    }
                    await new Promise(r => setTimeout(r, 150));
                }
            } catch (err) {
                console.error('Queue error:', err);
            } finally {
                isProcessingQueue = false;
                if (!isUserScrolling && translationQueue.length > 0) {
                    showActivityNotice(`Masih ada ${translationQueue.length} bagian dalam antrean terjemahan...`, 0);
                    processQueue();
                } else if (!isUserScrolling) {
                    hideActivityNotice();
                } else {
                    hideActivityNotice();
                }
            }
        }


        // ====== OPENITI GLOBAL DOWNLOADER (PUBLIK, TANPA TOKEN) ======
        const OPENITI_REPOS = [
          "0025AH","0050AH","0075AH","0100AH","0125AH","0150AH","0175AH","0200AH","0225AH","0250AH",
          "0275AH","0300AH","0325AH","0350AH","0375AH","0400AH","0425AH","0450AH","0475AH","0500AH",
          "0525AH","0550AH","0575AH","0600AH","0625AH","0650AH","0675AH","0700AH","0725AH","0750AH",
          "0775AH","0800AH","0825AH","0850AH","0875AH","0900AH","0925AH","0950AH","0975AH","1000AH",
          "1025AH","1050AH","1075AH","1100AH","1125AH","1150AH","1175AH","1200AH","1225AH","1250AH",
          "1275AH","1300AH","1325AH","1350AH","1375AH","1400AH","1425AH","1450AH"
        ];
        let openitiSearchCache = {};
        let openitiCurrentAuthor = null;
        const OPENITI_API = 'https://api.github.com/repos/OpenITI/';

        function transliterasiIndonesia(value) {
            let s = String(value || '').replace(/^\d{3,4}/, '').replace(/_/g, ' ').replace(/\.(?=[A-Z])/g, ' ');
            // Konvensi OpenITI: Sh = Sy; c sebelum vokal pada nama transliterasi sering mewakili 'ain.
            s = s.replace(/Sh/g, 'Sy').replace(/sh/g, 'sy');
            s = s.replace(/([A-Za-z])c(?=[aeiouAEIOU])/g, "$1'");
            s = s.replace(/\s+/g, ' ').trim();
            return s || String(value || '');
        }
        function normalisasiPencarianNama(value) {
            return String(value || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
                .replace(/sheikh|shaikh/g,'syaikh').replace(/sh/g,'sy').replace(/[^a-z0-9\u0600-\u06ff]+/g,'');
        }
        async function githubContents(repo, path) {
            const url = OPENITI_API + encodeURIComponent(repo) + '/contents/' + path.split('/').map(encodeURIComponent).join('/');
            const response = await fetch(url, {headers:{'Accept':'application/vnd.github+json'}});
            if (response.status === 403 || response.status === 429) throw new Error('Batas permintaan GitHub tercapai. Coba lagi sekitar satu jam kemudian.');
            if (!response.ok) throw new Error('GitHub: ' + response.status);
            return response.json();
        }
        async function cariPenulisOpenITI() {
            const input = document.getElementById('globalAuthorSearch');
            const status = document.getElementById('globalSearchStatus');
            const box = document.getElementById('globalSearchResults');
            const keyword = (input.value || '').trim();
            if (keyword.length < 2) { status.textContent = 'Masukkan minimal dua huruf nama penulis.'; return; }
            box.innerHTML = ''; status.textContent = '⏳ Mencari penulis di repositori OpenITI. Mohon tunggu...';
            const key = normalisasiPencarianNama(keyword);
            if (openitiSearchCache[key]) { tampilkanPenulisOpenITI(openitiSearchCache[key]); status.textContent = 'Hasil pencarian tersimpan: ' + openitiSearchCache[key].length + ' penulis.'; return; }
            const results = []; let checked = 0; let cursor = 0; let fatal = '';
            async function worker() {
                while (cursor < OPENITI_REPOS.length && !fatal) {
                    const repo = OPENITI_REPOS[cursor++];
                    try {
                        const items = await githubContents(repo, 'data');
                        if (Array.isArray(items)) items.forEach(item => {
                            if (item.type === 'dir' && normalisasiPencarianNama(transliterasiIndonesia(item.name)).includes(key))
                                results.push({repo, name:item.name, path:item.path, display:transliterasiIndonesia(item.name)});
                        });
                    } catch(e) { if (/Batas permintaan/.test(e.message)) fatal = e.message; }
                    checked++;
                    status.textContent = `⏳ Memeriksa repositori ${checked}/${OPENITI_REPOS.length}...`;
                }
            }
            await Promise.all(Array.from({length:5}, worker));
            if (fatal) { status.textContent = '⚠️ ' + fatal; return; }
            results.sort((a,b)=>a.display.localeCompare(b.display,'id'));
            openitiSearchCache[key] = results;
            try { localStorage.setItem('openiti_author_cache_v1', JSON.stringify(openitiSearchCache)); } catch(e) {}
            tampilkanPenulisOpenITI(results);
            status.textContent = results.length ? `✅ Ditemukan ${results.length} penulis. Pilih penulis untuk melihat kitab.` : `Tidak ditemukan penulis dengan nama “${keyword}”.`;
        }
        function tampilkanPenulisOpenITI(items) {
            const box = document.getElementById('globalSearchResults'); box.innerHTML='';
            items.forEach(author => {
                const b=document.createElement('button'); b.className='bab-btn'; b.style.textAlign='left';
                const title=document.createElement('strong'); title.textContent='👤 '+author.display;
                const sub=document.createElement('small'); sub.textContent=`${author.repo} • ${author.name}`;
                b.append(title,sub); b.onclick=()=>bukaPenulisOpenITI(author); box.appendChild(b);
            });
        }
        async function bukaPenulisOpenITI(author) {
            openitiCurrentAuthor=author;
            const box=document.getElementById('globalSearchResults'), status=document.getElementById('globalSearchStatus');
            box.innerHTML=''; status.textContent='⏳ Mengambil daftar kitab...';
            try {
                const items=await githubContents(author.repo,author.path);
                status.textContent=`📚 Koleksi ${author.display} — ${author.repo}`;
                items.forEach(item=>{
                    if(item.type!=='dir') return;
                    const b=document.createElement('button'); b.className='bab-btn'; b.style.textAlign='left';
                    const title=document.createElement('strong'); title.textContent='📁 '+transliterasiIndonesia(item.name);
                    const sub=document.createElement('small'); sub.textContent=item.name;
                    b.append(title,sub); b.onclick=()=>bukaKoleksiOpenITI(author,item); box.appendChild(b);
                });
                if(!box.children.length) status.textContent='Folder penulis ini belum memiliki subfolder kitab.';
            } catch(e) { status.textContent='⚠️ '+e.message; }
            const back=document.createElement('button'); back.className='btn-theme'; back.textContent='⬅ Kembali ke hasil penulis'; back.onclick=()=>tampilkanPenulisOpenITI(openitiSearchCache[normalisasiPencarianNama(document.getElementById('globalAuthorSearch').value)]||[]); box.appendChild(back);
        }
        async function bukaKoleksiOpenITI(author, folder) {
            const box=document.getElementById('globalSearchResults'), status=document.getElementById('globalSearchStatus');
            box.innerHTML=''; status.textContent='⏳ Memuat berkas kitab...';
            try {
                const items=await githubContents(author.repo,folder.path);
                status.textContent='📖 Pilih berkas teks yang ingin disimpan ke aplikasi.';
                items.filter(x=>x.type==='file' && /\.(mARkdown|txt|completed|ara[0-9]?)$/i.test(x.name) && x.download_url).forEach(item=>{
                    const row=document.createElement('div'); row.className='card'; row.style.padding='10px';
                    const name=document.createElement('div'); name.style.fontSize='12px'; name.style.fontWeight='bold'; name.textContent=transliterasiIndonesia(item.name);
                    const raw=document.createElement('small'); raw.style.color='#888'; raw.textContent=item.name;
                    const btn=document.createElement('button'); btn.textContent='⬇️ Unduh & Simpan ke Perpustakaan'; btn.style.marginTop='8px';
                    btn.onclick=()=>unduhKitabOpenITI(item,author,btn);
                    row.append(name,raw,btn); box.appendChild(row);
                });
                if(!box.children.length) status.textContent='Tidak ditemukan berkas teks yang dapat diunduh pada folder ini.';
            } catch(e) { status.textContent='⚠️ '+e.message; }
            const back=document.createElement('button'); back.className='btn-theme'; back.textContent='⬅ Kembali ke daftar kitab'; back.onclick=()=>bukaPenulisOpenITI(author); box.appendChild(back);
        }
        async function unduhKitabOpenITI(item,author,button) {
            button.disabled=true; button.textContent='⏳ Mengunduh...';
            try {
                const response=await fetch(item.download_url);
                if(!response.ok) throw new Error('Unduhan gagal: '+response.status);
                const teks=await response.text();
                if(!teks.trim()) throw new Error('Berkas kosong.');
                const originalName=item.name;
                const displayName=transliterasiIndonesia(originalName.replace(/\.JK\d+.*$/i,'').replace(/\.(mARkdown|txt|completed|ara[0-9]?)$/i,''));
                const id='openiti_'+(await digestId(author.repo+'/'+item.path));
                const existing=await dbGet(DB_STORE_META,id);
                if(existing && !confirm(`“${existing.nama}” sudah tersimpan. Ganti isi kitab dengan versi unduhan ini?`)) { button.disabled=false; button.textContent='⬇️ Unduh & Simpan ke Perpustakaan'; return; }
                await mintaPersistentStorage();
                await dbPut(DB_STORE_FILES,{id,teks,nama:originalName});
                await dbPut(DB_STORE_META,{...(existing||{}),id,nama:displayName,namaAsli:originalName,ukuran:teks.length, size:new Blob([teks]).size,lastSeen:Date.now(),pos:null,folder:existing?.folder||'Kitab Unduhan',sumber:`OpenITI/${author.repo}/${item.path}`,downloadUrl:item.download_url});
                button.textContent='✅ Tersimpan'; toast('Kitab berhasil disimpan. Buka dari daftar perpustakaan.');
                renderKitabList();
            } catch(e) { button.disabled=false; button.textContent='Coba lagi'; alert(e.message); }
        }
        // ====== ISLAMHOUSE DOWNLOADER + PENCARIAN KATALOG DIPERLUAS ======
        const IH_API_BASE = 'https://api3.islamhouse.com/v3/paV29H2gm56kvLPy';
        let ihPage = 1, ihLastQuery = '', ihBusy = false, ihBooks = [];
        function pilihSumberUnduhan(source) {
            const panels={openiti:'openitiDownloader',waqfeya:'waqfeyaDownloader',wikisource:'wikisourceDownloader',islamhouse:'islamHouseDownloader'};
            Object.entries(panels).forEach(([key,id])=>{const el=document.getElementById(id);if(el)el.style.display=key===source?'':'none';});
            Object.keys(panels).forEach(key=>{const btn=document.getElementById('source'+({openiti:'OpenITI',waqfeya:'Waqfeya',wikisource:'Wiki',islamhouse:'IslamHouse'}[key]));if(btn)btn.style.opacity=key===source?'1':'.65';});
        }

        // ====== WAQFEYA: INDEKS KATALOG + UNDuhan TXT OCR ======
        const WAQFEYA_DATASET='ieasybooks-org/waqfeya-library';
        const WAQFEYA_INDEX_URL='https://huggingface.co/datasets/'+WAQFEYA_DATASET+'/resolve/main/index.tsv';
        let waqfeyaIndexPromise=null, waqfeyaRows=[];
        function waqfeyaNorm(v){return String(v||'').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/[ؤ]/g,'و').replace(/[ئ]/g,'ي').replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
        async function muatIndeksWaqfeya(){
            if(waqfeyaRows.length)return waqfeyaRows;
            if(!waqfeyaIndexPromise){
                waqfeyaIndexPromise=(async()=>{
                    const cacheName='kitab-waqfeya-index-v1'; let response=null;
                    try{if('caches' in window){const cache=await caches.open(cacheName);response=await cache.match(WAQFEYA_INDEX_URL);if(!response){const fresh=await fetch(WAQFEYA_INDEX_URL);if(!fresh.ok)throw new Error('Indeks Waqfeya gagal dimuat: HTTP '+fresh.status);await cache.put(WAQFEYA_INDEX_URL,fresh.clone());response=fresh;}}else{response=await fetch(WAQFEYA_INDEX_URL);if(!response.ok)throw new Error('Indeks Waqfeya gagal dimuat: HTTP '+response.status);}}catch(e){throw new Error('Tidak dapat memuat indeks Waqfeya. Periksa koneksi internet lalu coba lagi. '+e.message);}
                    const raw=await response.text(); if(raw.length<1000)throw new Error('Indeks Waqfeya kosong atau tidak terbaca.');
                    const lines=raw.replace(/^\uFEFF/,'').split(/\r?\n/); const headers=lines.shift().split('\t').map(x=>x.trim().toLowerCase());
                    const idx={}; headers.forEach((h,i)=>idx[h]=i);
                    if(idx.title==null||idx.author==null||idx.txt_paths==null)throw new Error('Format indeks Waqfeya berubah; kolom judul/penulis/TXT tidak ditemukan.');
                    waqfeyaRows=lines.filter(Boolean).map(line=>{const c=line.split('\t');return {title:c[idx.title]||'',author:c[idx.author]||'',category:c[idx.category]||'',pages:c[idx.pages]||'',volumes:c[idx.volumes]||'',paths:c[idx.txt_paths]||''};}).filter(x=>x.title&&x.paths);
                    if(!waqfeyaRows.length)throw new Error('Tidak ada entri kitab berformat TXT pada indeks.'); return waqfeyaRows;
                })().catch(e=>{waqfeyaIndexPromise=null;throw e;});
            }
            return waqfeyaIndexPromise;
        }
        function waqfeyaSearchTerms(q){const out=[waqfeyaNorm(q)];const aliases=[[/\b(sahih|shahih)?\s*bukhari\b|البخاري/i,'صحيح البخاري'],[/\bbukhari\b/i,'البخاري'],[/\b(sahih|shahih)?\s*muslim\b/i,'صحيح مسلم'],[/\bmuslim\b/i,'مسلم'],[/\bnawawi\b/i,'النووي'],[/\briyad(us)?\s*(as)?\s*salihin\b/i,'رياض الصالحين'],[/\bibn\s*taymiyyah\b|ibnu? taimiyah/i,'ابن تيمية']];aliases.forEach(([re,a])=>{if(re.test(String(q||'')))out.push(waqfeyaNorm(a));});return [...new Set(out.filter(Boolean))];}
        function waqfeyaPaths(value){
            const v=String(value||'').trim(); if(!v)return [];
            // Kolom txt_paths pada index.tsv menggunakan representasi list Python
            // (contoh: ['./txt/kategori/kitab.txt']), bukan selalu JSON.
            try{const j=JSON.parse(v);if(Array.isArray(j))return j.map(String).map(x=>x.trim()).filter(Boolean);if(typeof j==='string')return [j.trim()].filter(Boolean);}catch(e){}
            const quoted=[...v.matchAll(/(['\"])(.*?)\1/g)].map(m=>m[2].trim()).filter(Boolean);
            if(quoted.length)return quoted;
            return v.replace(/^\s*\[/,'').replace(/\]\s*$/,'').split(/\s*[,;|]\s*/).map(x=>x.trim().replace(/^['\"]|['\"]$/g,'')).filter(Boolean);
        }
        async function cariWaqfeya(){
            const q=(document.getElementById('waqfeyaSearch')?.value||'').trim(),status=document.getElementById('waqfeyaStatus'),box=document.getElementById('waqfeyaResults');
            if(q.length<2){status.textContent='Masukkan minimal dua huruf.';return;} box.innerHTML='';status.textContent='⏳ Memuat indeks katalog Waqfeya (pertama kali sekitar 17 MB)…';
            try{
                const rows=await muatIndeksWaqfeya(), variants=waqfeyaSearchTerms(q).map(v=>v.split(/\s+/).filter(Boolean));
                const found=rows.map(r=>{const title=waqfeyaNorm(r.title),author=waqfeyaNorm(r.author),hay=title+' '+author;const matched=variants.map(terms=>({score:terms.reduce((n,t)=>n+(hay.includes(t)?1:0),0),length:terms.length})).filter(x=>x.length&&x.score===x.length);const score=matched.length?Math.max(...matched.map(x=>x.score)):0;return {...r,score};}).filter(r=>r.score>0).sort((a,b)=>b.score-a.score).slice(0,40);
                if(!found.length){status.textContent='Tidak ditemukan. Coba judul Arab atau nama penulis dengan ejaan berbeda.';return;}
                status.textContent=`Ditemukan ${found.length} kitab. Periksa judul dan penulis sebelum mengunduh.`;
                found.forEach((r,i)=>{const card=document.createElement('div');card.className='card';card.style.padding='10px;margin:7px 0';const title=document.createElement('div');title.dir='rtl';title.style.cssText='font-size:20px;line-height:1.8;text-align:right;font-weight:600';title.textContent=r.title;const meta=document.createElement('div');meta.style.cssText='font-size:12px;color:#888;margin:4px 0 8px';meta.textContent=[r.author,r.category,r.volumes?`${r.volumes} jilid`:'' ].filter(Boolean).join(' • ');const btn=document.createElement('button');btn.className='btn-search';btn.textContent='⬇️ Unduh TXT & simpan';btn.onclick=()=>unduhWaqfeya(r,btn);card.append(title,meta,btn);box.appendChild(card);});
            }catch(e){status.textContent='⚠️ '+e.message;status.style.color='#dc3545';}
        }
        async function unduhWaqfeya(row,button){
            button.disabled=true;button.textContent='⏳ Mengunduh teks OCR…';const status=document.getElementById('waqfeyaStatus');
            try{
                const paths=waqfeyaPaths(row.paths);if(!paths.length)throw new Error('Alamat file TXT tidak tersedia.');const chunks=[];
                for(const rawPath of paths){let path=rawPath.trim().replace(/^\.\//,'').replace(/^\/+/, '').replace(/^txt\//,'');if(!path||path.includes('..'))throw new Error('Alamat file TXT Waqfeya tidak valid.');const url='https://huggingface.co/datasets/'+WAQFEYA_DATASET+'/resolve/main/txt/'+path.split('/').map(encodeURIComponent).join('/');const res=await fetch(url);if(!res.ok)throw new Error('File TXT tidak dapat diambil (HTTP '+res.status+').');const text=await res.text();if(text.trim())chunks.push(text);}
                const raw=chunks.join('\n\n').replace(/\nPAGE_SEPARATOR\n/g,'\n\n').trim();if(raw.replace(/\s/g,'').length<100)throw new Error('Teks hasil unduhan terlalu pendek/kosong.');
                const safe=String(row.title).replace(/[\\/:*?"<>|]/g,' ').trim()||'Kitab Waqfeya';const id='waqfeya_'+(await digestId(row.title+'|'+row.author+'|'+row.paths));const filename=safe+'.txt';const existing=await dbGet(DB_STORE_META,id);
                if(existing&&!confirm('Kitab ini sudah tersimpan. Ganti isi lama?')){button.disabled=false;button.textContent='⬇️ Unduh TXT & simpan';return;}
                await mintaPersistentStorage();await dbPut(DB_STORE_FILES,{id,teks:raw,nama:filename});await dbPut(DB_STORE_META,{...(existing||{}),id,nama:safe,namaAsli:filename,ukuran:raw.length,size:new Blob([raw]).size,lastSeen:Date.now(),pos:null,folder:existing?.folder||'Kitab Unduhan',sumber:'Waqfeya TXT (hasil OCR)',sourceUrl:'https://waqfeya.net/',downloadUrl:'https://huggingface.co/datasets/'+WAQFEYA_DATASET,penulis:row.author,kategori:row.category});
                button.textContent='✅ Tersimpan';status.textContent=`✅ ${safe} tersimpan (${raw.length.toLocaleString('id-ID')} karakter). Ingat, teks ini hasil OCR dan mungkin mengandung kesalahan.`;toast('Kitab Waqfeya berhasil disimpan.');renderKitabList();
            }catch(e){button.disabled=false;button.textContent='Coba lagi';status.textContent='⚠️ '+e.message;status.style.color='#dc3545';}
        }

        // ====== ARABIC WIKISOURCE: CARI + AMBIL TEKS HALAMAN ======
        const WIKI_API='https://ar.wikisource.org/w/api.php';
        function wikiStatus(message,error=false){const el=document.getElementById('wikiStatus');if(el){el.textContent=message;el.style.color=error?'#dc3545':'#888';}}
        async function wikiApi(params){const u=new URL(WIKI_API);Object.entries({...params,format:'json',origin:'*'}).forEach(([k,v])=>u.searchParams.set(k,v));const r=await fetch(u.toString());if(!r.ok)throw new Error('Wikisource merespons HTTP '+r.status);return r.json();}
        async function cariWikisource(){
            const q=(document.getElementById('wikiSearch')?.value||'').trim(),box=document.getElementById('wikiResults');if(q.length<2){wikiStatus('Masukkan minimal dua huruf.',true);return;}box.innerHTML='';wikiStatus('⏳ Mencari judul dan halaman Wikisource Arab…');
            try{let data=await wikiApi({action:'query',list:'search',srsearch:q,srnamespace:'0',srlimit:'30'});let hits=data?.query?.search||[];if(!hits.length){const aliases=[[/\bbukhari\b/i,'صحيح البخاري'],[/\bmuslim\b/i,'صحيح مسلم'],[/\bnawawi\b/i,'النووي'],[/\briyad(us)?\s*(as)?\s*salihin\b/i,'رياض الصالحين'],[/\bibn\s*taymiyyah\b/i,'ابن تيمية']];const alias=aliases.find(([re])=>re.test(q));if(alias){data=await wikiApi({action:'query',list:'search',srsearch:alias[1],srnamespace:'0',srlimit:'30'});hits=data?.query?.search||[];}}if(/siyar\s+a.?lam\s+(an.?\s*)?nubala/i.test(q)){if(!hits.some(h=>h.title==='سير أعلام النبلاء'))hits.unshift({title:'سير أعلام النبلاء',snippet:'Halaman induk kitab dengan daftar sepuluh jilid. Pilih Unduh seluruh kitab untuk mengambil semua halaman biografi.'});}if(!hits.length){wikiStatus('Tidak ditemukan. Coba judul dalam bahasa Arab.');return;}wikiStatus(`Ditemukan ${hits.length} hasil. Pilih halaman yang ingin diambil.`);
                hits.forEach(hit=>{const card=document.createElement('div');card.className='card';card.style.padding='10px;margin:7px 0';const title=document.createElement('div');title.dir='rtl';title.style.cssText='font-size:19px;line-height:1.8;text-align:right;font-weight:600';title.textContent=hit.title;const snippet=document.createElement('div');snippet.style.cssText='font-size:12px;color:#888;margin:4px 0 8px';snippet.textContent=String(hit.snippet||'').replace(/<[^>]*>/g,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&').slice(0,240);const btn=document.createElement('button');btn.className='btn-search';btn.textContent='⬇️ Ambil halaman ini';btn.onclick=()=>unduhWikisource(hit.title,btn);card.append(title,snippet,btn);if(hit.title==='سير أعلام النبلاء'||hit.title.startsWith('سير أعلام النبلاء/')){const full=document.createElement('button');full.className='btn-search';full.style.marginTop='7px';full.style.background='#168a50';full.textContent='📚 Unduh seluruh kitab (semua biografi)';full.onclick=()=>unduhWikisourceLengkap('سير أعلام النبلاء',full);card.appendChild(full);}box.appendChild(card);});
            }catch(e){wikiStatus('Pencarian gagal: '+e.message,true);}
        }
        async function unduhWikisource(title,button){
            button.disabled=true;button.textContent='⏳ Mengambil teks…';
            try{const data=await wikiApi({action:'query',prop:'extracts',explaintext:'1',exsectionformat:'plain',titles:title});const pages=Object.values(data?.query?.pages||{});const page=pages[0];const raw=String(page?.extract||'').trim();if(!raw||page?.missing)throw new Error('Halaman ini tidak menyediakan teks digital yang dapat diambil.');if(raw.length<100)throw new Error('Teks halaman terlalu pendek; kemungkinan hanya pengantar atau halaman indeks.');
                const safe=title.replace(/[\\/:*?"<>|]/g,' ').trim();const id='wikisource_'+(await digestId(title));const filename=safe+'.txt';const existing=await dbGet(DB_STORE_META,id);if(existing&&!confirm('Halaman ini sudah tersimpan. Ganti isi lama?')){button.disabled=false;button.textContent='⬇️ Ambil teks & simpan';return;}
                await mintaPersistentStorage();await dbPut(DB_STORE_FILES,{id,teks:raw,nama:filename});await dbPut(DB_STORE_META,{...(existing||{}),id,nama:safe,namaAsli:filename,ukuran:raw.length,size:new Blob([raw]).size,lastSeen:Date.now(),pos:null,folder:existing?.folder||'Kitab Unduhan',sumber:'Arabic Wikisource',sourceUrl:'https://ar.wikisource.org/wiki/'+encodeURIComponent(title.replace(/ /g,'_')),downloadUrl:'https://ar.wikisource.org/wiki/'+encodeURIComponent(title.replace(/ /g,'_'))});button.textContent='✅ Tersimpan';wikiStatus(`✅ ${safe} tersimpan (${raw.length.toLocaleString('id-ID')} karakter). Periksa kelengkapan teks dan susunan bab.`);toast('Teks Wikisource berhasil disimpan.');renderKitabList();
            }catch(e){button.disabled=false;button.textContent='Coba lagi';wikiStatus('Unduhan gagal: '+e.message,true);}
        }

        // Unduh seluruh halaman biografi yang berada di bawah halaman induk Wikisource.
        // Untuk Siyar A'lam an-Nubala, setiap biografi merupakan halaman tersendiri.
        async function unduhWikisourceLengkap(rootTitle,button){
            button.disabled=true;const originalLabel=button.textContent;button.textContent='⏳ Mengumpulkan daftar halaman…';
            try{
                const root=String(rootTitle||'').trim().replace(/\s*\/.*$/,'');
                if(!root)throw new Error('Judul induk kitab tidak dikenali.');
                const allTitles=[];let continuation=null;
                do{
                    const params={action:'query',list:'allpages',apnamespace:'0',apprefix:root+'/',aplimit:'max',apfilterredir:'nonredirects'};
                    if(continuation)Object.assign(params,continuation);
                    const data=await wikiApi(params);const rows=data?.query?.allpages||[];
                    rows.forEach(x=>{if(x.title&&x.title.startsWith(root+'/'))allTitles.push(x.title);});
                    continuation=data?.continue||null;
                    wikiStatus(`⏳ Menemukan halaman kitab: ${allTitles.length.toLocaleString('id-ID')}…`);
                    if(allTitles.length>12000)throw new Error('Jumlah halaman melebihi batas aman 12.000. Unduhan dibatalkan agar browser tidak kehabisan memori.');
                }while(continuation&&continuation.apcontinue);
                if(!allTitles.length)throw new Error('Tidak ditemukan halaman biografi di bawah judul induk '+root+'.');
                if(!confirm(`Ditemukan ${allTitles.length.toLocaleString('id-ID')} halaman. Unduh dan gabungkan seluruh teks menjadi satu kitab? Proses bisa memerlukan waktu cukup lama.`)){button.disabled=false;button.textContent=originalLabel;wikiStatus('Unduhan dibatalkan.');return;}
                const chunks=[];let chars=0,valid=0;
                for(let i=0;i<allTitles.length;i+=50){
                    const batch=allTitles.slice(i,i+50);
                    const data=await wikiApi({action:'query',prop:'extracts',explaintext:'1',exsectionformat:'plain',exlimit:'max',titles:batch.join('|')});
                    const pages=Object.values(data?.query?.pages||{}).sort((a,b)=>batch.indexOf(a.title)-batch.indexOf(b.title));
                    for(const page of pages){const body=String(page?.extract||'').trim();if(!page?.missing&&body.replace(/\s/g,'').length>60){chunks.push('\n\n'+page.title+'\n'+'='.repeat(Math.min(60,page.title.length))+'\n'+body);chars+=body.length;valid++;}}
                    button.textContent=`⏳ Mengunduh ${Math.min(i+50,allTitles.length).toLocaleString('id-ID')}/${allTitles.length.toLocaleString('id-ID')}…`;
                    wikiStatus(`⏳ Mengambil isi biografi: ${Math.min(i+50,allTitles.length).toLocaleString('id-ID')}/${allTitles.length.toLocaleString('id-ID')} halaman • ${chars.toLocaleString('id-ID')} karakter`);
                    if(i+50<allTitles.length)await new Promise(resolve=>setTimeout(resolve,120));
                }
                const raw=chunks.join('').trim();if(valid<1||raw.length<1000)throw new Error('Teks yang berhasil diambil terlalu sedikit. Tidak ada kitab yang disimpan.');
                const safe=root.replace(/[\\/:*?"<>|]/g,' ').trim();const id='wikisource_full_'+(await digestId(root));const filename=safe+' - lengkap.txt';const existing=await dbGet(DB_STORE_META,id);
                if(existing&&!confirm('Versi lengkap kitab ini sudah tersimpan. Ganti dengan hasil unduhan baru?')){button.disabled=false;button.textContent=originalLabel;wikiStatus('Unduhan dibatalkan; salinan lama tetap aman.');return;}
                await mintaPersistentStorage();await dbPut(DB_STORE_FILES,{id,teks:raw,nama:filename});await dbPut(DB_STORE_META,{...(existing||{}),id,nama:safe+' (Lengkap)',namaAsli:filename,ukuran:raw.length,size:new Blob([raw]).size,lastSeen:Date.now(),pos:null,folder:existing?.folder||'Kitab Unduhan',sumber:'Arabic Wikisource — seluruh halaman biografi',sourceUrl:'https://ar.wikisource.org/wiki/'+encodeURIComponent(root.replace(/ /g,'_')),downloadUrl:'https://ar.wikisource.org/wiki/'+encodeURIComponent(root.replace(/ /g,'_')),jumlahHalaman:valid});
                button.textContent='✅ Kitab lengkap tersimpan';wikiStatus(`✅ Selesai. ${valid.toLocaleString('id-ID')} halaman berhasil digabung (${raw.length.toLocaleString('id-ID')} karakter). Buka melalui Kelola Kitab.`);toast('Seluruh halaman Wikisource berhasil disimpan.');renderKitabList();
            }catch(e){button.disabled=false;button.textContent='Coba lagi';wikiStatus('❌ Unduhan kitab lengkap gagal: '+e.message,true);}
        }
        function escapeHtml(v){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}

        function ihBahasa() { const v=document.getElementById('ihLanguage').value; return v==='all'?'showall':v; }
        let ihSuggestTimer=null, ihSuggestLoadedLang='', ihSuggestBooks=[], ihSuggestAuthors=[], ihSuggestLoading=false;
        function ihGantiBahasaSaran() { ihSuggestLoadedLang=''; ihSuggestBooks=[]; ihSuggestAuthors=[]; ihTampilkanSaran(true); }
        function ihJadwalkanSaran() { clearTimeout(ihSuggestTimer); ihSuggestTimer=setTimeout(()=>ihTampilkanSaran(false),220); }
        function ihNormalize(v) {
            return String(v||'').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')
              .replace(/[\u064b-\u065f\u0670\u0640]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي')
              .replace(/[ؤ]/g,'و').replace(/[ئ]/g,'ي').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
        }
        function ihSearchTerms(q) {
            const n=ihNormalize(q), terms=[n];
            const aliases=[
              [/sahih\s*bukhari|shahih\s*bukhari|صحيح\s*البخاري/i,'صحيح البخاري'],
              [/\bbukhari\b|bukhory|البخاري/i,'البخاري'],
              [/sahih\s*muslim|shahih\s*muslim|صحيح\s*مسلم/i,'صحيح مسلم'],
              [/\bmuslim\b|muslim\s*ibn|مسلم/i,'مسلم'],
              [/abu\s*dawud|abi\s*dawud/i,'سنن أبي داود'],[/tirmidhi|turmudzi/i,'جامع الترمذي'],
              [/nasai|nasa.?i/i,'سنن النسائي'],[/ibn\s*majah/i,'سنن ابن ماجه'],
              [/muwatta|malik/i,'موطأ مالك'],[/nawawi/i,'النووي']
            ];
            aliases.forEach(([re,a])=>{if(re.test(String(q||''))) terms.push(ihNormalize(a));});
            return [...new Set(terms.filter(Boolean))];
        }
        // Entri kitab induk yang sudah diverifikasi pada halaman resmi IslamHouse.
        // ID item dipakai untuk meminta metadata/lampiran melalui endpoint get-item.
        const IH_KITAB_INDUK = [
            {id:72992,title:'صحيح البخاري',author:'محمد بن إسماعيل البخاري',url:'https://islamhouse.com/ar/books/72992',_latin:'Sahih Bukhari'},
            {id:140676,title:'صحيح مسلم',author:'مسلم بن الحجاج بن مسلم القشيري النيسابوري',url:'https://islamhouse.com/ar/books/140676',_latin:'Sahih Muslim'}
        ];
        function ihCoreQuery(q) {
            const n=ihNormalize(q);
            if(/\b(sahih|shahih)?\s*bukhari\b|البخاري|صحيح البخاري/.test(n)) return 'bukhari';
            if(/\b(sahih|shahih)?\s*muslim\b|مسلم|صحيح مسلم/.test(n)) return 'muslim';
            return '';
        }
        function ihMatches(item,q) {
            if(!q) return true;
            const core=ihCoreQuery(q);
            if(core==='bukhari') {
                const title=ihNormalize(ihTitle(item)), author=ihNormalize(ihAuthor(item));
                return title.includes(ihNormalize('صحيح البخاري')) || (author.includes(ihNormalize('محمد بن اسماعيل')) && author.includes(ihNormalize('بخاري')));
            }
            if(core==='muslim') {
                const title=ihNormalize(ihTitle(item)), author=ihNormalize(ihAuthor(item));
                return title.includes(ihNormalize('صحيح مسلم')) || (author.includes(ihNormalize('مسلم بن الحجاج')));
            }
            const hay=ihNormalize([ihTitle(item),ihAuthor(item),item.description,item.ar_title,item.title_ar,item.name].filter(Boolean).join(' '));
            return ihSearchTerms(q).some(t=>hay.includes(t)||t.split(' ').every(w=>hay.includes(w)));
        }
        async function ihFetch(path) {
            const r=await fetch(IH_API_BASE+path,{headers:{'Accept':'application/json','Testing':'1'}});
            if(!r.ok) throw new Error('IslamHouse API: HTTP '+r.status);
            return r.json();
        }
        function ihArray(data) {
            if(Array.isArray(data)) return data;
            if(data && Array.isArray(data.data)) return data.data;
            if(data && Array.isArray(data.items)) return data.items;
            if(data && Array.isArray(data.results)) return data.results;
            return [];
        }
        function ihTitle(item) { return item.title||item.name||item.item_title||item.ar_title||item.title_ar||'Kitab tanpa judul'; }
        function ihAuthor(item) {
            const a=item.author||item.authors||item.writer||item.author_name||item.prepared_by||'';
            if(Array.isArray(a)) return a.map(x=>typeof x==='string'?x:(x.name||x.title||'')).filter(Boolean).join(', ');
            return typeof a==='object'?(a.name||a.title||''):String(a||'');
        }
        function ihIsArabic(s) { return /[\u0600-\u06FF]/.test(String(s||'')); }
        async function ihMuatSaran() {
            const lang=ihBahasa(), siteLang=lang==='showall'?'ar':lang;
            if(ihSuggestLoadedLang===lang && (ihSuggestBooks.length||ihSuggestAuthors.length)) return;
            if(ihSuggestLoading) { for(let i=0;i<30&&ihSuggestLoading;i++) await new Promise(r=>setTimeout(r,100)); return; }
            ihSuggestLoading=true;
            try {
                const [b1,b2,a1]=await Promise.all([
                    ihFetch(`/main/books/${siteLang}/showall/1/50/json`).catch(()=>null),
                    ihFetch(`/main/books/${siteLang}/${lang}/1/50/json`).catch(()=>null),
                    ihFetch(`/mainsite/get-authors-data/author/showall/countdesc/${siteLang}/1/50/json`).catch(()=>null)
                ]);
                ihSuggestBooks=[...IH_KITAB_INDUK,...ihArray(b1),...ihArray(b2)].filter((x,i,a)=>a.findIndex(y=>String(y.id||y.item_id)===String(x.id||x.item_id))===i);
                ihSuggestAuthors=ihArray(a1); ihSuggestLoadedLang=lang;
            } finally { ihSuggestLoading=false; }
        }
        async function ihTampilkanSaran(force=false) {
            const box=document.getElementById('ihSuggestions'); if(!box) return;
            const q=document.getElementById('ihSearch').value.trim(); box.style.display='block';
            if(!ihSuggestBooks.length&&!ihSuggestAuthors.length) box.textContent='⏳ Memuat contoh judul kitab dan nama penulis...';
            try { await ihMuatSaran(); } catch(e) { box.textContent='Saran katalog belum dapat dimuat. Gunakan tombol Cari untuk menelusuri katalog.'; return; }
            const books=ihSuggestBooks.filter(x=>ihMatches(x,q)).slice(0,10);
            const authors=ihSuggestAuthors.filter(x=>!q||ihNormalize(x.title||x.name).includes(ihNormalize(q))).slice(0,8);
            box.innerHTML='';
            const heading=t=>{const h=document.createElement('div');h.textContent=t;h.style.cssText='font-size:11px;font-weight:bold;color:#64748b;margin:7px 0 3px;';box.appendChild(h);};
            const row=(label,sub,fn,arabic)=>{const b=document.createElement('button');b.type='button';b.style.cssText='display:block;width:100%;text-align:left;padding:9px 6px;border:0;border-bottom:1px solid #e2e8f0;background:transparent;color:inherit;';const a=document.createElement('div');a.textContent=label;if(arabic)a.dir='rtl';a.style.cssText=`font-weight:600;font-size:${arabic?'18px':'14px'};${arabic?'direction:rtl;text-align:right;line-height:1.8;':''}`;const m=document.createElement('small');m.textContent=sub||'';m.style.cssText='display:block;color:#888;font-size:12px;';b.append(a,m);b.onclick=fn;box.appendChild(b);};
            if(!q){heading('CONTOH JUDUL KITAB');books.slice(0,8).forEach(x=>row('📘 '+ihTitle(x),ihAuthor(x)||'Buka kitab ini',()=>{box.style.display='none';ihTampilkanHasilLangsung(x);},ihIsArabic(ihTitle(x))));heading('NAMA PENULIS');authors.slice(0,6).forEach(x=>row('✍️ '+(x.title||x.name||'Penulis'),`${x.items_count||0} materi • pilih untuk melihat kitab`,()=>ihCariKaryaPenulis(x),ihIsArabic(x.title||x.name)));}
            else {if(books.length){heading('JUDUL KITAB');books.forEach(x=>row('📘 '+ihTitle(x),ihAuthor(x),()=>{box.style.display='none';ihTampilkanHasilLangsung(x);},ihIsArabic(ihTitle(x))));}if(authors.length){heading('NAMA PENULIS');authors.forEach(x=>row('✍️ '+(x.title||x.name||'Penulis'),`${x.items_count||0} materi • lihat kitab penulis`,()=>ihCariKaryaPenulis(x),ihIsArabic(x.title||x.name)));}if(!books.length&&!authors.length){const n=document.createElement('div');n.textContent='Belum cocok dengan daftar contoh awal. Tekan Cari untuk menelusuri lebih banyak halaman katalog.';n.style.cssText='font-size:12px;color:#888;padding:8px;';box.appendChild(n);}}
        }
        function ihTampilkanHasilLangsung(item) { document.getElementById('ihResults').innerHTML=''; tampilkanHasilIslamHouse([item]); document.getElementById('ihStatus').textContent='Kitab dipilih dari daftar saran. Tekan tombol Unduh sebagai TXT.'; }
        async function ihCariKaryaPenulis(author) {
            document.getElementById('ihSuggestions').style.display='none'; const id=author.id||author.author_id; if(!id)return;
            const lang=ihBahasa(), siteLang=lang==='showall'?'ar':lang, status=document.getElementById('ihStatus');
            status.textContent='⏳ Memuat karya '+(author.title||author.name||'penulis')+'...';
            try { const data=await ihFetch(`/main/get-author-items/${id}/books/${siteLang}/showall/1/50/json`); const rows=ihArray(data); document.getElementById('ihResults').innerHTML='';tampilkanHasilIslamHouse(rows);status.textContent=rows.length?`✅ Ditemukan ${rows.length} kitab dari ${author.title||author.name}.`:'Belum ada daftar kitab untuk penulis ini.'; }
            catch(e){status.textContent='⚠️ Gagal memuat karya penulis: '+e.message;}
        }
        async function ihCariKitabIslamHouse(reset=true) {
            if(ihBusy)return;
            if(reset){ihPage=1;ihBooks=[];ihLastQuery=document.getElementById('ihSearch').value.trim();document.getElementById('ihResults').innerHTML='';}
            ihBusy=true;const status=document.getElementById('ihStatus'),q=ihLastQuery,lang=ihBahasa(),siteLang=lang==='showall'?'ar':lang;
            status.textContent='⏳ Menelusuri katalog IslamHouse (judul Arab, judul latin, dan nama penulis)...';
            try {
                // Cari pada seluruh bahasa sumber dan beberapa halaman; endpoint resmi tidak menyediakan pencarian teks bebas.
                const combos=[['showall',siteLang], [lang,siteLang]]; let all=[], seen=new Set(), pagesScanned=0;
                // Untuk dua kitab induk ini, jangan bergantung pada katalog halaman pertama.
                // Masukkan rekod rasmi berdasarkan ID IslamHouse yang telah diverifikasi.
                if(ihCoreQuery(q)) IH_KITAB_INDUK.filter(x=>ihMatches(x,q)).forEach(x=>{seen.add(String(x.id));all.push(x);});
                for(const [slang,flang] of combos){
                    for(let p=ihPage;p<ihPage+5;p++){
                        status.textContent=`⏳ Memeriksa katalog ${slang==='showall'?'semua bahasa':'bahasa terpilih'} — halaman ${p}...`;
                        let data;try{data=await ihFetch(`/main/books/${flang}/${slang}/${p}/50/json`);}catch(e){if(p===ihPage)throw e;break;}
                        const rows=ihArray(data);pagesScanned++;if(!rows.length)break;
                        rows.forEach(x=>{const id=String(x.id||x.item_id||x.content_id||ihTitle(x));if(!seen.has(id)){seen.add(id);all.push(x);}});
                        if(all.filter(x=>ihMatches(x,q)).length>=40)break;
                    }
                }
                // Telusuri pula katalog penulis agar pencarian nama latin/Arab tidak hanya bergantung pada judul buku.
                if(q){
                    for(let p=1;p<=3;p++){
                        let ad;try{ad=await ihFetch(`/mainsite/get-authors-data/author/showall/countdesc/${siteLang}/${p}/50/json`);}catch(e){break;}
                        const authors=ihArray(ad);if(!authors.length)break;
                        for(const a of authors.filter(x=>ihNormalize(x.title||x.name).includes(ihNormalize(q))||ihSearchTerms(q).some(t=>ihNormalize(x.title||x.name).includes(t))).slice(0,5)){
                            const aid=a.id||a.author_id;if(!aid)continue;
                            try{const d=await ihFetch(`/main/get-author-items/${aid}/books/${siteLang}/showall/1/50/json`);ihArray(d).forEach(x=>{const id=String(x.id||x.item_id||x.content_id||ihTitle(x));if(!seen.has(id)){seen.add(id);all.push(x);}});}catch(e){}
                        }
                    }
                }
                const filtered=all.filter(x=>ihMatches(x,q));ihBooks=filtered;document.getElementById('ihResults').innerHTML='';tampilkanHasilIslamHouse(filtered.slice(0,100));
                status.textContent=filtered.length?`✅ Ditemukan ${filtered.length} kecocokan dari ${pagesScanned} halaman katalog. ${filtered.length>100?'100 hasil pertama ditampilkan.':''}`:`Belum ditemukan pada ${pagesScanned} halaman katalog yang diperiksa. Coba ejaan Arab: صحيح البخاري atau صحيح مسلم, atau gunakan nama penulis.`;
                ihPage+=5;
            }catch(e){status.textContent='⚠️ '+e.message+'. Periksa koneksi internet atau akses API IslamHouse.';}
            finally{ihBusy=false;}
        }
        function muatLagiIslamHouse(){cariKitabIslamHouse(false);}
        function tampilkanHasilIslamHouse(items) {
            const box=document.getElementById('ihResults');
            items.forEach(item=>{const id=item.id||item.item_id||item.content_id;if(!id)return;const row=document.createElement('div');row.className='card';row.style.padding='10px';
                const title=document.createElement('div');title.style.cssText=`font-weight:bold;font-size:${ihIsArabic(ihTitle(item))?'19px':'15px'};line-height:1.8;${ihIsArabic(ihTitle(item))?'direction:rtl;text-align:right;':''}`;title.textContent='📘 '+ihTitle(item);if(ihIsArabic(ihTitle(item)))title.dir='rtl';
                const meta=document.createElement('small');meta.style.cssText='color:#888;font-size:13px;line-height:1.6;';meta.textContent=[ihAuthor(item),item.type||item.item_type].filter(Boolean).join(' • ')||('ID '+id);
                const btn=document.createElement('button');btn.className='btn-search';btn.style.marginTop='8px';btn.textContent='⬇️ Buka & Unduh sebagai TXT';btn.onclick=()=>unduhKitabIslamHouse(item,btn);row.append(title,meta,btn);box.appendChild(row);});
        }
        function ihCollectAttachments(obj,out=[],seen=new Set(),depth=0) {
            if(!obj||depth>7)return out;if(Array.isArray(obj)){obj.forEach(x=>ihCollectAttachments(x,out,seen,depth+1));return out;}if(typeof obj!=='object')return out;
            for(const [k,v] of Object.entries(obj)){if(typeof v==='string'&&/^(url|download_url|file_url|attachment_url|link)$/i.test(k)&&/^https?:\/\//i.test(v)&&!seen.has(v)){seen.add(v);out.push({url:v,name:obj.file_name||obj.name||obj.title||'',type:obj.file_type||obj.type||''});}else if(v&&typeof v==='object')ihCollectAttachments(v,out,seen,depth+1);}return out;
        }
        function ihFindText(obj,depth=0) {
            if(!obj||typeof obj!=='object'||depth>5)return '';const keys=['body','content','item_text','full_text','text','html'];for(const k of keys)if(typeof obj[k]==='string'&&obj[k].replace(/<[^>]*>/g,' ').trim().length>120)return obj[k];
            if(Array.isArray(obj)){for(const x of obj){const t=ihFindText(x,depth+1);if(t)return t;}}else for(const [k,v] of Object.entries(obj))if(v&&typeof v==='object'&&!/author|category|related|translation/i.test(k)){const t=ihFindText(v,depth+1);if(t)return t;}return '';
        }
        function ihHtmlToText(html) {const doc=new DOMParser().parseFromString(String(html||''),'text/html');doc.querySelectorAll('script,style,noscript,svg').forEach(x=>x.remove());doc.querySelectorAll('br').forEach(x=>x.replaceWith('\n'));doc.querySelectorAll('p,div,li,h1,h2,h3,h4,tr').forEach(x=>x.append('\n'));return(doc.body.textContent||'').replace(/\u00a0/g,' ').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();}
        async function ihLoadScript(src,check){if(check())return;await new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=()=>reject(new Error('Gagal memuat pustaka konversi.'));document.head.appendChild(s);});}
        async function ihConvertAttachment(file) {
            const url=file.url,res=await fetch(url);if(!res.ok)throw new Error('Gagal mengunduh lampiran ('+res.status+').');const buf=await res.arrayBuffer();const name=(file.name||url.split('/').pop()||'').toLowerCase();
            if(/\.txt($|\?)/i.test(name)||/text\/plain/i.test(res.headers.get('content-type')||''))return new TextDecoder('utf-8').decode(buf);
            if(/\.pdf($|\?)/i.test(name)||/application\/pdf/i.test(res.headers.get('content-type')||'')){await ihLoadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',()=>!!window.pdfjsLib);pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';const pdf=await pdfjsLib.getDocument({data:buf}).promise;let pages=[];for(let i=1;i<=pdf.numPages;i++){const pg=await pdf.getPage(i),tc=await pg.getTextContent();pages.push(tc.items.map(x=>x.str).join(' '));}const txt=pages.join('\n\n');if(txt.replace(/\s/g,'').length<80)throw new Error('PDF ini tampaknya hasil scan/gambar tanpa lapisan teks.');return txt;}
            if(/\.epub($|\?)/i.test(name)){await ihLoadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',()=>!!window.JSZip);const zip=await JSZip.loadAsync(buf),files=Object.keys(zip.files).filter(x=>/\.(xhtml|html|htm)$/i.test(x)).sort(),parts=[];for(const f of files){const html=await zip.files[f].async('text'),t=ihHtmlToText(html);if(t)parts.push(t);}return parts.join('\n\n');}
            if(/\.docx($|\?)/i.test(name)||/wordprocessingml/i.test(res.headers.get('content-type')||'')){await ihLoadScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',()=>!!window.JSZip);const zip=await JSZip.loadAsync(buf),xml=await zip.file('word/document.xml')?.async('text');if(!xml)throw new Error('Struktur DOCX tidak dikenali.');const doc=new DOMParser().parseFromString(xml,'application/xml');return Array.from(doc.getElementsByTagName('w:p')).map(p=>Array.from(p.getElementsByTagName('w:t')).map(t=>t.textContent).join('')).filter(Boolean).join('\n');}
            throw new Error('Format lampiran belum didukung otomatis: '+(name||'tidak diketahui')+'.');
        }
        async function unduhKitabIslamHouse(item,button) {
            button.disabled=true;button.textContent='⏳ Mengambil detail kitab...';try{const id=item.id||item.item_id||item.content_id,lang=ihBahasa()==='showall'?'ar':ihBahasa(),detail=await ihFetch(`/main/get-item/${id}/${lang}/json`);const title=ihTitle(item),author=ihAuthor(item);let textContent=ihFindText(detail),attachmentUsed='';
                if(textContent)textContent=ihHtmlToText(textContent);if(!textContent||textContent.replace(/\s/g,'').length<100){const attachments=ihCollectAttachments(detail);if(!attachments.length)throw new Error('Detail kitab tidak menyediakan teks maupun tautan lampiran yang dikenali.');let lastError=null;for(const f of attachments){try{textContent=await ihConvertAttachment(f);attachmentUsed=f.url;if(textContent&&textContent.trim().length>50)break;}catch(e){lastError=e;}}if(!textContent||textContent.trim().length<50)throw(lastError||new Error('Tidak berhasil mengonversi lampiran menjadi teks.'));}
                textContent=String(textContent).replace(/\r/g,'').replace(/[\t ]+\n/g,'\n').replace(/\n{4,}/g,'\n\n\n').trim();const safeTitle=title.replace(/[\\/:*?"<>|]/g,' ').trim(),originalName=safeTitle+'.txt',key='islamhouse_'+id+'_'+lang,existing=await dbGet(DB_STORE_META,key);
                if(existing&&!confirm(`“${existing.nama}” sudah tersimpan. Ganti isi kitab dengan unduhan ini?`)){button.disabled=false;button.textContent='⬇️ Buka & Unduh sebagai TXT';return;}await mintaPersistentStorage();await dbPut(DB_STORE_FILES,{id:key,teks:textContent,nama:originalName});await dbPut(DB_STORE_META,{...(existing||{}),id:key,nama:safeTitle,namaAsli:originalName,ukuran:textContent.length,size:new Blob([textContent]).size,lastSeen:Date.now(),pos:null,folder:existing?.folder||'Kitab IslamHouse',sumber:`IslamHouse (${lang})`,sourceUrl:item.url||item.link||`https://islamhouse.com/${lang}/`,downloadUrl:attachmentUsed||'',penulis:author});button.textContent='✅ Tersimpan sebagai TXT';toast('Kitab IslamHouse berhasil dikonversi dan disimpan sebagai TXT.');renderKitabList();
            }catch(e){button.disabled=false;button.textContent='Coba lagi';alert(e.message);}
        }

        async function digestId(value) {
            if(window.crypto && crypto.subtle) { const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)); return Array.from(new Uint8Array(hash)).slice(0,12).map(x=>x.toString(16).padStart(2,'0')).join(''); }
            return btoa(unescape(encodeURIComponent(value))).replace(/[^a-z0-9]/gi,'').slice(0,24);
        }
        const KATEGORI_DEFAULT = ['Hadis','Tafsir','Fikih','Akidah','Sejarah dan Biografi','Lainnya'];
        function daftarKategoriKitab() {
            try { const saved=JSON.parse(localStorage.getItem('kitab_kategori_list')||'null'); if(Array.isArray(saved)&&saved.length) return saved; } catch(e) {}
            return [...new Set([...KATEGORI_DEFAULT, 'Kitab Unduhan','Kitab Lokal','Kitab IslamHouse'])];
        }
        function simpanDaftarKategori(list) { localStorage.setItem('kitab_kategori_list',JSON.stringify([...new Set(list.map(x=>String(x).trim()).filter(Boolean))])); }
        function namaFolderKitab(k) { return k.folder || 'Tanpa Kategori'; }
        async function kelolaKategoriKitab(id) {
            const meta=await dbGet(DB_STORE_META,id); if(!meta) return;
            let cats=daftarKategoriKitab();
            const existingMetas=await dbGetAll(DB_STORE_META);
            for(const item of existingMetas){const oldCat=item.folder||'Tanpa Kategori';if(oldCat!=='Tanpa Kategori'&&!cats.includes(oldCat))cats.push(oldCat);}
            const old=document.getElementById('dialogKategoriKitab'); if(old)old.remove();
            const overlay=document.createElement('div'); overlay.id='dialogKategoriKitab'; overlay.className='kategori-dialog-overlay';
            const panel=document.createElement('div'); panel.className='kategori-dialog-panel';
            const heading=document.createElement('h3'); heading.textContent='Pilih Kategori';
            const note=document.createElement('p'); note.textContent='Ketuk label untuk memilih kategori kitab. Daftar bisa digulir jika panjang.';
            const chips=document.createElement('div'); chips.className='kategori-chip-list';
            let selected=meta.folder||'Tanpa Kategori';
            const render=()=>{
                chips.innerHTML='';
                cats.forEach((cat,index)=>{
                    const wrap=document.createElement('div');wrap.className='kategori-chip-wrap';
                    const choose=document.createElement('button');choose.type='button';choose.className='kategori-chip'+(selected===cat?' selected':'');choose.textContent=cat;choose.onclick=()=>{selected=cat;render();};
                    const edit=document.createElement('button');edit.type='button';edit.className='kategori-chip-edit';edit.textContent='✎';edit.title='Edit '+cat;edit.onclick=async()=>{
                        const name=prompt('Ubah nama kategori:',cat);if(name===null)return;const clean=name.trim();if(!clean){alert('Nama kategori tidak boleh kosong.');return;}
                        if(cats.some((x,i)=>i!==index&&x.toLowerCase()===clean.toLowerCase())){alert('Kategori tersebut sudah ada.');return;}
                        cats[index]=clean;simpanDaftarKategori(cats);
                        const all=await dbGetAll(DB_STORE_META);for(const item of all){if((item.folder||'Tanpa Kategori')===cat){item.folder=clean;await dbPut(DB_STORE_META,item);}}
                        if(selected===cat)selected=clean;if(meta.folder===cat)meta.folder=clean;render();
                    };
                    wrap.append(choose,edit);chips.appendChild(wrap);
                });
            };
            const add=document.createElement('button');add.type='button';add.className='kategori-add-btn';add.textContent='＋ Tambah Kategori';add.onclick=()=>{const name=prompt('Nama kategori baru:');if(name===null)return;const clean=name.trim();if(!clean){alert('Nama kategori tidak boleh kosong.');return;}if(cats.some(x=>x.toLowerCase()===clean.toLowerCase())){alert('Kategori tersebut sudah ada.');return;}cats.push(clean);simpanDaftarKategori(cats);selected=clean;render();};
            const footer=document.createElement('div');footer.className='kategori-dialog-footer';
            const cancel=document.createElement('button');cancel.textContent='Batal';cancel.className='kategori-cancel';cancel.onclick=()=>overlay.remove();
            const save=document.createElement('button');save.textContent='Simpan Pilihan';save.className='kategori-save';save.onclick=async()=>{meta.folder=selected;await dbPut(DB_STORE_META,meta);overlay.remove();renderKitabList();bukaKelolaKitab();};
            footer.append(cancel,save);panel.append(heading,note,chips,add,footer);overlay.appendChild(panel);overlay.addEventListener('click',e=>{if(e.target===overlay)overlay.remove();});document.body.appendChild(overlay);render();
        }
        async function ubahNamaKitab(id) {
            const meta=await dbGet(DB_STORE_META,id); if(!meta) return;
            const nama=prompt('Nama kitab yang ingin ditampilkan:',meta.nama||''); if(nama===null) return;
            if(!nama.trim()) { alert('Nama kitab tidak boleh kosong.'); return; }
            meta.nama=nama.trim(); await dbPut(DB_STORE_META,meta); renderKitabList(); bukaKelolaKitab();
        }
        async function pindahkanKitab(id) {
            const meta=await dbGet(DB_STORE_META,id); if(!meta) return;
            const folders=[...new Set((await dbGetAll(DB_STORE_META)).map(x=>namaFolderKitab(x)))];
            const pilihan=prompt('Masukkan nama folder tujuan. Folder baru otomatis dibuat jika belum ada.\nFolder tersedia: '+folders.join(', '),namaFolderKitab(meta));
            if(pilihan===null) return;
            meta.folder=pilihan.trim()||'Tanpa Folder'; await dbPut(DB_STORE_META,meta); renderKitabList(); bukaKelolaKitab();
        }

        // ====== DAFTAR KITAB TERSIMPAN ======
        async function renderKitabList() {
            let container = document.getElementById('kitabListContainer');
            if (!container) return;
            let metas;
            try { metas = await dbGetAll(DB_STORE_META); }
            catch (e) {
                console.error('Daftar perpustakaan gagal dibaca:', e);
                container.innerHTML = `<p style="font-size:12px;color:#c0392b;text-align:center;">Penyimpanan belum dapat dibaca: ${(e && e.message) || 'kesalahan database'}</p>`;
                return;
            }
            if (metas.length === 0) { container.innerHTML = '<p style="font-size:13px; color:#888; text-align:center;">Belum ada kitab tersimpan.</p>'; return; }
            metas.sort((a,b) => namaFolderKitab(a).localeCompare(namaFolderKitab(b),'id') || (a.nama||'').localeCompare(b.nama||'','id'));
            const selectedId = localStorage.getItem('kitab_last_selected_id');
            if (selectedId && !metas.some(x => x.id === selectedId)) localStorage.removeItem('kitab_last_selected_id');
            container.innerHTML = '';
            let folderAktif='';
            metas.forEach(k => {
                const folder=namaFolderKitab(k);
                if(folder!==folderAktif) { folderAktif=folder; const h=document.createElement('h4'); h.style.cssText='margin:16px 0 8px;color:var(--primary);'; h.textContent='🏷️ '+folder; container.appendChild(h); }
                let posInfo = (k.pos != null) ? `Bab ${k.pos.bab+1}${k.pos.hadis!=null?', Hadis/Segmen '+(k.pos.hadis+1):''}` : 'Belum ada posisi';
                let sizeMB = k.size ? (k.size/1024/1024).toFixed(1)+' MB' : '?';
                let btn = document.createElement('button'); btn.className = 'bab-btn'; btn.style.textAlign = 'left';
                if (k.id === selectedId) { btn.classList.add('kitab-terakhir-dipilih'); btn.setAttribute('aria-current','true'); }
                let title=document.createElement('span'); title.style.cssText='font-size:13px;font-weight:bold;color:var(--text);'; title.textContent=k.nama||k.namaAsli||'Kitab tanpa nama';
                let pos=document.createElement('span'); pos.style.cssText='font-size:11px;color:var(--primary);'; pos.textContent=posInfo;
                let info=document.createElement('span'); info.style.cssText='font-size:11px;color:#888;'; info.textContent=sizeMB+' • '+(k.lastSeen?new Date(k.lastSeen).toLocaleString('id-ID'):'');
                btn.append(title,pos,info); btn.onclick=()=>{ localStorage.setItem('kitab_last_selected_id', k.id); renderKitabList(); perbaruiTombolNavigasi(); bukaKitabDariDB(k.id); }; container.appendChild(btn);
            });
            perbaruiTombolNavigasi();
        }

        async function bukaKitabDariDB(id) {
            try {
                parsedData = []; currentBabIndex = -1;
                translationQueue = [];
                
                showLoading("Memuat kitab...", "Mengambil file dari penyimpanan HP.", "");
                let fileRec = await dbGet(DB_STORE_FILES, id);
                let metaRec = await dbGet(DB_STORE_META, id);
                if (!fileRec) { hideLoading(); toast("❌ File kitab tidak ditemukan"); return; }
                isFromIndexedDB = true;
                isMelanjutkan = false;
                currentKitabId = id;
                localStorage.setItem('kitab_last_selected_id', id);
                localStorage.setItem('kitab_last_name', metaRec.nama);
                document.getElementById('status').innerText = "Memuat dari penyimpanan...";
                
                updateGlobalKitabHeader(metaRec.nama);
                
                prosesTeks(fileRec.teks);
            } catch(e) {
                hideLoading();
                console.error(e); toast("❌ Gagal memuat kitab");
            }
        }

        // ====== KELOLA KITAB & HAPUS MEMORI ======
        async function bukaKelolaKitab() {
            let modal = document.getElementById('kelolaModal');
            let list = document.getElementById('kelolaList');
            list.innerHTML = 'Memuat...';
            modal.style.display = 'block';
            showLoading("Memuat daftar kitab...", "Mengambil data dari penyimpanan HP.", "");
            try {
                let metas = await dbGetAll(DB_STORE_META);
                hideLoading();
                if (metas.length === 0) { list.innerHTML = '<p style="text-align:center;">Belum ada kitab tersimpan pada penyimpanan browser ini.</p>'; return; }
                metas.sort((a,b) => (b.lastSeen||0) - (a.lastSeen||0));
                list.innerHTML = '';
                metas.forEach(k => {
                    let sizeMB = k.size ? (k.size/1024/1024).toFixed(1)+' MB' : '?';
                    let div = document.createElement('div');
                    div.className = 'kelola-item';
                    const info=document.createElement('div'); info.className='kelola-item-info';
                    const title=document.createElement('div'); title.className='kelola-item-title'; title.textContent=k.nama||k.namaAsli||'Kitab';
                    const detail=document.createElement('div'); detail.className='kelola-item-detail'; detail.textContent=`${sizeMB} • 🏷️ ${namaFolderKitab(k)}`;
                    info.append(title,detail); div.appendChild(info);
                    const actions=document.createElement('div'); actions.className='kelola-item-actions';
                    [['⬇️ Unduh TXT',()=>eksporKitabKeDownload(k.id)],['Nama',()=>ubahNamaKitab(k.id)],['Kategori',()=>kelolaKategoriKitab(k.id)],['Hapus',()=>hapusKitabDB(k.id)]].forEach(([label,fn])=>{const b=document.createElement('button');b.textContent=label;b.style.cssText='width:auto;padding:8px 11px;margin:0;font-size:12px;';if(label==='Hapus')b.style.background='#dc3545';if(label==='⬇️ Unduh TXT')b.style.background='#168a50';b.onclick=fn;actions.appendChild(b);});
                    div.appendChild(actions); list.appendChild(div);
                });
                cekKuotaStorage();
            } catch (e) {
                hideLoading();
                console.error('Gagal memuat perpustakaan:', e);
                list.innerHTML = `<div style="padding:12px;color:#c0392b;line-height:1.5"><b>Perpustakaan belum dapat dibuka.</b><br>${(e && e.message) ? e.message : 'Kesalahan penyimpanan browser.'}<br><br>Tutup tab aplikasi lain, pastikan aplikasi dibuka dari browser yang sama, lalu tekan Kelola Kitab lagi. Data lama tidak dihapus oleh pesan ini.</div>`;
                toast('⚠️ Gagal membaca penyimpanan kitab. Lihat keterangan di Kelola Kitab.', 5000);
            } finally {
                hideLoading();
            }
        }
        function tutupKelolaKitab() { document.getElementById('kelolaModal').style.display = 'none'; }

        // Ekspor salinan kitab dari IndexedDB ke folder Download melalui mekanisme unduhan browser.
        // Tidak mengubah atau menghapus data kitab yang tersimpan di perpustakaan aplikasi.
        async function eksporKitabKeDownload(id) {
            try {
                showActivityNotice('Menyiapkan file kitab untuk disimpan...');
                const [fileRec, metaRec] = await Promise.all([dbGet(DB_STORE_FILES, id),dbGet(DB_STORE_META, id)]);
                if (!fileRec || typeof fileRec.teks !== 'string') throw new Error('Isi kitab tidak ditemukan di penyimpanan aplikasi.');
                let nama=String((metaRec&&(metaRec.namaAsli||metaRec.nama))||fileRec.nama||'kitab');
                nama=nama.replace(/\.(mARkdown|markdown|completed|ara[0-9]?|txt)$/i,'').replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_').trim()||'kitab';
                const blob=new Blob(['\uFEFF',fileRec.teks],{type:'text/plain;charset=utf-8'});
                // Browser yang mendukung Save File Picker akan meminta lokasi/folder tujuan.
                // Browser Android yang belum mendukungnya memakai folder unduhan default browser.
                if(window.showSaveFilePicker) {
                    const handle=await window.showSaveFilePicker({suggestedName:nama+'.txt',types:[{description:'File teks kitab',accept:{'text/plain':['.txt']}}]});
                    const writable=await handle.createWritable(); await writable.write(blob); await writable.close();
                    toast('✅ File TXT berhasil disimpan di lokasi yang dipilih.');
                } else {
                    const url=URL.createObjectURL(blob),a=document.createElement('a'); a.href=url; a.download=nama+'.txt'; a.style.display='none'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(url),3000);
                    toast('⬇️ Browser belum mendukung pemilihan folder. File masuk ke folder Download; lokasi unduhan dapat diatur dari setelan browser.');
                }
            } catch(e) {
                if(e && e.name==='AbortError') return;
                console.error('Ekspor kitab gagal:',e); toast('❌ Gagal menyimpan TXT: '+(e.message||'kesalahan tidak diketahui'),5000);
            } finally { hideActivityNotice(); }
        }

        async function hapusKitabDB(id) {
            if (!confirm("Hapus kitab ini dari HP? (Bisa di-upload ulang kapan saja)")) return;
            showLoading("Menghapus kitab...", "Mohon tunggu.", "");
            await dbDelete(DB_STORE_FILES, id);
            await dbDelete(DB_STORE_META, id);
            if (localStorage.getItem('kitab_last_selected_id') === id) localStorage.removeItem('kitab_last_selected_id');
            hideLoading();
            toast("🗑️ Kitab dihapus");
            bukaKelolaKitab();
            renderKitabList();
            cekKuotaStorage();
        }

        // ====== HAPUS MEMORI ======
        async function hapusMemori() {
            if(confirm("⚠️ PERINGATAN KERAS ⚠️\n\nTindakan ini akan menghapus SELURUH data:\n- Semua kitab tersimpan\n- Posisi bacaan terakhir\n- Cache terjemahan\n\nLanjutkan?")) {
                if(confirm("Konfirmasi Terakhir: Yakin ingin menghapus SEMUA memori aplikasi?")) {
                    showLoading("Menghapus data...", "Membersihkan semua kitab dan cache.", "");
                    try {
                        await dbClear(DB_STORE_FILES);
                        await dbClear(DB_STORE_META);
                        await dbClear(DB_STORE_CACHE);
                    } catch(e) {}
                    localStorage.removeItem('kitab_last_name');
                    localStorage.removeItem('kitab_last_selected_id');
                    localStorage.removeItem(CACHE_KEY);
                    localStorage.removeItem('kitab_last_bab');
                    localStorage.removeItem('kitab_last_hadis');
                    cacheTerjemahan = {}; parsedData = []; currentBabIndex = -1;
                    currentKitabId = null;
                    translationQueue = [];
                    hentikanBacaan();
                    renderKitabList();
                    cekKuotaStorage();
                    hideLoading();
                    tutupKelolaKitab();
                    document.getElementById('status').innerText = "Memori dibersihkan.";
                    toast("✅ Semua memori dibersihkan"); kembaliKeAwal();
                }
            }
        }

        // ====== FILE INPUT ======
        function pindaiKitab() { 
            isMelanjutkan = false; 
            document.getElementById('fileInput').click(); 
        }

        document.getElementById('fileInput').addEventListener('change', function() {
            const file = this.files && this.files[0];
            // Kosongkan segera agar file yang sama dapat dipilih ulang setelah gagal.
            this.value = '';
            if (!file) { isMelanjutkan = false; return; }

            parsedData = []; currentBabIndex = -1;
            translationQueue = [];

            let id = kitabIdFromName(file.name);
            currentKitabId = id;
            isFromIndexedDB = false;
            localStorage.setItem('kitab_last_name', file.name);
            document.getElementById('status').innerText = "Memproses file...";
            updateGlobalKitabHeader(file.name);
            showLoading("Membaca file...", "Sedang membaca isi file kitab. Jangan tekan back.", "");

            const reader = new FileReader();
            reader.onload = async function(e) {
                const teks = String(e.target.result || '');
                if (!teks.trim()) {
                    hideLoading();
                    toast('⚠️ File terbaca, tetapi isinya kosong atau format teks tidak dikenali.');
                    return;
                }

                // PENTING: proses teks lebih dahulu. Kegagalan IndexedDB tidak boleh
                // menghentikan pembacaan file yang sudah berhasil dipilih.
                try {
                    showLoading("Memproses kitab...", "Mengurai bab dan hadis. File besar butuh beberapa detik.", "");
                    prosesTeks(teks);
                } catch (parseError) {
                    hideLoading();
                    console.error('Gagal mengurai file kitab:', parseError);
                    toast('❌ File berhasil dibaca, tetapi gagal diurai: ' + (parseError.message || 'kesalahan parser'));
                    return;
                }

                // Penyimpanan ke perpustakaan dilakukan sesudah parser berhasil.
                // Jika IndexedDB sedang terkunci/tidak tersedia, kitab tetap dapat
                // dibaca dari file yang baru dipilih dan aplikasi memberi pesan jelas.
                try {
                    const cekMeta = Promise.race([
                        dbGet(DB_STORE_META, id),
                        new Promise((_, reject) => setTimeout(() => reject(new Error('Penyimpanan HP tidak merespons')), 4000))
                    ]);
                    const existing = await cekMeta;
                    if (!existing) {
                        const size = file.size || new Blob([teks]).size;
                        const sizeMB = (size / 1024 / 1024).toFixed(1);
                        if (confirm(`Simpan kitab "${file.name}" ke HP (${sizeMB} MB) agar bisa dibuka tanpa pilih file lagi?\n\n(Pilih Batal jika HP storage menipis.)`)) {
                            showLoading("Menyimpan kitab...", "Menyimpan file ke penyimpanan HP.", "");
                            await mintaPersistentStorage();
                            await dbPut(DB_STORE_FILES, { id: id, teks: teks, nama: file.name });
                            await dbPut(DB_STORE_META, { id: id, nama: file.name, namaAsli: file.name, size: size, lastSeen: Date.now(), pos: null, folder: 'Kitab Lokal' });
                            toast("✅ Kitab disimpan ke HP");
                            hideLoading();
                            renderKitabList();
                        }
                    }
                } catch (saveError) {
                    hideLoading();
                    console.warn('File terbaca tetapi penyimpanan kitab gagal:', saveError);
                    toast('⚠️ Kitab terbuka, tetapi gagal disimpan: ' + ((saveError && saveError.message) || 'kesalahan penyimpanan'), 6000);
                }
            };
            reader.onerror = function() {
                hideLoading();
                console.error('FileReader error:', reader.error);
                toast('❌ Gagal membaca file dari HP. Coba pilih ulang file tersebut.');
            };
            reader.onabort = function() {
                hideLoading();
                toast('⚠️ Pembacaan file dibatalkan.');
            };
            try {
                reader.readAsText(file);
            } catch (readError) {
                hideLoading();
                console.error('readAsText gagal:', readError);
                toast('❌ Tidak dapat membuka file: ' + (readError.message || 'format tidak didukung'));
            }
        });

        // ====== BERSIHKAN TEKS ======
        function bersihkanTeks(kata) {
            // Hapus penanda metadata sumber, tetapi pertahankan teks Latin,
            // transliterasi, singkatan, dan nama kitab/orang.
            return String(kata || '')
                        .replace(/PageV\d+P\d+/gi, ' ')
                        .replace(/ms\d+/gi, ' ')
                        .replace(/[@|#~\\]/g, ' ')
                        .replace(/\b(?:OpenITI|Shamela|JK\d+|QR|QB|QE)\b/gi, ' ')
                        .replace(/\s+/g, ' ')
                        .trim();
        }

        // ====== DETEKSI FORMAT UNIVERSAL ======
        // Mendeteksi pola sumber, bukan mengunci aplikasi pada satu nama kitab.
        function analisisFormatKitab(teks) {
            const t = String(teks || '');
            const numbered = (t.match(/^#\s*\d+/gm) || []).length;
            // Hilangkan harakat hanya untuk pengenalan pola, bukan dari teks sumber.
            const patternText = t.replace(/[\u064B-\u065F\u0670]/g, '');
            // Sebagian kitab hadis (termasuk Riyadhus Shalihin) memakai nomor-bab
            // dan nomor-hadis tanpa tanda pagar: "1- باب ..." / "1- وعن ...".
            const arabicNumberedHadis = (patternText.match(/^[ \t]*[0-9٠-٩]+\s*[-–]\s*(?=(?:و?عن|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر))/gm) || []).length;
            const arabicNumberedBab = (patternText.match(/^[ \t]*(?:[0-9٠-٩]+\s*[-–]\s*)?-?\s*باب(?=[\s:،]|$)/gm) || []).length;
            const hasArabicNumberedHadis = arabicNumberedHadis >= 3;
            const openiti = (t.match(/^#{3,}\s*\|{1,3}/gm) || []).length;
            const markdown = (t.match(/^#{1,6}\s+[^#\n].{0,180}$/gm) || []).length;
            const shamela = (t.match(/^@(?!QB@|QE@)[A-Z]{2,}[@ ]/gm) || []).length;
            const arabicNarration = /(?:حدثنا|أخبرنا|حدثني|أخبرني|عن رسول الله|قال رسول الله)/.test(t);
            const arabicText = (t.match(/[\u0600-\u06FF]/g) || []).length;
            const isHadith = (numbered >= 3 && (arabicNarration || numbered >= 20)) || arabicNumberedHadis >= 3;
            let format = 'Teks umum / belum dikenal';
            if (openiti) format = 'OpenITI / Shamela (heading bertingkat)';
            else if (shamela) format = 'Shamela (penanda metadata)';
            else if (markdown) format = 'Markdown';
            else if (hasArabicNumberedHadis || arabicNumberedBab) format = 'Teks Arab bernomor (Bab/Hadis)';
            else if (arabicText) format = 'Teks Arab biasa';
            const heading = openiti ? 'OpenITI ### | / ### ||' : markdown ? 'Markdown # sampai ######' : shamela ? 'Penanda metadata' : (hasArabicNumberedHadis || arabicNumberedBab) ? 'Nomor-bab dan nomor-hadis Arab' : 'judul/pola teks';
            const confidence = (openiti || shamela || (markdown >= 2) || numbered >= 20 || hasArabicNumberedHadis || arabicNumberedBab >= 2) ? 'tinggi' : (arabicText ? 'sedang' : 'rendah');
            return { format, heading, confidence, numberedRecords: Math.max(numbered, arabicNumberedHadis), headingMarkers: openiti + markdown + arabicNumberedBab, isHadith };
        }

        // ====== PARSER UNIVERSAL DENGAN PEMOTONGAN SEGMEN ======
        function prosesTeks(text) {
            text = String(text || '').replace(/#META#.*$/gm, '');
            text = text.replace(/@QB@/g, '').replace(/@QE@/g, '');

            kitabFormatInfo = analisisFormatKitab(text);
            const hasNumberedHadis = kitabFormatInfo.isHadith;
            const hasOpenITIHeadings = /^#{3,}\s*\|{1,3}/m.test(text);
            const hasAlUmmMarkers = /^~~/m.test(text) || /^#\s*\|/m.test(text);
            const normalizedForNumbering = text.replace(/[\u064B-\u065F\u0670]/g, '');
            const hasArabicNumberedHadis = /^[ \t]*[0-9٠-٩]+\s*[-–]\s*(?=(?:و?عن|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر))/m.test(normalizedForNumbering);
            // Nomor hadis baru dipakai sebagai penentu mode jika pola penomorannya cukup kuat.
            kitabMode = hasNumberedHadis ? 'hadis' : 'fiqih';

            const lines = text.split('\n');
            let parsedSections = [];
            let currentBab = 'Tanpa Bab';
            let currentHadis = [];
            let currentHadisNumber = '';
            let hadisCounter = 0;
            let pageCounter = 0;
            let currentPage = null;
            let currentSection = null;
            let pendingSubBab = '';

            function buatBagian(judul, depth = 1) {
                currentBab = judul || 'Tanpa Bab';
                currentSection = { namaBab: currentBab, hadisList: [], depth: Math.max(1, Math.min(6, Number(depth) || 1)), jenis: klasifikasiJudulKitab(currentBab), isRealHeading: !!judul && String(judul).trim() !== 'Tanpa Bab' };
                parsedSections.push(currentSection);
            }

            function klasifikasiJudulKitab(judul) {
                const x = String(judul || '').trim();
                if (/^(كتاب|كِتَاب|kitab)\b/i.test(x)) return 'kitab';
                if (/^(باب|بَاب|bab)\b/i.test(x)) return 'bab';
                if (/^(فصل|فَصْل|fasal)\b/i.test(x)) return 'fasal';
                if (/^(فرع|فَرْع)\b/i.test(x)) return 'far';
                if (/^(مقدمة|المقدمة)/.test(x)) return 'muqaddimah';
                return 'bagian';
            }

            function pastikanBagian() {
                if (!currentSection) buatBagian(currentBab);
            }

            function flushHadis() {
                if (currentHadis.length === 0) return;
                pastikanBagian();
                // Pada kitab yang sudah memberi nomor hadis sendiri, paragraf pembuka
                // (ayat/uraian sebelum hadis pertama) tidak diberi nomor hadis palsu.
                const nomor = currentHadisNumber || (hasArabicNumberedHadis ? '' : String(++hadisCounter));
                const teksGabung = currentHadis.join(' ').replace(/\s+/g, ' ').trim();
                if (!teksGabung) {
                    currentHadis = [];
                    currentHadisNumber = '';
                    return;
                }

                if (kitabMode === 'hadis') {
                    const judulBabUntukBlok = pendingSubBab;
                    pendingSubBab = '';
                    if (teksGabung.length > FORCE_SEGMENT_SIZE) {
                        pecahSegmen(teksGabung, FORCE_SEGMENT_SIZE).forEach((seg, idx) => {
                            currentSection.hadisList.push({ nomor: nomor ? (nomor + '.' + (idx + 1)) : '', teks: seg, halaman: null, judulBab: idx === 0 ? judulBabUntukBlok : '' });
                        });
                    } else {
                        currentSection.hadisList.push({ nomor, teks: teksGabung, halaman: null, judulBab: judulBabUntukBlok });
                    }
                } else {
                    pecahSegmen(teksGabung, FORCE_SEGMENT_SIZE).forEach((seg, idx) => {
                        currentSection.hadisList.push({ nomor: nomor + '.' + (idx + 1), teks: seg, halaman: currentPage });
                    });
                }
                currentHadis = [];
                currentHadisNumber = '';
            }

            function judulOpenITI(line) {
                // Contoh: ### | ( كتاب الطهارة ), ### || ( 1 باب ... ), ### | فصل
                let m = line.match(/^#{3,}\s*\|{1,3}\s*(.*?)\s*$/);
                if (!m) return null;
                let title = (m[1] || '').trim();
                title = title.replace(/^\(+\s*/, '').replace(/\s*\)+$/, '');
                title = bersihkanTeks(title).replace(/\s+/g, ' ').trim();
                return title;
            }

            for (let i = 0; i < lines.length; i++) {
                let rawLine = lines[i];
                let line = rawLine.trim();
                if (!line || line.startsWith('#META#')) continue;

                // Pada file OpenITI Shahih Bukhari, baris ini adalah judul
                // dokumen + penanda halaman, bukan isi hadis atau nama bab.
                // Jika dimasukkan sebagai teks, parser salah menjadikannya
                // nama kelompok dan judul bab pertama tertimpa.
                if (hasOpenITIHeadings && kitabMode === 'hadis' && !currentSection && !currentHadis.length &&
                    /^#\s*(?:صحيح البخاري|الجامع الصحيح)(?=\s|$)/.test(line) && /PageV\d+P\d+/i.test(line)) {
                    continue;
                }

                // Hentikan parsing sebelum daftar isi di bagian akhir dokumen.
                const markerAkhir = line.replace(/[\u064B-\u065F\u0670]/g, '').trim();
                if (/^(?:فهرس الموضوعات|فهرس الأبواب|الفهرس|قائمة المحتويات)$/.test(markerAkhir)) break;

                // Heading bab Arab umum: mendukung "1- باب ...", "- باب ...",
                // serta hasil ekstraksi PDF yang memisahkan nomor dan tanda hubung.
                // Pemeriksaan ini harus lebih dahulu daripada deteksi nomor hadis.
                const babMatch = line.replace(/[\u064B-\u065F\u0670]/g, '').match(/^(?:(?:[0-9٠-٩]+)\s*[-–]\s*)?-?\s*(باب)(?=[\s:،]|$)\s*(.*)$/i);
                if (babMatch) {
                    flushHadis();
                    pendingSubBab = '';
                    const judulBab = ('باب ' + (babMatch[2] || '')).replace(/\s+/g, ' ').trim();
                    buatBagian(judulBab || 'باب');
                    continue;
                }

                // Nomor hadis Arab tanpa pagar, misalnya "1- وعن ..." atau
                // "69- الثامن : عن ...". Sambungan baris berikutnya tetap
                // dimasukkan ke hadis yang sama sampai nomor/heading berikutnya.
                const numberedHadisMatch = line.replace(/[\u064B-\u065F\u0670]/g, '').match(/^([0-9٠-٩]+)\s*[-–]\s*(?=(?:و?عن|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر))/);
                if (numberedHadisMatch && kitabMode === 'hadis') {
                    flushHadis();
                    currentHadisNumber = numberedHadisMatch[1].replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
                    currentHadis = [line.replace(/^([0-9٠-٩]+)\s*[-–]\s*/, '')];
                    continue;
                }

                let pageMatch = rawLine.match(/PageV\d+P(\d+)/i);
                if (pageMatch) {
                    pageCounter++;
                    currentPage = pageCounter;
                }
                // Hapus penanda halaman dan metadata inline sebelum teks masuk ke pembaca.
                line = line.replace(/PageV\d+P\d+/gi, ' ').replace(/ms\d+/gi, ' ').trim();
                if (!line) continue;

                const openTitle = judulOpenITI(line);
                if (openTitle !== null) {
                    if (kitabMode === 'hadis') {
                        const depthMatch = line.match(/^#{3,}\s*(\|+)/);
                        const depth = depthMatch ? depthMatch[1].length : 1;
                        if (depth <= 1 && !currentSection && currentHadis.length) {
                            // Judul file Bukhari berada sebelum heading pertama.
                            // Jadikan judul itu kelompok pertama dan heading
                            // "باب بدء الوحي" sebagai judul bab di dalamnya.
                            const prefaceTitle = currentHadis.join(' ').replace(/\s+/g, ' ').trim();
                            currentHadis = [];
                            currentHadisNumber = '';
                            buatBagian(prefaceTitle && prefaceTitle.length <= 120 ? prefaceTitle : openTitle);
                            pendingSubBab = openTitle;
                        } else {
                            flushHadis();
                            if (depth <= 1) {
                                pendingSubBab = '';
                                if (openTitle) buatBagian(openTitle);
                            } else if (openTitle) {
                                pendingSubBab = openTitle;
                                if (!currentSection) buatBagian('Tanpa Bab');
                            }
                        }
                    } else {
                        // Simpan tingkat heading sumber. Tampilan daftar isi dapat
                        // membentuk hierarki tanpa mengubah file sumber.
                        flushHadis();
                        const depthMatch = line.match(/^#{3,}\s*(\|+)/);
                        const depth = depthMatch ? depthMatch[1].length : 1;
                        if (openTitle) buatBagian(openTitle, depth);
                    }
                    continue;
                }

                // Format Shamela/OpenITI untuk kitab hadis: judul kitab berulang
                // dan penilaian Al-Albani memakai awalan #, tetapi bukan bab.
                // Simpan penilaian bersama hadis terakhir agar tidak memutus hadis.
                if (kitabMode === 'hadis' && /^#\s*/.test(line)) {
                    const hashContent = line.replace(/^#+\s*/, '').trim();
                    const normalizedHash = hashContent.replace(/[\u064B-\u065F\u0670]/g, '');
                    if (/^\(?سنن\s+الترمذي\)?$/.test(normalizedHash)) continue;
                    if (/^(?:تحقيق\s+الألباني|صحيح|حسن|ضعيف|موضوع|إرواء الغليل|التعليق الرغيب|ابن ماجة|انظر ما قبله)/.test(normalizedHash)) {
                        if (hashContent && currentHadis.length) currentHadis.push(hashContent);
                        continue;
                    }
                }

                // رقم الحديث ذو # له أولوية على اكتشاف عنوان Markdown؛
                // وإلا فإن السطر # 1 ... يُفسَّر خطأً كعنوان قسم.
                if (kitabMode === 'hadis' && /^#\s*\d+/.test(line)) {
                    flushHadis();
                    const m = line.match(/^#\s*(\d+)/);
                    currentHadisNumber = m ? m[1] : '';
                    currentHadis = [line.replace(/^#\s*\d+\s*/, '')];
                    continue;
                }

                // Markdown heading umum (mis. # كتاب, ## باب, ### فصل).
                // Hanya dipakai bila sumber bukan OpenITI, agar baris isi OpenITI
                // yang diawali # tidak salah dianggap sebagai judul.
                if (!hasOpenITIHeadings && /^#{1,6}\s+/.test(line)) {
                    const hm = line.match(/^(#{1,6})\s+(.*)$/);
                    const titleCandidate = (hm && hm[2] || '').trim();
                    // Jangan menganggap baris isi Arab sebagai judul bab hanya
                    // karena diawali karakter #. Untuk kitab umum/fiqih, heading
                    // Markdown harus jelas berupa penanda struktur kitab/bab/fasal.
                    const isStructuralTitle = /^(?:كتاب|كِتَاب|باب|بَاب|فصل|فَصْل|فرع|فَرْع|مقدمة|المقدمة|kitab|bab|fasal)\b/i.test(titleCandidate);
                    if (titleCandidate && titleCandidate.length <= 180 && /[\u0600-\u06FF]/.test(titleCandidate) && (kitabMode === 'hadis' || isStructuralTitle)) {
                        flushHadis();
                        buatBagian(bersihkanTeks(titleCandidate), hm[1].length);
                        continue;
                    }
                }

                if (kitabMode === 'fiqih') {
                    if (line.startsWith('~~')) {
                        let clean = line.replace(/^~~+/, '').trim()
                            .replace(/[@|#~\\]/g, ' ').replace(/\s+/g, ' ').trim();
                        if (clean && /[\u0600-\u06FF]/.test(clean)) currentHadis.push(clean);
                        continue;
                    }
                    if (line.startsWith('#')) {
                        // Baris # pada file OpenITI adalah paragraf isi; hanya ### | yang heading.
                        let clean = line.replace(/^#+\s*/, '').trim()
                            .replace(/[@|#~\\]/g, ' ').replace(/\s+/g, ' ').trim();
                        if (clean && /[\u0600-\u06FF]/.test(clean)) currentHadis.push(clean);
                        continue;
                    }
                    // File OpenITI umumnya memakai # dan ~~ untuk isi.
                    let clean = line.replace(/[@|#~\\]/g, ' ').replace(/\s+/g, ' ').trim();
                    if (clean && /[\u0600-\u06FF]/.test(clean)) currentHadis.push(clean);
                    continue;
                }

                // Mode hadis: heading ### lama maupun heading OpenITI sudah ditangani di atas.
                if (!hasOpenITIHeadings && line.startsWith('###')) {
                    flushHadis();
                    let cleanBab = bersihkanTeks(line.replace(/^###\s*/, ''));
                    if (cleanBab) buatBagian(cleanBab);
                    continue;
                }

                // Heading Arab satu tingkat pada sumber hadis non-OpenITI.
                if (!hasOpenITIHeadings && (/^#+\s*(كتاب|باب|فصل)/.test(line) ||
                    (/^#+\s+/.test(line) && line.length < 100 && /[\u0600-\u06FF]/.test(line) && !/^#\s*\d+/.test(line)))) {
                    flushHadis();
                    let cleanBab = bersihkanTeks(line.replace(/^#+\s*/, ''));
                    if (cleanBab) buatBagian(cleanBab);
                    continue;
                }

                // Sambungan teks hadis (termasuk baris ~~ pada korpus Bukhari).
                let clean = line.replace(/^~~+/, '').replace(/^#+\s*/, '')
                    .replace(/[@|#~\\]/g, ' ').replace(/\s+/g, ' ').trim();
                if (clean && /[\u0600-\u06FF]/.test(clean)) currentHadis.push(clean);
            }
            flushHadis();

            parsedData = parsedSections.filter(section => section.namaBab && (section.hadisList.length > 0 || section.namaBab !== 'Tanpa Bab'));
            if (!parsedData.length) {
                parsedData = [{ namaBab: 'Tanpa Bab', hadisList: [] }];
            }

            hideLoading();
            // Alur universal: setelah kitab dipilih, selalu masuk ke daftar isi.
            // Pengguna memilih sendiri apakah melanjutkan bacaan terakhir atau mencari bab.
            isMelanjutkan = false;
            tampilkanDaftarIsi();
        }

        // Pemotongan berbasis jumlah karakter dengan penyesuaian ke tanda baca terdekat.
        // Size tetap menjadi ambang minimum (mis. 250 atau 1000 karakter), lalu
        // pemotongan digeser ke tanda baca pertama setelah ambang agar kalimat utuh.
        function pecahSegmen(teks, size = FORCE_SEGMENT_SIZE) {
            if (!teks) return [];
            const sumber = String(teks).replace(/\s+/g, ' ').trim();
            if (!sumber) return [];
            if (sumber.length <= size) return [sumber];

            const hasil = [];
            let sisa = sumber;
            // Tanda akhir kalimat, pemisah klausa, kutip/kurung penutup,
            // asterisk, dan tanda pisah. Titik dua/koma juga dianggap batas.
            const tandaBatas = /[\p{P}\p{S}]/gu;

            while (sisa.length > size) {
                let potong = -1;
                tandaBatas.lastIndex = size;
                const m = tandaBatas.exec(sisa);
                if (m) {
                    // Potong tepat setelah tanda baca pertama yang muncul setelah ambang.
                    potong = m.index + m[0].length;
                }

                // Jika tidak ada tanda baca berikutnya, cari spasi sesudah ambang
                // agar kata tidak terbelah. Batas keras hanya sebagai pengaman.
                if (potong < 0) {
                    const batasPengaman = Math.min(sisa.length, Math.max(size + 500, Math.floor(size * 1.5)));
                    const spasi = sisa.indexOf(' ', size);
                    if (spasi > 0 && spasi <= batasPengaman) potong = spasi;
                    else if (spasi > 0) potong = sisa.lastIndexOf(' ', batasPengaman);
                    else potong = sisa.length;
                }

                const bagian = sisa.slice(0, potong).trim();
                if (bagian) hasil.push(bagian);
                sisa = sisa.slice(potong).trim();
                if (!bagian) break;
            }
            if (sisa) hasil.push(sisa);
            return hasil;
        }

        async function prosesSatuTerjemahan(index, teks, cacheKey) {
            queueTranslation(index, teks, cacheKey);
        }

        // ====== TERJEMAHAN (PILIH MESIN) ======
        function cacheSave(changedKey = null) {
            if (changedKey) cachePendingWrites.add(changedKey);
            if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
            cacheSaveTimer = setTimeout(() => {
                let keys = Object.keys(cacheTerjemahan);
                if (keys.length > CACHE_MAX_ITEMS) {
                    keys.slice(0, keys.length - CACHE_MAX_ITEMS).forEach(k => delete cacheTerjemahan[k]);
                }
                try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); }
                catch (e) {
                    // localStorage hanya salinan cepat; cache utama tetap disimpan di IndexedDB.
                    try { localStorage.setItem(CACHE_KEY, JSON.stringify({})); } catch(_) {}
                }
                const pending = Array.from(cachePendingWrites);
                cachePendingWrites.clear();
                simpanCacheKeIndexedDB(pending);
            }, 250);
        }

        // Simpan segera ketika aplikasi ditutup/ditinggalkan, bukan menunggu timer.
        window.addEventListener('pagehide', () => {
            if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
            const pending = Array.from(cachePendingWrites);
            cachePendingWrites.clear();
            try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); } catch (_) {}
            if (pending.length) simpanCacheKeIndexedDB(pending);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                if (cacheSaveTimer) clearTimeout(cacheSaveTimer);
                const pending = Array.from(cachePendingWrites);
                cachePendingWrites.clear();
                try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); } catch (_) {}
                if (pending.length) simpanCacheKeIndexedDB(pending);
            }

            // Android/Chrome otomatis melepas Screen Wake Lock ketika tab
            // tidak terlihat. Saat pengguna kembali ke halaman baca, minta
            // kunci layar lagi selama TTS masih berjalan.
            if (document.visibilityState === 'visible' && isAutoPlaying && !isPaused) {
                requestWakeLock();
            }
        });

        // Bersihkan hanya karakter asterisk yang dimaksud pengguna.
        // Jangan menghapus karakter Unicode lain atau tanda baca yang mungkin bagian dari kata/teks.
        function bersihkanSimbolTerjemahan(teks) {
            return String(teks ?? "")
                // Petik pembuka/terbalik dan petik tipografis diseragamkan ke bentuk standar.
                .replace(/[\u201C\u201D\u201E\u201F\u00AB\u00BB\u2039\u203A\u301D\u301E\u301F\uFF02]/g, '"')
                .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035\uFF07]/g, "'")
                // Tanda grave/backtick ASCII juga diseragamkan menjadi petik biasa.
                .replace(/`/g, "'")
                .replace(/\*/g, "")
                .replace(/&ast;|&#0*42;|&#x0*2a;/gi, "")
                // Kurung siku dari hasil mesin terjemah diubah menjadi kurung biasa
                // agar tidak dibaca TTS sebagai tanda kurung siku.
                .replace(/\[/g, "(")
                .replace(/\]/g, ")")
                .replace(/[ \t]{2,}/g, " ")
                .replace(/\s+([,.;:!?])/g, "$1")
                .trim();
        }

        async function terjemahkanAPI(teks, cacheKey, retry = 2) {
            if (!teks) return "";
            // PENTING: queue memakai deklarasi fungsi lokal ini, bukan window.terjemahkanAPI.
            // Arahkan ke pipeline saringan konteks/kamus v10.27 agar tidak bypass ke MT mentah.
            if (typeof window.terjemahkanAPI === 'function' && window.terjemahkanAPI !== terjemahkanAPI) {
                return await window.terjemahkanAPI(teks, cacheKey);
            }
            if (cacheTerjemahan[cacheKey]) {
                const cachedClean = bersihkanSimbolTerjemahan(cacheTerjemahan[cacheKey]);
                if (cachedClean !== cacheTerjemahan[cacheKey]) {
                    cacheTerjemahan[cacheKey] = cachedClean;
                    cacheSave();
                }
                return cachedClean;
            }

            try {
                let mesinPilihan = localStorage.getItem('pilihan_mesin') || 'google';
                let tr = "";

                if (mesinPilihan === 'mymemory') {
                    const url = API_MYMEMORY + encodeURIComponent(teks) + "&langpair=ar|id&de=" + encodeURIComponent(MY_EMAIL);
                    const res = await fetch(url);
                    const data = await res.json();
                    if (data.responseStatus === 403 || data.responseStatus === 429 || (data.responseData && /QUERY LENGTH LIMIT|MYMEMORY WARNING/i.test(data.responseData.translatedText || ''))) {
                        throw new Error("LIMIT");
                    }
                    tr = (data.responseData && data.responseData.translatedText) || "";
                    tr = tr.replace(/&#39;/g, "'").replace(/&quot;/g, '"');
                    if (!tr) throw new Error("EMPTY");

                } else if (mesinPilihan === 'microsoft') {
                    const res = await fetch(API_MICROSOFT, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify([teks])
                    });
                    if (res.status === 429 || res.status === 403) throw new Error("LIMIT");
                    if (!res.ok) throw new Error("HTTP_" + res.status);
                    const data = await res.json();
                    if (!data || !data[0] || !data[0].translations || !data[0].translations[0]) throw new Error("FORMAT");
                    tr = data[0].translations[0].text || "";
                    if (!tr) throw new Error("EMPTY");

                } else {
                    const url = API_GOOGLE + encodeURIComponent(teks);
                    const res = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/json' } });
                    if (res.status === 429 || res.status === 403) throw new Error("LIMIT");
                    if (!res.ok) throw new Error("HTTP_" + res.status);
                    const data = await res.json();
                    if (!data || !Array.isArray(data) || !Array.isArray(data[0])) throw new Error("FORMAT");
                    tr = data[0].map(seg => (Array.isArray(seg) && seg[0]) ? seg[0] : '').join('').trim();
                    tr = tr.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
                    if (!tr) throw new Error("EMPTY");
                }

                tr = bersihkanSimbolTerjemahan(tr);
                cacheTerjemahan[cacheKey] = tr;
                cacheSave(cacheKey);
                return tr;
            } catch (e) {
                if (retry > 0) {
                    await new Promise(r => setTimeout(r, 1200));
                    return terjemahkanAPI(teks, cacheKey, retry - 1);
                }
                return "__ERROR__" + (e.message || "GAGAL");
            }
        }

        // ====== PENCARIAN ======
        function cariHadis() {
            let q = document.getElementById('searchHadis').value.trim();
            if (!q) return alert("Masukkan kata kunci / nomor!");
            let hasil = [];
            for (let i = 0; i < parsedData.length; i++) {
                let bab = parsedData[i];
                for (let j = 0; j < bab.hadisList.length; j++) {
                    let h = bab.hadisList[j];
                    if (kitabMode === 'hadis' && h.nomor === q) {
                        alert(`Hadis nomor ${q} ditemukan di Bab: ${bab.namaBab}`);
                        bukaBab(i, false); return;
                    }
                    if (kitabMode === 'fiqih' && h.teks.includes(q)) {
                        hasil.push({ bab: bab.namaBab, indexBab: i, indexHadis: j, teks: h.teks });
                        if (hasil.length >= 20) break;
                    }
                }
                if (kitabMode === 'hadis' && hasil.length) break;
                if (hasil.length >= 20) break;
            }
            if (kitabMode === 'hadis') { alert(`Hadis nomor ${q} tidak ditemukan.`); return; }
            if (hasil.length === 0) { alert(`Kata "${q}" tidak ditemukan.`); return; }

            let list = document.getElementById('tocList');
            list.innerHTML = `<button class="back-btn" style="margin-bottom:10px;" onclick="tampilkanDaftarIsi()">⬅ Kembali ke Daftar Bab</button>
                              <h3 style="margin-bottom:10px;">Hasil pencarian "${q}" (${hasil.length})</h3>`;
            hasil.forEach(h => {
                let btn = document.createElement('button');
                btn.className = 'bab-btn';
                btn.style.textAlign = 'left';
                btn.innerHTML = `<span style="font-size:12px; color:var(--primary);">${h.bab}</span>
                                 <span style="direction:rtl; font-family:'Traditional Arabic',serif; font-size:16px; text-align:right; width:100%;">${h.teks.substring(0,150)}...</span>`;
                btn.onclick = () => { bukaBab(h.indexBab, false).then(() => {
                    setTimeout(() => {
                        let el = document.getElementById(`hadis-block-${h.indexHadis}`);
                        if (el) { el.scrollIntoView({behavior:'smooth', block:'center'}); el.classList.add('active-reading'); }
                    }, 400);
                });};
                list.appendChild(btn);
            });
        }

        // ====== DAFTAR ISI ======
        async function tampilkanDaftarIsi() {
            showActivityNotice('Sedang membuka daftar bab dan memulihkan posisi bacaan...', 0);
            const tocList = document.getElementById('tocList');
            tocList.innerHTML = "";
            if (parsedData.length === 0) { hideActivityNotice(); alert("Tidak ada bab terdeteksi."); return; }

            document.getElementById('screenHome').style.display = 'none';
            document.getElementById('tocSection').style.display = 'block';
            document.getElementById('output').style.display = 'none';
            document.getElementById('babHeader').style.display = 'none';
            document.getElementById('status').innerText = "Pilih bab/bagian:";
            simpanStatusNavigasi();

            let infoEl = document.getElementById('modeInfo');
            const modeLabel = kitabMode === 'fiqih' ? 'Kitab umum/fiqih' : 'Kitab hadis';
            infoEl.innerHTML = `📚 Mode: <b>${modeLabel}</b> — Format terdeteksi: <b>${kitabFormatInfo.format}</b> (${kitabFormatInfo.confidence}). Struktur sumber: ${kitabFormatInfo.heading}.`;
            document.getElementById('searchLabel').innerText = kitabMode === 'fiqih' ? '🔍 Cari Kata Arab/Indonesia:' : '🔍 Cari Nomor Hadis:';
            document.getElementById('searchHadis').placeholder = kitabMode === 'fiqih' ? 'Contoh: الوضوء' : 'Contoh: 108';

            document.getElementById('kitabTitle').innerText = (kitabMode === 'hadis' ? "Daftar Kitab (" : "Daftar Bab/Bagian (") + parsedData.length + ")";
            document.getElementById('translateAllBox').style.display = 'block';

            const resumePanel = document.getElementById('lastReadPanel');
            if (resumePanel) {
                resumePanel.innerHTML = '';
                resumePanel.style.display = 'none';
                if (currentKitabId) {
                    const meta = await dbGet(DB_STORE_META, currentKitabId);
                    const pos = meta && meta.pos;
                    if (pos && Number.isInteger(Number(pos.bab)) && Number(pos.bab) >= 0 && Number(pos.bab) < parsedData.length) {
                        const babName = parsedData[Number(pos.bab)].namaBab || `Bagian ${Number(pos.bab)+1}`;
                        const info = document.createElement('div');
                        info.className = 'last-read-info';
                        info.textContent = `Terakhir dibaca: ${babName} • Segmen ${Number(pos.hadis || 0) + 1}`;
                        const resume = document.createElement('button');
                        resume.className = 'btn-resume';
                        resume.textContent = '▶ Lanjutkan dari Bacaan Terakhir';
                        resume.onclick = () => bukaBab(Number(pos.bab), false, Number(pos.hadis || 0), true);
                        const choose = document.createElement('div');
                        choose.className = 'last-read-hint';
                        choose.textContent = 'Atau cari dan pilih bab/segmen pada daftar isi di bawah.';
                        resumePanel.append(info, resume, choose);
                        resumePanel.style.display = 'block';
                    }
                }
            }

            for (let i = 0; i < parsedData.length; i++) {
                let bab = parsedData[i].namaBab;
                let jml = parsedData[i].hadisList.length;
                let cacheKey = "judul_" + bab;
                if (kitabMode === 'hadis') {
                    // Judul bab tersimpan pada blok hadis pertama setiap bab.
                    // Daftar bab dibuat saat kelompok kitab dibuka agar 100 kitab
                    // tidak sekaligus membanjiri DOM pada HP.
                    const daftarBab = [];
                    (parsedData[i].hadisList || []).forEach((h, idx) => {
                        if (h.judulBab && h.judulBab.trim()) {
                            daftarBab.push({ judul: h.judulBab.trim(), mulai: idx, nomor: h.nomor });
                        }
                    });

                    const group = document.createElement('div');
                    group.className = 'kitab-toc-group';
                    const btn = document.createElement('button');
                    btn.className = 'bab-btn kitab-group-btn';
                    btn.style.textAlign = 'right';
                    const labelTerjemah = cacheTerjemahan[cacheKey] || '';
                    btn.innerHTML = `<span class="bab-ar">${bab}</span>
                        <span class="bab-id" id="bab-trans-${i}">${labelTerjemah}</span>
                        <span class="info-hadis">${daftarBab.length ? daftarBab.length + ' bab • ' : ''}${jml} hadis <span class="kitab-expand-mark">＋</span></span>`;
                    const childBox = document.createElement('div');
                    childBox.className = 'kitab-chapter-list';
                    childBox.style.display = 'none';
                    btn.onclick = () => {
                        const buka = childBox.style.display === 'none';
                        // Buat tombol bab hanya saat kitab dipilih. Ini penting
                        // karena Shahih Bukhari memiliki hampir 4.000 judul bab.
                        if (buka && childBox.dataset.rendered !== '1') {
                            if (daftarBab.length) {
                                daftarBab.forEach((ch, chapterNo) => {
                                    const chapterBtn = document.createElement('button');
                                    chapterBtn.className = 'bab-btn kitab-chapter-btn';
                                    chapterBtn.style.textAlign = 'right';
                                    chapterBtn.innerHTML = `<span class="bab-ar">${chapterNo + 1}. ${ch.judul}</span><span class="info-hadis">Mulai hadis ${ch.nomor || ''}</span>`;
                                    chapterBtn.onclick = (ev) => {
                                        ev.stopPropagation();
                                        bukaBab(i, false, ch.mulai);
                                    };
                                    childBox.appendChild(chapterBtn);
                                });
                            } else {
                                const openAll = document.createElement('button');
                                openAll.className = 'bab-btn kitab-chapter-btn';
                                openAll.textContent = 'Buka seluruh bagian ini';
                                openAll.onclick = () => bukaBab(i, false, 0);
                                childBox.appendChild(openAll);
                            }
                            childBox.dataset.rendered = '1';
                        }
                        // Tutup daftar kitab lain agar DOM tetap ringan.
                        tocList.querySelectorAll('.kitab-chapter-list').forEach(el => { if (el !== childBox) el.style.display = 'none'; });
                        tocList.querySelectorAll('.kitab-expand-mark').forEach(el => { if (el !== btn.querySelector('.kitab-expand-mark')) el.textContent = '＋'; });
                        childBox.style.display = buka ? 'block' : 'none';
                        const mark = btn.querySelector('.kitab-expand-mark');
                        if (mark) mark.textContent = buka ? '－' : '＋';
                    };
                    group.appendChild(btn);
                    group.appendChild(childBox);
                    tocList.appendChild(group);
                    if (!/[\u0600-\u06FF]/.test(bab)) document.getElementById(`bab-trans-${i}`).innerText = bab;
                } else {
                    const btn = document.createElement('button');
                    btn.className = 'bab-btn';
                    const tingkat = Math.max(1, Number(parsedData[i].depth) || 1);
                    btn.style.marginInlineStart = `${Math.min(tingkat - 1, 5) * 14}px`;
                    if (jml === 0) {
                        btn.disabled = true;
                        btn.style.opacity = '0.78';
                        btn.style.cursor = 'default';
                    }
                    btn.innerHTML = `<span class="bab-ar">${bab}</span>
                                     <span class="bab-id" id="bab-trans-${i}"></span>
                                     <span class="info-hadis">${jml === 0 ? 'Bagian utama' : jml+' segmen'}</span>`;
                    if (jml > 0) btn.onclick = () => bukaBab(i, false);
                    tocList.appendChild(btn);
                    if (cacheTerjemahan[cacheKey]) document.getElementById(`bab-trans-${i}`).innerText = cacheTerjemahan[cacheKey];
                    else if (!/[\u0600-\u06FF]/.test(bab)) document.getElementById(`bab-trans-${i}`).innerText = bab;
                }
            }
            hideActivityNotice();
        }

        async function terjemahkanSemuaJudul() {
            if (!confirm("Menerjemahkan semua judul bab sekaligus akan menghabiskan kuota lebih banyak. Lanjutkan?")) return;
            let total = parsedData.length;
            showLoading("Menerjemahkan judul...", `Memproses ${total} judul bab.`, `0 / ${total}`);
            
            for (let i = 0; i < parsedData.length; i++) {
                let bab = parsedData[i].namaBab;
                let el = document.getElementById(`bab-trans-${i}`);
                if (!el || el.innerText !== "") continue;
                
                if (/[\u0600-\u06FF]/.test(bab)) {
                    let hasil = await terjemahkanAPI(bab, "judul_" + bab);
                    if (el) {
                        if (hasil.startsWith("__ERROR__")) { el.innerText = "⚠️ Gagal"; el.style.color = "#dc3545"; }
                        else el.innerText = hasil;
                    }
                    await new Promise(r => setTimeout(r, 400));
                }
                updateLoadingProgress(`${i+1} / ${total}`);
            }
            hideLoading();
            toast("✅ Selesai menerjemahkan judul");
        }

        // Setelah halaman baru dibuka, arahkan sorotan ke hasil terjemahan pertama
        // yang benar-benar siap: judul kelompok kitab, judul bab, atau tombol Bacakan.
        // Hanya sekali per halaman agar tidak mengganggu guliran/pilihan pengguna.
        function fokusTerjemahanPertama(jenis, index = null) {
            if (pageTranslationFocusDone || isUserScrolling || isAutoPlaying || currentBabIndex < 0) return;
            let target = null;
            if (jenis === 'kitab') {
                const header = document.getElementById('babHeader');
                const judul = document.getElementById('headerId');
                if (header && header.style.display !== 'none' && judul && judul.textContent.trim() && !/[\u0600-\u06FF]/.test(judul.textContent)) target = header;
            } else if (jenis === 'bab') {
                const terjemahan = document.getElementById(`subheading-trans-${index}`);
                if (terjemahan && terjemahan.textContent.trim() && !/[\u0600-\u06FF]/.test(terjemahan.textContent)) target = terjemahan.parentElement;
            } else if (jenis === 'blok') {
                const blok = document.getElementById(`hadis-block-${index}`);
                const terjemahan = document.getElementById(`trans-${index}`);
                if (blok && terjemahan && terjemahan.textContent.trim() && !/Menunggu antrean|Menerjemahkan|Sedang diterjemahkan|Gagal|Coba Lagi/i.test(terjemahan.textContent)) {
                    target = blok.querySelector('.btn-baca');
                }
            }
            if (!target) return;
            pageTranslationFocusDone = true;
            document.querySelectorAll('.active-reading-heading').forEach(el => el.classList.remove('active-reading-heading'));
            document.querySelectorAll('.btn-baca.active-translation-ready').forEach(el => el.classList.remove('active-translation-ready'));
            if (jenis === 'blok') target.classList.add('active-translation-ready');
            else target.classList.add('active-reading-heading');
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }

        // Terjemahkan otomatis seluruh halaman aktif serta satu halaman sebelum/sesudahnya.
        // Dengan demikian halaman berikutnya sudah memiliki cache sebelum pengguna membukanya,
        // dan hasil tiga halaman tetap tersedia ketika aplikasi ditinggalkan.
        function ambilBlokHalaman(index) {
            const data = parsedData[index];
            if (!data || !Array.isArray(data.hadisList)) return [];
            const cleanTitle = String(data.namaBab || '').replace(/[\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();
            return data.hadisList.filter(h => {
                const cleanBlock = String(h.teks || '').replace(/[\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();
                return cleanBlock !== cleanTitle && cleanBlock !== '';
            });
        }

        async function prefetchTigaHalaman(indexBab) {
            const token = ++pagePrefetchToken;
            isPagePrefetching = true;
            translationQueue = [];
            // Halaman aktif didahulukan, lalu judul struktur yang segera ditemui,
            // kemudian halaman sesudahnya dan sebelumnya.
            const urutan = [indexBab, indexBab + 1, indexBab - 1]
                .filter((n, i, a) => n >= 0 && n < parsedData.length && a.indexOf(n) === i);
            const pekerjaanBlok = urutan.flatMap(pageIndex =>
                ambilBlokHalaman(pageIndex).map((item, blockIndex) => ({ type: 'block', pageIndex, item, blockIndex }))
            );

            // Siapkan terjemahan nama kelompok kitab dan judul bab berikutnya
            // sebelum pembaca/TTS mencapai judul tersebut. Jumlah dibatasi agar
            // kitab besar (misalnya Shahih Bukhari) tidak membanjiri kuota.
            const pekerjaanJudul = [];
            const judulTerjadwal = new Set();
            const tambahJudul = (pageIndex, teks, blockIndex = null) => {
                const judul = String(teks || '').trim();
                if (!judul || !/[\u0600-\u06FF]/.test(judul)) return;
                const key = 'judul_' + judul;
                if (judulTerjadwal.has(key) || cacheTerjemahan[key]) return;
                judulTerjadwal.add(key);
                pekerjaanJudul.push({ type: 'title', pageIndex, blockIndex, item: { teks: judul }, cacheKey: key });
            };

            // Nama kelompok kitab aktif dan kelompok berikutnya.
            [indexBab, indexBab + 1].forEach(pageIndex => {
                const data = parsedData[pageIndex];
                if (!data) return;
                tambahJudul(pageIndex, data.namaBab);
            });

            // Bab-bab di bawah kelompok aktif dan kelompok berikutnya.
            // Ambil beberapa judul terdekat saja; sisanya disiapkan pada
            // kunjungan/prefetch berikutnya sehingga antrean hadis tetap lancar.
            [indexBab, indexBab + 1].forEach((pageIndex, urutanHalaman) => {
                const data = parsedData[pageIndex];
                if (!data || !Array.isArray(data.hadisList)) return;
                const batas = urutanHalaman === 0 ? 12 : 5;
                let jumlah = 0;
                const mulai = 0;
                for (let i = mulai; i < data.hadisList.length && jumlah < batas; i++) {
                    const judulBab = data.hadisList[i] && data.hadisList[i].judulBab;
                    if (judulBab && String(judulBab).trim()) {
                        tambahJudul(pageIndex, judulBab, pageIndex === indexBab ? i : null);
                        jumlah++;
                    }
                }
            });

            // Empat blok aktif pertama tetap mendapat prioritas tertinggi.
            const blokAktif = pekerjaanBlok.filter(job => job.pageIndex === indexBab);
            const blokLain = pekerjaanBlok.filter(job => job.pageIndex !== indexBab);
            const pekerjaan = [
                ...pekerjaanJudul.slice(0, 4),
                ...blokAktif.slice(0, 4),
                ...pekerjaanJudul.slice(4),
                ...blokAktif.slice(4),
                ...blokLain
            ];
            const total = pekerjaan.length;
            let selesai = 0;
            showActivityNotice(`Menyiapkan terjemahan halaman dan judul kitab/bab berikutnya (0/${total})...`, 0);
            try {
                for (const job of pekerjaan) {
                    if (token !== pagePrefetchToken) break;
                    const key = job.type === 'title' ? job.cacheKey :
                        (typeof window.kitabTranslationCacheKeyForPage === 'function'
                            ? window.kitabTranslationCacheKeyForPage(job.pageIndex, job.blockIndex, job.item.teks)
                            : (job.pageIndex === currentBabIndex && typeof window.kitabTranslationCacheKey === 'function'
                                ? window.kitabTranslationCacheKey(job.blockIndex, job.item.teks)
                                : buatCacheKeyTerjemahan(job.pageIndex, job.blockIndex, job.item.teks)));
                    if (!cacheTerjemahan[key]) {
                        if (job.type === 'title' && judulPrefetchInFlight.has(key)) {
                            selesai++;
                            continue;
                        }
                        if (job.type === 'title') judulPrefetchInFlight.add(key);
                        let hasil;
                        try {
                            hasil = await terjemahkanAPI(job.item.teks, key);
                        } finally {
                            if (job.type === 'title') judulPrefetchInFlight.delete(key);
                        }
                        if (!hasil.startsWith('__ERROR__') && job.type === 'title') {
                            // Perbarui judul yang sedang tampil tanpa mengubah
                            // isi hadis maupun jalur penerjemahan hadis.
                            if (job.pageIndex === currentBabIndex && job.blockIndex !== null) {
                                const el = document.getElementById(`subheading-trans-${job.blockIndex}`);
                                if (el) el.textContent = hasil;
                            }
                            if (job.pageIndex === currentBabIndex && parsedData[job.pageIndex]?.namaBab === job.item.teks) {
                                const headerId = document.getElementById('headerId');
                                if (headerId && document.getElementById('babHeader')?.style.display !== 'none') {
                                    headerId.textContent = hasil;
                                    fokusTerjemahanPertama('kitab');
                                }
                            } else if (job.pageIndex === currentBabIndex && job.blockIndex !== null) {
                                fokusTerjemahanPertama('bab', job.blockIndex);
                            }
                            const tocTitle = document.getElementById(`bab-trans-${job.pageIndex}`);
                            if (tocTitle) tocTitle.textContent = hasil;
                        }
                    } else if (job.type === 'title') {
                        const hasilCache = cacheTerjemahan[key];
                        if (job.pageIndex === currentBabIndex && job.blockIndex !== null) {
                            const el = document.getElementById(`subheading-trans-${job.blockIndex}`);
                            if (el) el.textContent = hasilCache;
                            fokusTerjemahanPertama('bab', job.blockIndex);
                        } else if (job.pageIndex === currentBabIndex && parsedData[job.pageIndex]?.namaBab === job.item.teks) {
                            const headerId = document.getElementById('headerId');
                            if (headerId && document.getElementById('babHeader')?.style.display !== 'none') {
                                headerId.textContent = hasilCache;
                                fokusTerjemahanPertama('kitab');
                            }
                        }
                        const tocTitle = document.getElementById(`bab-trans-${job.pageIndex}`);
                        if (tocTitle) tocTitle.textContent = hasilCache;
                    }
                    selesai++;
                    if (job.type === 'block' && job.pageIndex === currentBabIndex) {
                        const el = document.getElementById(`trans-${job.blockIndex}`);
                        if (el && cacheTerjemahan[key]) {
                            el.classList.remove('error');
                            el.innerText = cacheTerjemahan[key];
                            fokusTerjemahanPertama('blok', job.blockIndex);
                        }
                    }
                    if (selesai % 3 === 0 || selesai === total) {
                        showActivityNotice(`Menyiapkan terjemahan halaman dan judul kitab/bab berikutnya (${selesai}/${total})...`, total ? selesai / total : 1);
                    }
                }
            } catch (err) {
                console.warn('Prefetch halaman dan judul terhenti:', err);
            } finally {
                if (token === pagePrefetchToken) {
                    isPagePrefetching = false;
                    if (!isUserScrolling) scheduleVisibleTranslations();
                    if (!isProcessingQueue && translationQueue.length === 0) hideActivityNotice();
                }
            }
        }

        // ====== BUKA BAB ======
        async function bukaBab(indexBab, isAutoPlayNext = false, targetHadis = null, autoReadAfterOpen = false) {
            if (indexBab < 0 || indexBab >= parsedData.length) return;
            showActivityNotice('Sedang membuka bab dan menyiapkan halaman bacaan...', 0);
            if (!parsedData[indexBab].hadisList || parsedData[indexBab].hadisList.length === 0) return;
            if (!isAutoPlayNext) hentikanBacaan();
            pagePrefetchToken++;
            isPagePrefetching = false;
            currentBabIndex = indexBab;
            pageTranslationFocusDone = false;
            ttsBabHeadingTerakhir = '';
            localStorage.setItem('kitab_last_bab', indexBab);
            
            if (targetHadis === null) {
                localStorage.setItem('kitab_last_hadis', 0);
            }

            if (currentKitabId) {
                (async () => {
                    let rec = await dbGet(DB_STORE_META, currentKitabId);
                    if (rec) {
                        rec.pos = { bab: indexBab, hadis: targetHadis !== null ? targetHadis : 0 };
                        rec.lastSeen = Date.now();
                        await dbPut(DB_STORE_META, rec);
                    }
                })();
            }

            document.getElementById('screenHome').style.display = 'none';
            document.getElementById('tocSection').style.display = 'none';
            document.getElementById('output').style.display = 'block';
            simpanStatusNavigasi();

            const swipeArea = document.getElementById('swipeArea');
            const voiceSection = document.getElementById('voiceSection');
            const babData = parsedData[indexBab];

            let header = document.getElementById('babHeader');
            // Header bab hanya ditampilkan bila sumber memang memiliki struktur bab.
            // Pada kitab hadis, nama kelompok teratas kadang terbentuk dari teks
            // pembuka/isnad, bukan judul bab. Deteksi bab dari judul sub-bab asli.
            // Pada kitab umum/fiqih, bagian bernama "Tanpa Bab" tidak ditampilkan.
            const adaJudulBabAsli = kitabMode === 'hadis'
                ? ((babData.isRealHeading === true && /^باب(?:\s|$)/.test(String(babData.namaBab || '').trim()))
                    || (babData.hadisList || []).some(item => item.judulBab && item.judulBab.trim()))
                : (babData.isRealHeading === true && babData.namaBab && babData.namaBab !== 'Tanpa Bab');
            header.style.display = adaJudulBabAsli ? 'flex' : 'none';
            // Tempatkan header bab tepat menempel di bawah header nama kitab.
            // Ukur tinggi aktual agar tidak ada celah pada berbagai ukuran layar.
            const kitabHeaderAktif = document.getElementById('globalKitabHeader');
            const tinggiHeaderKitab = kitabHeaderAktif && getComputedStyle(kitabHeaderAktif).display !== 'none'
                ? kitabHeaderAktif.getBoundingClientRect().height : 0;
            header.style.top = tinggiHeaderKitab + 'px';
            // Karena header bab fixed tepat di bawah header kitab,
            // sisihkan ruang sesuai tinggi aktualnya agar awal hadis tidak tertutup.
            const sesuaikanRuangHeaderBab = () => {
                swipeArea.style.paddingTop = header.style.display !== 'none'
                    ? (header.offsetHeight + 8) + 'px' : '';
            };
            sesuaikanRuangHeaderBab();
            if (adaJudulBabAsli) {
                document.getElementById('headerAr').innerText = babData.namaBab;
                document.getElementById('headerId').innerText = "Memuat terjemahan...";

                if (/[\u0600-\u06FF]/.test(babData.namaBab)) {
                    const cachedTitle = cacheTerjemahan["judul_" + babData.namaBab];
                    document.getElementById('headerId').innerText = cachedTitle && !/[\u0600-\u06FF]/.test(cachedTitle)
                        ? cachedTitle : 'Memuat terjemahan...';
                    terjemahkanAPI(babData.namaBab, "judul_" + babData.namaBab).then(res => {
                        if (!res.startsWith("__ERROR__") && currentBabIndex === indexBab) {
                            // Jangan munculkan kembali header bila pengguna berpindah
                            // ke bagian yang tidak mempunyai judul bab.
                            if (header.style.display !== 'none') {
                                document.getElementById('headerId').innerText = res;
                                sesuaikanRuangHeaderBab();
                                fokusTerjemahanPertama('kitab');
                            }
                        }
                    });
                } else {
                    document.getElementById('headerId').innerText = babData.namaBab;
                }
            }

            swipeArea.innerHTML = "";
            window.scrollTo(0, 0);

            // Pengaturan bacaan kini berada di halaman utama; panel pembaca tidak lagi memakan ruang.
            voiceSection.innerHTML = '';
            populateVoiceList();
            const voiceEl = document.getElementById('voiceSelect');
            const speedEl = document.getElementById('speedSelect');
            const fontEl = document.getElementById('fontSizeSelect');
            const mesinEl = document.getElementById('mesinSelect');
            if (voiceEl && localStorage.getItem('pilihan_suara')) voiceEl.value = localStorage.getItem('pilihan_suara');
            if (speedEl && localStorage.getItem('pilihan_kecepatan')) speedEl.value = localStorage.getItem('pilihan_kecepatan');
            if (fontEl && localStorage.getItem('font_size')) fontEl.value = localStorage.getItem('font_size');
            if (mesinEl && localStorage.getItem('pilihan_mesin')) mesinEl.value = localStorage.getItem('pilihan_mesin');
            terapkanFontSize();

            let blocks = babData.hadisList;

            blocks = blocks.filter(h => {
                let cleanBlock = h.teks.replace(/[\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();
                let cleanTitle = babData.namaBab.replace(/[\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();
                return cleanBlock !== cleanTitle && cleanBlock !== '';
            });

            currentBabDataBlocks = blocks;

            if (lazyObserver) lazyObserver.disconnect();
            
            translationQueue = [];

            for (let i = 0; i < blocks.length; i++) {
                let h = blocks[i];
                if (kitabMode === 'hadis' && h.judulBab) {
                    const subHeading = document.createElement('div');
                    subHeading.className = 'reader-subheading';
                    const subHeadingAr = document.createElement('div');
                    subHeadingAr.textContent = h.judulBab;
                    subHeading.appendChild(subHeadingAr);
                    const subHeadingId = document.createElement('div');
                    subHeadingId.className = 'reader-subheading-id';
                    subHeadingId.id = `subheading-trans-${i}`;
                    const cachedSubTitle = cacheTerjemahan['judul_' + h.judulBab];
                    subHeadingId.textContent = cachedSubTitle && !/[\u0600-\u06FF]/.test(cachedSubTitle)
                        ? cachedSubTitle : '';
                    subHeading.appendChild(subHeadingId);
                    swipeArea.appendChild(subHeading);
                    // Terjemahan judul subbab diminta saat TTS mencapai judulnya,
                    // bukan sekaligus untuk seluruh halaman. Ini menghindari
                    // lonjakan permintaan dan menjaga antrean terjemahan hadis.
                }
                let nomorLabel = '';
                if (kitabMode === 'hadis') nomorLabel = `<span class="hadis-number">[Hadis No. ${h.nomor}]</span>`;
                else nomorLabel = `<span class="hadis-number">[Segmen ${h.nomor}]</span>`;

                const div = document.createElement('div');
                div.className = "hadis-block";
                div.id = `hadis-block-${i}`;
                div.setAttribute('data-index', i);
                div.innerHTML = `${nomorLabel}
                    <div class="arabic">${h.teks}</div>
                    <button class="btn-baca" onclick="bacakanMulaiDari(${i})">🔊 Bacakan</button>
                    <div class="translation" id="trans-${i}"><i>Menunggu antrean terjemahan...</i></div>`;
                swipeArea.appendChild(div);
                
                if (lazyObserver) lazyObserver.observe(div);
            }

            // Pulihkan posisi hanya jika pengguna secara eksplisit memilih target.
            // Jangan memaksa viewer ke tengah saat terjemahan masih menunggu;
            // pengguna tetap bebas menggulir halaman ke atas dan ke bawah.
            let lastHadis = targetHadis !== null ? targetHadis : 0;
            if (targetHadis !== null && lastHadis > 0 && lastHadis < blocks.length) {
                setTimeout(() => {
                    let el = document.getElementById(`hadis-block-${lastHadis}`);
                    if (el) el.scrollIntoView({behavior:'auto', block:'start'});
                }, 250);
            }

            // Isi antrean hanya dari dua layar pertama setelah posisi bacaan siap.
            // Bila ada scroll, handler global menunda pengisian sampai 3 detik idle.
            setTimeout(() => {
                if (currentBabIndex !== indexBab) return;
                // Mulai terjemahan otomatis tanpa menunggu hadis disentuh/dibuka satu per satu.
                // Seluruh halaman aktif + satu halaman sebelum dan sesudahnya disiapkan di latar.
                if (!isUserScrolling) prefetchTigaHalaman(indexBab);

                // Tombol "Lanjutkan dari Bacaan Terakhir" juga memulai TTS otomatis.
                // TTS akan menunggu terjemahan target selesai, lalu menggulir ke panel
                // terjemahan dan mulai membacanya tanpa perlu menekan tombol Bacakan.
                if (autoReadAfterOpen) {
                    const mulaiDari = Math.max(0, Math.min(Number(targetHadis) || 0, blocks.length - 1));
                    setTimeout(() => {
                        if (currentBabIndex === indexBab) bacakanMulaiDari(mulaiDari);
                    }, 180);
                }
            }, 350);
        }

        // === FUNGSI BARU: UBAH MESIN PENERJEMAH & RESET ANTREAN ===
        function ubahMesinPenerjemah() {
            let mesinBaru = document.getElementById('mesinSelect').value;
            localStorage.setItem('pilihan_mesin', mesinBaru);
            
            translationQueue = [];
            
            document.querySelectorAll('.translation').forEach(el => {
                if (el.innerText.includes("Menerjemahkan") || el.innerText.includes("Gagal") || el.innerText.includes("Menunggu")) {
                    el.classList.remove('error');
                    el.innerHTML = "<i>Menunggu antrean terjemahan...</i>";
                }
            });

            toast(`🔄 Mesin penerjemah diganti ke ${mesinBaru.toUpperCase()}`);
            scheduleVisibleTranslations();
            
            if (isAutoPlaying) {
                window.speechSynthesis.cancel();
                setTimeout(() => bacakanOtomatis(currentPlayingIndex), 500);
            }
        }

        function populateVoiceList() {
            const voices = window.speechSynthesis.getVoices() || [];
            const isiSelect = (id, locale, key, labelDefault) => {
                const el = document.getElementById(id);
                if (!el) return;
                const saved = el.value || localStorage.getItem(key) || 'default';
                const cocok = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith(locale));
                el.innerHTML = `<option value="default">${labelDefault}</option>` +
                    cocok.map((v, idx) => {
                        const nama = String(v.name || `Suara ${idx+1}`);
                        const low = nama.toLowerCase();
                        const gender = /female|woman|zira|susan|samantha/.test(low) ? '👩 ' :
                                       /male|man|david|mark/.test(low) ? '👨 ' : '🔊 ';
                        return `<option value="${nama.replace(/&/g,'&amp;').replace(/"/g,'&quot;')}">${gender}${nama} (${v.lang})</option>`;
                    }).join('');
                if ([...el.options].some(o => o.value === saved)) el.value = saved;
            };
            isiSelect('voiceSelect', 'id', 'pilihan_suara', 'Default Indonesia');
            isiSelect('arabicVoiceSelect', 'ar', 'pilihan_suara_arab', 'Otomatis Arab');
            const pitch = document.getElementById('pitchSelect');
            if (pitch) pitch.value = localStorage.getItem('pilihan_pitch_tts') || '1';
            const arabicPitch = document.getElementById('arabicPitchSelect');
            if (arabicPitch) arabicPitch.value = localStorage.getItem('pilihan_pitch_arab_tts') || '0.7';
            const status = document.getElementById('ttsVoiceStatus');
            if (status) {
                const adaId = voices.some(v => v.lang && v.lang.toLowerCase().startsWith('id'));
                const adaAr = voices.some(v => v.lang && v.lang.toLowerCase().startsWith('ar'));
                status.textContent = `Suara terdeteksi: Indonesia ${adaId ? 'tersedia' : 'tidak ditemukan'}; Arab ${adaAr ? 'tersedia' : 'belum tersedia'}. Jika Arab belum tersedia, pasang data suara Arab pada mesin TTS Android.`;
            }
        }
        function simpanPilihanSuaraArab() {
            const el = document.getElementById('arabicVoiceSelect');
            if (el) localStorage.setItem('pilihan_suara_arab', el.value);
        }
        function simpanPitchTTS() {
            const el = document.getElementById('pitchSelect');
            if (el) localStorage.setItem('pilihan_pitch_tts', el.value);
        }
        function simpanPitchArabTTS() {
            const el = document.getElementById('arabicPitchSelect');
            if (el) localStorage.setItem('pilihan_pitch_arab_tts', el.value);
        }
        function suaraUntukBahasa(lang) {
            const voices = window.speechSynthesis.getVoices() || [];
            const isArab = String(lang).toLowerCase().startsWith('ar');
            const id = isArab ? 'arabicVoiceSelect' : 'voiceSelect';
            const saved = localStorage.getItem(isArab ? 'pilihan_suara_arab' : 'pilihan_suara');
            const select = document.getElementById(id);
            const pilihan = (select && select.value) || saved || 'default';
            if (pilihan !== 'default') {
                const exact = voices.find(v => v.name === pilihan && v.lang && v.lang.toLowerCase().startsWith(isArab ? 'ar' : 'id'));
                if (exact) return exact;
            }
            const cocok = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith(isArab ? 'ar' : 'id'));
            if (isArab) {
                const pria = cocok.find(v => /male|man|mascul|maged|naif|tarik|hassan|hamza|ar-di|ar-sa/i.test(String(v.name || '')));
                if (pria) return pria;
            }
            return cocok[0] || null;
        }
        function pitchTTS(lang = 'id-ID') {
            const isArab = String(lang).toLowerCase().startsWith('ar');
            const el = document.getElementById(isArab ? 'arabicPitchSelect' : 'pitchSelect');
            const saved = localStorage.getItem(isArab ? 'pilihan_pitch_arab_tts' : 'pilihan_pitch_tts');
            const fallback = isArab ? 0.7 : 1;
            const value = el ? parseFloat(el.value) : parseFloat(saved);
            return Number.isFinite(value) ? value : fallback;
        }
        function pecahBahasaTTS(teks) {
            const s = String(teks || '');
            const pola = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+(?:[\u064B-\u065F\u0670\u06D6-\u06ED\s،؛؟ـ]*[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+)*/g;
            const mentah = []; let terakhir = 0, m;
            while ((m = pola.exec(s)) !== null) {
                if (m.index > terakhir) mentah.push({teks:s.slice(terakhir,m.index), lang:'id-ID'});
                mentah.push({teks:m[0], lang:'ar'});
                terakhir = m.index + m[0].length;
            }
            if (terakhir < s.length) mentah.push({teks:s.slice(terakhir), lang:'id-ID'});
            // Jangan kirim utterance yang hanya berisi spasi/tanda baca ke Android.
            // Tempelkan pemisah tersebut ke segmen terdekat agar antrean lebih ringkas.
            const hasil = [];
            for (const bagian of mentah) {
                if (!bagian.teks.trim() || /^[\s\p{P}\p{S}]+$/u.test(bagian.teks)) {
                    if (hasil.length) hasil[hasil.length - 1].teks += bagian.teks;
                    else if (mentah.length > 1) {
                        const berikut = mentah[mentah.indexOf(bagian) + 1];
                        if (berikut) berikut.teks = bagian.teks + berikut.teks;
                    }
                    continue;
                }
                const terakhirHasil = hasil[hasil.length - 1];
                if (terakhirHasil && terakhirHasil.lang === bagian.lang) terakhirHasil.teks += bagian.teks;
                else hasil.push({...bagian});
            }
            return hasil.filter(x => x.teks.trim());
        }

        if ('speechSynthesis' in window) {
            window.speechSynthesis.onvoiceschanged = () => {
                if (document.getElementById('settingsPanel')?.style.display !== 'none') populateVoiceList();
            };
        }

        function toggleSettingsPanel() {
            let panel = document.getElementById('settingsPanel');
            if (panel.style.display === 'none') {
                panel.style.display = 'block';
                populateVoiceList();
            } else {
                panel.style.display = 'none';
            }
        }

        async function ulangiTerjemah(i, cacheKey) {
            let blocks = document.querySelectorAll('.hadis-block');
            let el = document.getElementById(`trans-${i}`);
            if (!el) return;
            let arabicText = blocks[i].querySelector('.arabic').innerText;
            delete cacheTerjemahan[cacheKey];
            el.classList.remove('error'); el.innerText = "Sedang diterjemahkan...";
            
            queueTranslation(i, arabicText, cacheKey);
        }

        function terapkanFontSize() {
            let size = document.getElementById('fontSizeSelect').value;
            localStorage.setItem('font_size', size);
            document.querySelectorAll('.arabic').forEach(el => el.style.fontSize = size + 'px');
        }

        // ====== NAVIGASI LAYAR ======
        function tombolKembali() {
            translationSessionId++;
            let pesan = isAutoPlaying ? "Bacaan sedang berjalan. Hentikan dan kembali?" : "Kembali ke Daftar Isi?";
            if (confirm(pesan)) { hentikanBacaan(); navigasiMundur(); }
        }
        
        function tombolMenuUtama() {
            translationSessionId++;
            if (confirm("Kembali ke Menu Utama? (Posisi baca tersimpan)")) kembaliKeAwal();
        }

        function kembaliKeDaftarIsi() {
            translationSessionId++;
            if (isAutoPlaying) hentikanBacaan();
            navigasiMundur();
            if (lazyObserver) lazyObserver.disconnect();
        }

        function kembaliKeAwal() {
            parsedData = []; 
            currentBabIndex = -1; 
            currentKitabId = null;
            isAutoPlaying = false;
            hentikanBacaan();
            translationQueue = [];

            document.getElementById('screenHome').style.display = 'block';
            document.getElementById('tocSection').style.display = 'none';
            document.getElementById('output').style.display = 'none';
            document.getElementById('babHeader').style.display = 'none';
            document.getElementById('fileInput').value = "";
            document.getElementById('status').innerText = "";
            
            updateGlobalKitabHeader('');
            
            if (lazyObserver) lazyObserver.disconnect();
            renderKitabList();
            cekKuotaStorage();
            simpanStatusNavigasi();
        }

        // === FUNGSI BARU: UPDATE HEADER KITAB AKTIF ===
        function updateGlobalKitabHeader(namaKitab) {
            let el = document.getElementById('globalKitabHeader');
            if (!el) return;
            
            if (namaKitab && namaKitab.trim() !== "") {
                el.innerText = namaKitab;
                el.style.display = 'block';
                el.title = namaKitab;
            } else {
                el.innerText = '';
                el.style.display = 'none';
            }
        }

        // Navigasi halaman/bab hanya melalui tombol bawah; gestur geser dinonaktifkan.
        function pindahHalaman(arah) {
            if (document.getElementById('output')?.style.display !== 'block') return;
            const tujuan = currentBabIndex + (arah < 0 ? -1 : 1);
            if (tujuan < 0 || tujuan >= parsedData.length) return;
            if (isAutoPlaying) hentikanBacaan();
            bukaBab(tujuan, false, 0, true);
        }

        // ====== KAMUS KOREKSI PELAFALAN TTS (tersimpan di perangkat) ======
        const TTS_DICT_STORAGE_KEY = 'kitab_tts_pronunciation_dictionary_v1';
        let ttsPronunciationRules = [];
        try {
            const savedTtsRules = JSON.parse(localStorage.getItem(TTS_DICT_STORAGE_KEY) || '[]');
            if (Array.isArray(savedTtsRules)) {
                // Migrasi otomatis aturan versi lama: latin -> find. Data kamus lama tidak dibuang.
                ttsPronunciationRules = savedTtsRules.filter(x => x && (x.find || x.latin) && x.speak)
                    .map(x => ({find:String(x.find || x.latin).trim(), speak:String(x.speak).trim()}));
                localStorage.setItem(TTS_DICT_STORAGE_KEY, JSON.stringify(ttsPronunciationRules));
            }
        } catch (_) { ttsPronunciationRules = []; }

        const TTS_LETTER_CHOICES = [
            ['ا','A','A','Aa'], ['ب','B','B'], ['ت','T','T'], ['ث','Ts','Th'],
            ['ج','J','Dj'], ['ح','H','Hh'], ['خ','Kh'], ['د','D','D'], ['ذ','Dz','Dh'],
            ['ر','R','R'], ['ز','Z','Z'], ['س','S','S'], ['ش','Sy','Sh'],
            ['ص','Sh','S','Ṣ'], ['ض','Dh','D','Ḍ'], ['ط','Th','T','Ṭ'], ['ظ','Zh','Z','Ẓ'],
            ['ع',"'",'A'], ['غ','Gh'], ['ف','F','F'], ['ق','Q','K'], ['ك','K'],
            ['ل','L'], ['م','M'], ['ن','N'], ['ه','H'], ['و','W','U','Wu'], ['ي','Y','I','Yi'],
            ['ء',"'",'A'], ['ة','H','T'], ['ى','A','Aa']
        ];
        function renderPapanHurufTTS() {
            const box = document.getElementById('ttsLetterGroups'); if (!box) return;
            box.innerHTML = TTS_LETTER_CHOICES.map(([arab,...opts]) =>
                `<div class="tts-letter-group"><strong>${arab}</strong>${opts.map(opt => `<button type="button" onclick="masukkanPilihanHurufTTS('${escapeHtmlTTS(opt)}')" title="Masukkan ${escapeHtmlTTS(opt)}">${escapeHtmlTTS(opt)}</button>`).join('')}</div>`
            ).join('');
        }
        function renderKamusTTS() {
            const box = document.getElementById('ttsRulesPicker'); if (!box) return;
            if (!ttsPronunciationRules.length) { box.innerHTML = '<p style="font-size:12px;opacity:.7">Belum ada aturan pelafalan tersimpan.</p>'; return; }
            box.innerHTML = `<div class="tts-rules-picker-head"><b>Pilih aturan yang ingin diedit</b><span>${ttsPronunciationRules.length} aturan</span></div>` +
                ttsPronunciationRules.map((r,i) => `<div class="tts-dict-row"><button type="button" class="tts-rule-select" onclick="editAturanTTS(${i})"><b>${escapeHtmlTTS(r.find)}</b><small>Dibaca: ${escapeHtmlTTS(r.speak)}</small></button><button type="button" class="tts-rule-delete" onclick="hapusAturanTTS(${i})" aria-label="Hapus aturan">Hapus</button></div>`).join('');
        }
        function toggleDaftarAturanTTS() {
            const box = document.getElementById('ttsRulesPicker'); if (!box) return;
            const buka = box.hidden;
            if (buka) renderKamusTTS();
            box.hidden = !buka;
            const btn = document.getElementById('ttsShowRulesBtn');
            if (btn) btn.textContent = buka ? 'Tutup daftar aturan' : '✏️ Edit aturan yang sudah ada';
            if (buka) box.scrollIntoView({behavior:'smooth', block:'nearest'});
        }
        function escapeHtmlTTS(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
        function bukaPapanHurufTTS() {
            const panel = document.getElementById('ttsLetterPanel');
            if (panel) panel.hidden = false;
        }
        function tutupPapanHurufTTS() {
            const panel = document.getElementById('ttsLetterPanel');
            if (panel) panel.hidden = true;
        }
        function masukkanPilihanHurufTTS(teks) {
            const input = document.getElementById('ttsSpeakInput'); if (!input) return;
            const a = input.selectionStart ?? input.value.length, b = input.selectionEnd ?? input.value.length;
            input.value = input.value.slice(0,a) + teks + input.value.slice(b);
            input.focus(); input.setSelectionRange(a+teks.length,a+teks.length);
        }
        function aturEditorPelafalanTTS(membesar) {
            const input = document.getElementById('ttsSpeakInput');
            if (input) input.classList.toggle('expanded', !!membesar);
        }
        function pasangKontrolEditorTTS() {
            const input = document.getElementById('ttsSpeakInput');
            if (!input || input.dataset.controlsReady) return;
            input.dataset.controlsReady = '1';
            input.addEventListener('focus', () => { aturEditorPelafalanTTS(true); bukaPapanHurufTTS(); });
            input.addEventListener('keydown', e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault(); tutupPapanHurufTTS(); aturEditorPelafalanTTS(false); input.blur();
                }
            });
            input.addEventListener('blur', () => {
                // Beri kesempatan tombol padanan dipilih tanpa menutup papan.
                setTimeout(() => { if (!document.activeElement || document.activeElement.id !== 'ttsSpeakInput') tutupPapanHurufTTS(); }, 180);
            });
        }
        function simpanAturanTTS() {
            const find = document.getElementById('ttsFindInput').value.trim();
            const speak = document.getElementById('ttsSpeakInput').value.trim();
            const status = document.getElementById('ttsDictStatus');
            if (!find || !speak) { status.textContent = 'Isi teks yang salah dibaca dan ejaan penggantinya.'; return; }
            const editIndex = Number(document.getElementById('ttsFindInput').dataset.editIndex);
            const duplicate = ttsPronunciationRules.findIndex((r,i) => r.find.toLocaleLowerCase() === find.toLocaleLowerCase() && i !== editIndex);
            if (duplicate >= 0) { status.textContent = 'Teks tersebut sudah ada. Silakan edit aturan yang terdaftar.'; return; }
            const item = {find, speak};
            if (Number.isInteger(editIndex) && editIndex >= 0 && editIndex < ttsPronunciationRules.length) ttsPronunciationRules[editIndex] = item;
            else ttsPronunciationRules.push(item);
            ttsPronunciationRules.sort((a,b) => b.find.length - a.find.length);
            localStorage.setItem(TTS_DICT_STORAGE_KEY, JSON.stringify(ttsPronunciationRules));
            kosongkanFormTTS(); renderKamusTTS(); status.textContent = 'Aturan pelafalan tersimpan di perangkat ini.';
        }
        function editAturanTTS(i) {
            const r = ttsPronunciationRules[i]; if (!r) return;
            document.getElementById('ttsFindInput').value = r.find;
            document.getElementById('ttsFindInput').dataset.editIndex = String(i);
            document.getElementById('ttsSpeakInput').value = r.speak;
            aturEditorPelafalanTTS(false);
            tutupPapanHurufTTS();
            const picker = document.getElementById('ttsRulesPicker');
            if (picker) picker.hidden = true;
            const pickerBtn = document.getElementById('ttsShowRulesBtn');
            if (pickerBtn) pickerBtn.textContent = '✏️ Edit aturan yang sudah ada';
            document.getElementById('ttsDictStatus').textContent = 'Aturan dipilih. Ubah kolom di atas, lalu tekan Simpan aturan.';
            document.getElementById('ttsFindInput').scrollIntoView({behavior:'smooth',block:'center'});
        }
        function hapusAturanTTS(i) {
            if (!confirm('Hapus aturan pelafalan ini?')) return;
            ttsPronunciationRules.splice(i,1); localStorage.setItem(TTS_DICT_STORAGE_KEY, JSON.stringify(ttsPronunciationRules));
            renderKamusTTS(); document.getElementById('ttsDictStatus').textContent = 'Aturan dihapus.';
        }
        function kosongkanFormTTS() {
            ['ttsFindInput','ttsSpeakInput'].forEach(id => { const e=document.getElementById(id); if(e){e.value='';delete e.dataset.editIndex;} });
            tutupPapanHurufTTS(); aturEditorPelafalanTTS(false);
        }
        function cobaSuaraAturanTTS() {
            const teks = document.getElementById('ttsSpeakInput').value.trim();
            if (!teks) { document.getElementById('ttsDictStatus').textContent = 'Isi dulu ejaan yang ingin dicoba.'; return; }
            if (!('speechSynthesis' in window)) { document.getElementById('ttsDictStatus').textContent = 'Fitur suara tidak tersedia pada browser ini.'; return; }
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(teks); u.lang = 'id-ID';
            const speed = document.getElementById('speedSelect'); u.rate = speed ? (parseFloat(speed.value)||0.9) : 0.9;
            if (typeof terapkanSuara === 'function') terapkanSuara(u);
            window.speechSynthesis.speak(u);
        }
        function eksporKamusTTS() {
            const blob = new Blob([JSON.stringify(ttsPronunciationRules, null, 2)], {type:'application/json'});
            const url = URL.createObjectURL(blob); const a = document.createElement('a');
            a.href = url; a.download = 'kamus-koreksi-pelafalan-tts.json'; a.click(); URL.revokeObjectURL(url);
            document.getElementById('ttsDictStatus').textContent = 'Kamus TTS diekspor.';
        }
        function imporKamusTTS(event) {
            const file = event.target.files && event.target.files[0]; if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const data = JSON.parse(reader.result);
                    if (!Array.isArray(data) || data.some(x => !x || typeof (x.find || x.latin) !== 'string' || typeof x.speak !== 'string' || !(x.find || x.latin).trim() || !x.speak.trim())) throw new Error('Format tidak sesuai');
                    const merged = [...ttsPronunciationRules];
                    data.forEach(raw => { const item={find:String(raw.find || raw.latin).trim(),speak:raw.speak.trim()}; const i=merged.findIndex(x=>x.find.toLocaleLowerCase()===item.find.toLocaleLowerCase()); if(i>=0) merged[i]=item; else merged.push(item); });
                    ttsPronunciationRules = merged.sort((a,b)=>b.find.length-a.find.length);
                    localStorage.setItem(TTS_DICT_STORAGE_KEY, JSON.stringify(ttsPronunciationRules)); renderKamusTTS();
                    document.getElementById('ttsDictStatus').textContent = data.length + ' aturan berhasil digabungkan ke kamus.';
                } catch(e) { document.getElementById('ttsDictStatus').textContent = 'File kamus tidak valid.'; }
                event.target.value='';
            }; reader.readAsText(file);
        }
        function terapkanKamusPelafalanTTS(teks) {
            let hasil = String(teks ?? '');
            // Frasa panjang diproses lebih dahulu; hanya salinan untuk mesin suara yang diubah.
            for (const r of [...ttsPronunciationRules].sort((a,b) => b.find.length-a.find.length)) {
                const escaped = r.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                hasil = hasil.replace(new RegExp('(^|[^\\p{L}\\p{N}])(' + escaped + ')(?=$|[^\\p{L}\\p{N}])','giu'), (m, before) => before + r.speak);
            }
            return hasil;
        }
        document.addEventListener('DOMContentLoaded', () => { renderKamusTTS(); renderPapanHurufTTS(); pasangKontrolEditorTTS(); });

        // ====== TTS & AUDIO PLAYER CONTROL ======
        // Gulir bertahap: satu potongan kira-kira 7 baris selesai dibaca, baru layar bergeser.
        let ttsScrollGeneration = 0;
        let ttsManualScrollUntil = 0;
        let ttsCurrentPlayback = null;
        let ttsScrollListenersReady = false;

        function siapkanDeteksiGulirManualTTS() {
            if (ttsScrollListenersReady) return;
            ttsScrollListenersReady = true;
            const tandaiManual = () => { ttsManualScrollUntil = Date.now() + 4500; };
            window.addEventListener('wheel', tandaiManual, {passive:true});
            window.addEventListener('touchstart', tandaiManual, {passive:true});
            window.addEventListener('touchmove', tandaiManual, {passive:true});
            window.addEventListener('keydown', e => {
                if (['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key)) tandaiManual();
            });
        }

        function gulirKeAwalTerjemahanTTS(block) {
            if (!block) return;
            const terjemahan = block.querySelector('.translation');
            if (!terjemahan) { block.scrollIntoView({behavior:'smooth', block:'start'}); return; }
            // Sisakan ruang di atas terjemahan agar akhir teks Arab masih tampak sebagai penanda.
            const r = terjemahan.getBoundingClientRect();
            const y = window.pageYOffset + r.top - 165;
            window.scrollTo({top:Math.max(0,y), behavior:'smooth'});
        }

        // TTS mengirim satu kalimat/paragraf utuh sampai tanda titik, tanya, atau seru.
        // Pemisahan berdasarkan baris tetap dihormati; tidak lagi memotong kalimat setiap 7 baris.
        function pecahTeksTTSPerKalimat(teks) {
            const sumber = String(teks || '').replace(/\r/g, '').trim();
            if (!sumber) return [];
            const hasil = [];
            // Pisahkan pada akhir kalimat. Angka setelah titik tidak dipisah agar "No. 1" tetap utuh.
            const paragraf = sumber.split(/\n\s*\n/);
            for (const p of paragraf) {
                const bagian = p.trim().split(/(?<=[.!?…])\s+(?!\d)/).map(x => x.trim()).filter(Boolean);
                hasil.push(...bagian);
            }
            return hasil;
        }

        function jumlahBarisKalimatTTS(teks, elemen) {
            const lebar = Math.max(180, (elemen?.clientWidth || window.innerWidth || 360) - 38);
            let font = '15px sans-serif';
            if (elemen) { const cs = getComputedStyle(elemen); font = `${cs.fontSize} ${cs.fontFamily}`; }
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (ctx) ctx.font = font;
            let baris = 1, pakai = 0;
            for (const kata of String(teks || '').split(/\s+/)) {
                const w = ctx ? ctx.measureText(kata + ' ').width : kata.length * 8;
                if (pakai && pakai + w > lebar) { baris++; pakai = 0; }
                pakai += w;
            }
            return baris;
        }

        function gulirTujuhBarisTTS(elemen) {
            if (!elemen || Date.now() < ttsManualScrollUntil) return;
            const cs = getComputedStyle(elemen);
            let line = parseFloat(cs.lineHeight);
            if (!Number.isFinite(line)) line = (parseFloat(cs.fontSize) || 15) * 1.6;
            window.scrollBy({top:line * 7, behavior:'smooth'});
        }

        function bacakanPotonganTTS(potongan, posisi, elemen, generation, selesai) {
            if (generation !== ttsScrollGeneration || !isAutoPlaying || isPaused) return;
            if (posisi >= potongan.length) { selesai(); return; }
            const teksPotongan = String(potongan[posisi] || '');
            const runs = pecahBahasaTTS(terapkanKamusPelafalanTTS(teksPotongan));
            const state = { potongan, posisi, elemen, generation, teks: teksPotongan,
                charIndex: 0, boundaryAt: Date.now(), startedAt: Date.now(),
                rate: parseFloat(document.getElementById('speedSelect').value) || 0.9,
                runs, runIndex: 0 };
            ttsCurrentPlayback = state;
            if (!runs.length) {
                setTimeout(() => bacakanPotonganTTS(potongan, posisi + 1, elemen, generation, selesai), 0);
                return;
            }

            // Masukkan seluruh pergantian bahasa ke antrean mesin TTS sekaligus.
            // Ini menghindari menunggu event onend JavaScript sebelum run berikutnya
            // dikirim, sehingga jeda pergantian Indonesia-Arab bisa lebih singkat.
            let offsetKarakter = 0;
            let sudahSelesai = false;
            const lanjutKePotonganBerikutnya = () => {
                if (sudahSelesai) return;
                sudahSelesai = true;
                if (generation !== ttsScrollGeneration || !isAutoPlaying || isPaused) return;
                if (ttsCurrentPlayback === state) ttsCurrentPlayback = null;
                if (posisi < potongan.length - 1) {
                    const barisKalimat = jumlahBarisKalimatTTS(teksPotongan, elemen);
                    if (barisKalimat >= 3) {
                        const cs = getComputedStyle(elemen);
                        const line = parseFloat(cs.lineHeight) || (parseFloat(cs.fontSize) || 15) * 1.6;
                        if (Date.now() >= ttsManualScrollUntil) window.scrollBy({top: Math.min(7, barisKalimat - 1) * line, behavior:'smooth'});
                    }
                }
                setTimeout(() => bacakanPotonganTTS(potongan, posisi + 1, elemen, generation, selesai), 0);
            };

            runs.forEach((run, index) => {
                const panjangRun = run.teks.length;
                const offsetRun = offsetKarakter;
                offsetKarakter += panjangRun;
                const u = new SpeechSynthesisUtterance(run.teks);
                u.lang = run.lang;
                u.rate = state.rate;
                // Pitch rendah khusus Arab agar suara perempuan terdengar lebih berat.
                // Pemilihan suara pria tetap bergantung pada suara yang disediakan HP.
                u.pitch = pitchTTS(run.lang);
                terapkanSuara(u);
                u.onboundary = ev => {
                    if (ttsCurrentPlayback === state && Number.isFinite(ev.charIndex)) {
                        state.charIndex = offsetRun + ev.charIndex;
                        state.boundaryAt = Date.now();
                    }
                };
                if (index === runs.length - 1) {
                    u.onend = lanjutKePotonganBerikutnya;
                    u.onerror = ev => {
                        console.warn('TTS run error:', run.lang, ev && ev.error);
                        lanjutKePotonganBerikutnya();
                    };
                } else {
                    u.onerror = ev => console.warn('TTS run error:', run.lang, ev && ev.error);
                }
                window.speechSynthesis.speak(u);
            });
        }

        // Lompat waktu berbasis posisi ujaran TTS. Web Speech API tidak menyediakan
        // currentTime, sehingga posisi diperkirakan dari event boundary dan laju suara.
        function lompatWaktuTTS(detik) {
            const st = ttsCurrentPlayback;
            if (!isAutoPlaying || isPaused || !st || !st.teks) return;
            const cps = Math.max(7, 14 * (st.rate || 0.9));
            const sejakBoundary = Math.max(0, (Date.now() - (st.boundaryAt || st.startedAt)) / 1000);
            const posisiDalamKalimat = Math.min(st.teks.length,
                (st.charIndex || 0) + Math.round(sejakBoundary * cps));
            const globalPosisi = st.potongan.slice(0, st.posisi).reduce((n, x) => n + String(x).length + 1, 0) + posisiDalamKalimat;
            const seluruhTeks = st.potongan.map(x => String(x || '')).join(' ');
            const target = Math.max(0, Math.min(seluruhTeks.length, globalPosisi + Math.round(detik * cps)));
            let akumulasi = 0, targetIndex = st.potongan.length - 1, offset = 0;
            for (let i = 0; i < st.potongan.length; i++) {
                const panjang = String(st.potongan[i] || '').length;
                if (target <= akumulasi + panjang || i === st.potongan.length - 1) {
                    targetIndex = i; offset = Math.max(0, Math.min(panjang, target - akumulasi)); break;
                }
                akumulasi += panjang + 1;
            }
            let sisa = String(st.potongan[targetIndex] || '').slice(offset);
            const antrean = [sisa, ...st.potongan.slice(targetIndex + 1)].filter(x => String(x).trim());
            if (!antrean.length) return;
            const elemen = st.elemen, selesai = st.selesai;
            const generation = ++ttsScrollGeneration;
            window.speechSynthesis.cancel();
            ttsCurrentPlayback = null;
            setTimeout(() => {
                if (isAutoPlaying && !isPaused) bacakanPotonganTTS(antrean, 0, elemen, generation, selesai);
            }, 80);
        }

        function initAudioPlayerUI() {
            let player = document.getElementById('audioPlayer');
            if (player) player.style.display = 'flex';
            requestAnimationFrame(posisikanNavigasiBawah);

            let totalBlocks = document.querySelectorAll('.hadis-block').length;
            let slider = document.getElementById('seekSlider');
            slider.max = Math.max(0, totalBlocks - 1);
            slider.value = currentPlayingIndex;
            
            updatePlayerInfo(currentPlayingIndex, totalBlocks);
        }

        function updatePlayerInfo(index, total) {
            document.getElementById('playerBlockInfo').innerText = `${index + 1} / ${total}`;
            
            if (!document.getElementById('seekSlider').matches(':active')) {
                document.getElementById('seekSlider').value = index;
            }
        }

        function onSeekInput(val) {
            let total = document.querySelectorAll('.hadis-block').length;
            document.getElementById('playerBlockInfo').innerText = `${parseInt(val) + 1} / ${total}`;
        }

        function onSeekChange(val) {
            if (!isAutoPlaying) return;
            currentPlayingIndex = parseInt(val);
            window.speechSynthesis.cancel();
            if (!isPaused) bacakanOtomatis(currentPlayingIndex);
        }

        function skipBlok(dir) {
            if (!isAutoPlaying) return;
            let total = document.querySelectorAll('.hadis-block').length;
            let target = currentPlayingIndex + dir;
            if (target < 0) target = 0;
            if (target >= total) target = total - 1;
            
            currentPlayingIndex = target;
            window.speechSynthesis.cancel();
            if (!isPaused) {
                bacakanOtomatis(currentPlayingIndex);
            } else {
                updatePlayerInfo(target, total);
                let el = document.getElementById(`hadis-block-${target}`);
                if (el) el.scrollIntoView({behavior:'smooth', block:'center'});
            }
        }

        function bacakanMulaiDari(index) {
            if (isAutoPlaying) hentikanBacaan();
            isAutoPlaying = true; isPaused = false; currentPlayingIndex = index;
            jadwalkanTimerTidur();
            ttsBabHeadingTerakhir = '';
            siapkanDeteksiGulirManualTTS();
            ttsScrollGeneration++;
            prefetchTerjemahanBerikutnya(index, currentBabIndex);
            requestWakeLock();
            initAudioPlayerUI();
            document.getElementById('btnPlayerPause').innerText = '⏸';
            bacakanJudulBab(currentPlayingIndex);
        }

        function lanjutkanDariHadis() {
            let idx = parseInt(localStorage.getItem('kitab_last_hadis') || '0');
            let total = document.querySelectorAll('.hadis-block').length;
            if (idx >= total) idx = 0;
            bacakanMulaiDari(idx);
        }

        // Mulai membaca dari hadis/segmen yang sedang terlihat, bukan mengulang dari awal bab.
        // Setelah itu bacaan berjalan kontinyu ke segmen berikutnya hingga akhir kitab.
        function mulaiBacaDariPosisiLayar() {
            const blocks = Array.from(document.querySelectorAll('.hadis-block'));
            if (!blocks.length) return;
            const viewportTop = 0;
            const viewportBottom = window.innerHeight || document.documentElement.clientHeight;
            let target = blocks.find(el => {
                const r = el.getBoundingClientRect();
                return r.bottom > viewportTop + 80 && r.top < viewportBottom - 80;
            });
            if (!target) target = blocks[0];
            const match = target.id.match(/hadis-block-(\d+)/);
            const index = match ? Number(match[1]) : 0;
            bacakanMulaiDari(index);
        }

        function mulaiBacaKontinyu() {
            if (isAutoPlaying) return;
            ttsBabHeadingTerakhir = '';
            isAutoPlaying = true; isPaused = false;
            jadwalkanTimerTidur();
            requestWakeLock();
            initAudioPlayerUI();
            document.getElementById('btnPlayerPause').innerText = '⏸';
            bacakanJudulBab();
        }

        // Tambahkan jeda baca pada nomor judul kitab/bab hanya untuk TTS.
        // Teks terjemahan yang tampil dan isi cache tetap tidak diubah.
        function rapikanNomorJudulUntukTTS(teks) {
            let hasil = String(teks || '');
            // Format: "23 Bab ..." menjadi "23. Bab ...".
            hasil = hasil.replace(/^(\s*\d+)(?![.,:;!?])(\s+)(?=\D)/, '$1.$2');
            // Format: "Bab 23 ..." atau "Kitab 23 ..." menjadi "Bab 23. ...".
            hasil = hasil.replace(/^(\s*(?:bab|kitab)\s+(?:ke[- ]?)?)(\d+)(?![.,:;!?])(?=\s|$)/i, '$1$2.');
            return hasil;
        }

        function bacakanJudulBab(startIndex = 0, percobaan = 0) {
            if (!isAutoPlaying || isPaused) return;
            const header = document.getElementById('babHeader');
            const judulEl = document.getElementById('headerId');
            // Jika bagian ini memang tidak mempunyai judul bab, langsung baca hadis.
            if (!header || header.style.display === 'none' || !judulEl) {
                setTimeout(() => bacakanOtomatis(startIndex), 100);
                return;
            }
            let j = (judulEl.innerText || '').trim();
            // Tunggu terjemahan judul yang sudah diminta oleh proses buka bab.
            // Tidak menjalankan mesin terjemahan baru atau mengubah antrean terjemahan.
            if ((!j || j === 'Memuat terjemahan...' || j === '...') && percobaan < 120) {
                setTimeout(() => bacakanJudulBab(startIndex, percobaan + 1), 250);
                return;
            }
            if (j === 'Memuat terjemahan...' || j === '...') {
                setTimeout(() => bacakanOtomatis(startIndex), 100);
                return;
            }
            document.querySelectorAll('.active-reading-heading').forEach(el => el.classList.remove('active-reading-heading'));
            header.classList.add('active-reading-heading');
            header.scrollIntoView({behavior:'smooth', block:'start'});
            let bersih = rapikanNomorJudulUntukTTS(bersihkanSimbolTerjemahan(j.replace(/^[\s\(\)\-]+/g, '')));
            // Jangan membacakan teks Arab dengan suara Indonesia jika terjemahan gagal.
            if (!bersih || /[\u0600-\u06FF]/.test(bersih)) {
                setTimeout(() => bacakanOtomatis(startIndex), 100);
                return;
            }
            window.speechSynthesis.cancel();
            let u = new SpeechSynthesisUtterance(terapkanKamusPelafalanTTS(bersih));
            u.lang = 'id-ID';
            u.rate = parseFloat(document.getElementById('speedSelect').value) || 0.9;
            terapkanSuara(u);
            u.onend = () => {
                if (isAutoPlaying && !isPaused) {
                    const headerAr = document.getElementById('headerAr');
                    ttsBabHeadingTerakhir = (headerAr && headerAr.innerText || '').trim();
                    currentPlayingIndex = startIndex;
                    setTimeout(() => bacakanOtomatis(startIndex), 600);
                }
            };
            window.speechSynthesis.speak(u);
        }

        function bacakanOtomatis(index, percobaanJudul = 0) {
            if (!isAutoPlaying || isPaused) return;
            let blocks = document.querySelectorAll('.hadis-block');
            let total = blocks.length;

            // OpenITI Shahih Bukhari memakai heading bertingkat: ### | untuk
            // kelompok kitab dan ### || untuk bab. Judul tingkat kedua melekat
            // pada hadis pertama; bacakan terjemahannya sebelum hadis tersebut.
            const dataHadisAktif = currentBabDataBlocks[index];
            if (index < total && kitabMode === 'hadis' && dataHadisAktif && dataHadisAktif.judulBab) {
                const judulArab = String(dataHadisAktif.judulBab).trim();
                if (judulArab && judulArab !== ttsBabHeadingTerakhir) {
                    const judulEl = document.getElementById(`subheading-trans-${index}`);
                    let judulTeks = (judulEl && judulEl.innerText || '').trim();
                    let terjemahanGagal = !!(judulEl && judulEl.dataset.translationFailed === '1');
                    let masihMemuat = !terjemahanGagal && (!judulTeks || judulTeks === 'Memuat terjemahan...' || /Menunggu|Menerjemahkan/i.test(judulTeks));
                    if (masihMemuat && judulEl && judulEl.dataset.translationRequested !== '1') {
                        judulEl.dataset.translationRequested = '1';
                        const pageIndexSaatDiminta = currentBabIndex;
                        terjemahkanAPI(judulArab, 'judul_' + judulArab).then(res => {
                            const liveTitle = document.getElementById(`subheading-trans-${index}`);
                            if (!liveTitle || currentBabIndex !== pageIndexSaatDiminta || String(currentBabDataBlocks[index]?.judulBab || '').trim() !== judulArab) return;
                            if (!res.startsWith('__ERROR__')) {
                                liveTitle.textContent = res;
                            } else {
                                liveTitle.dataset.translationFailed = '1';
                                liveTitle.textContent = '';
                            }
                        });
                    }
                    if (masihMemuat && percobaanJudul < 120) {
                        setTimeout(() => bacakanOtomatis(index, percobaanJudul + 1), 250);
                        return;
                    }
                    const judulBersih = rapikanNomorJudulUntukTTS(bersihkanSimbolTerjemahan(judulTeks));
                    if (!masihMemuat && !terjemahanGagal && judulBersih && !/[\u0600-\u06FF]/.test(judulBersih) && !/Gagal|belum tersedia/i.test(judulBersih)) {
                        document.querySelectorAll('.active-reading-heading').forEach(el => el.classList.remove('active-reading-heading'));
                        const headingNode = document.getElementById(`subheading-trans-${index}`)?.parentElement;
                        if (headingNode) {
                            headingNode.classList.add('active-reading-heading');
                            headingNode.scrollIntoView({behavior:'smooth', block:'start'});
                        }
                        window.speechSynthesis.cancel();
                        const uJudul = new SpeechSynthesisUtterance(terapkanKamusPelafalanTTS(judulBersih));
                        uJudul.lang = 'id-ID';
                        uJudul.rate = parseFloat(document.getElementById('speedSelect').value) || 0.9;
                        terapkanSuara(uJudul);
                        uJudul.onend = () => {
                            if (isAutoPlaying && !isPaused) {
                                ttsBabHeadingTerakhir = judulArab;
                                setTimeout(() => bacakanOtomatis(index), 350);
                            }
                        };
                        window.speechSynthesis.speak(uJudul);
                        return;
                    }
                    // Jika terjemahan judul gagal setelah ditunggu, jangan
                    // membacakan placeholder atau teks Arab dengan suara Indonesia.
                    ttsBabHeadingTerakhir = judulArab;
                }
            }
            
            if (index >= total) {
                if (currentBabIndex < parsedData.length - 1) {
                    bukaBab(currentBabIndex + 1, true).then(() => { 
                        if (isAutoPlaying) setTimeout(() => bacakanJudulBab(), 500); 
                    });
                } else { 
                    hentikanBacaan(); 
                    alert("Alhamdulillah, seluruh kitab selesai dibacakan."); 
                }
                return;
            }
            
            currentPlayingIndex = index;
            prefetchTerjemahanBerikutnya(index, currentBabIndex);
            localStorage.setItem('kitab_last_hadis', index);
            if (currentKitabId) {
                (async () => {
                    let rec = await dbGet(DB_STORE_META, currentKitabId);
                    if (rec) {
                        rec.pos = { bab: currentBabIndex, hadis: index };
                        rec.lastSeen = Date.now();
                        await dbPut(DB_STORE_META, rec);
                    }
                })();
            }
            
            updatePlayerInfo(index, total);

            blocks.forEach(el => el.classList.remove('active-reading'));
            let cur = document.getElementById(`hadis-block-${index}`);
            if (cur) {
                cur.classList.add('active-reading');
                gulirKeAwalTerjemahanTTS(cur);
            }
            
            let el = document.getElementById(`trans-${index}`);
            if (!el) { setTimeout(() => bacakanOtomatis(index), 600); return; }
            let text = bersihkanSimbolTerjemahan(el.innerText);
            if (el.innerText !== text) el.innerText = text;
            
            if (text.includes("Sedang diterjemahkan") || text.includes("Menunggu antrean") || text.includes("Menerjemahkan...") || text.includes("Gagal") || text.includes("Coba Lagi")) {
                let h = currentBabDataBlocks[index];
                let cacheKey = h ? buatCacheKeyTerjemahan(currentBabIndex, index, h.teks) : "";
                
                if (h && !cacheTerjemahan[cacheKey]) {
                    if (text.includes("Menunggu antrean") || text.includes("Gagal") || text.includes("Coba Lagi")) {
                        delete cacheTerjemahan[cacheKey];
                        queueTranslation(index, h.teks, cacheKey);
                    }
                }
                
                setTimeout(() => bacakanOtomatis(index), 1500); 
                return;
            }
            
            text = text.replace(/\s+1\s*$/, '');
            window.speechSynthesis.cancel();
            text = bersihkanSimbolTerjemahan(text);
            const generation = ++ttsScrollGeneration;
            const potongan = pecahTeksTTSPerKalimat(text);
            bacakanPotonganTTS(potongan, 0, el, generation, () => {
                if (isAutoPlaying && !isPaused && generation === ttsScrollGeneration) {
                    let nextIndex = index + 1;
                    setTimeout(() => bacakanOtomatis(nextIndex), 600);
                }
            });
        }

        function togglePause() {
            if (!isAutoPlaying) return;
            if (isPaused) {
                isPaused = false; requestWakeLock();
                document.getElementById('btnPlayerPause').innerText = '⏸';
                bacakanOtomatis(currentPlayingIndex);
            } else {
                isPaused = true; window.speechSynthesis.pause(); releaseWakeLock();
                document.getElementById('btnPlayerPause').innerText = '▶';
            }
        }

        function hentikanBacaan() {
            ttsScrollGeneration++;
            isAutoPlaying = false; isPaused = false;
            clearTimeout(sleepIdleTimer); clearTimeout(sleepStopTimer);
            window.speechSynthesis.cancel(); ttsCurrentPlayback = null; releaseWakeLock();
            document.querySelectorAll('.hadis-block').forEach(el => el.classList.remove('active-reading'));
            document.getElementById('audioPlayer').style.display = 'none';
            posisikanNavigasiBawah();
        }

        function terapkanSuara(u) {
            const v = suaraUntukBahasa(u.lang || 'id-ID');
            if (v) u.voice = v;
            u.pitch = pitchTTS(u.lang || 'id-ID');
        }
        function simpanPilihanSuara() { localStorage.setItem('pilihan_suara', document.getElementById('voiceSelect').value); }
        function simpanKecepatan() { localStorage.setItem('pilihan_kecepatan', document.getElementById('speedSelect').value); }
        function simpanPilihanMesin() { localStorage.setItem('pilihan_mesin', document.getElementById('mesinSelect').value); }

        // ====== CADANGAN LENGKAP PERPUSTAKAAN ======
        // Cadangan mencakup seluruh object store IndexedDB dan pengaturan localStorage.
        // Kunci yang berpotensi berisi rahasia/token sengaja tidak ikut diekspor.
        function kunciLocalStorageAman(key) {
            return !/(api.?key|secret|token|password|credential|authorization)/i.test(String(key));
        }
        async function cadangkanSeluruhData() {
            try {
                toast('⏳ Menyiapkan cadangan seluruh data...');
                const db = await openDB();
                const stores = [DB_STORE_FILES, DB_STORE_META, DB_STORE_CACHE];
                const database = {};
                for (const storeName of stores) {
                    if (db.objectStoreNames.contains(storeName)) database[storeName] = await dbGetAll(storeName);
                }
                const local = {};
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && kunciLocalStorageAman(key)) local[key] = localStorage.getItem(key);
                }
                const payload = {
                    app: 'Perpustakaan Kitab Salaf',
                    backup_format: 'perpustakaan-salaf-full-backup',
                    backup_version: 1,
                    app_version: '10.67',
                    created_at: new Date().toISOString(),
                    database,
                    localStorage: local
                };
                const blob = new Blob([JSON.stringify(payload)], {type:'application/json'});
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'cadangan-perpustakaan-salaf-' + new Date().toISOString().slice(0,10) + '.json';
                document.body.appendChild(a); a.click(); a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 3000);
                const jumlahKitab = (database[DB_STORE_FILES] || []).length;
                const jumlahCache = (database[DB_STORE_CACHE] || []).length;
                toast('✅ Cadangan dibuat: ' + jumlahKitab + ' kitab, ' + jumlahCache + ' cache. Simpan file JSON ini.');
            } catch (e) {
                console.error('Cadangan gagal:', e);
                alert('Cadangan gagal dibuat: ' + (e.message || e) + '\nPastikan ruang penyimpanan HP cukup.');
            }
        }
        function pulihkanCadanganTrigger() {
            const input = document.getElementById('restoreBackupFile');
            if (input) input.click();
        }
        document.getElementById('restoreBackupFile')?.addEventListener('change', function() {
            const file = this.files && this.files[0];
            if (!file) return;
            const input = this;
            if (!confirm('Pulihkan data dari file cadangan? Data yang memiliki ID sama akan diperbarui, sedangkan data lain yang sudah ada tetap dipertahankan. Sebaiknya buat cadangan kondisi sekarang terlebih dahulu.')) { input.value=''; return; }
            const reader = new FileReader();
            reader.onload = async (event) => {
                try {
                    const data = JSON.parse(event.target.result);
                    if (data.backup_format !== 'perpustakaan-salaf-full-backup' || !data.database || typeof data.database !== 'object') {
                        throw new Error('Format file bukan cadangan lengkap Perpustakaan Kitab Salaf.');
                    }
                    const db = await openDB();
                    const allowed = [DB_STORE_FILES, DB_STORE_META, DB_STORE_CACHE];
                    let total = 0;
                    for (const storeName of allowed) {
                        const rows = data.database[storeName];
                        if (!Array.isArray(rows) || !db.objectStoreNames.contains(storeName)) continue;
                        await new Promise((resolve, reject) => {
                            const tx = db.transaction(storeName, 'readwrite');
                            const store = tx.objectStore(storeName);
                            for (const row of rows) {
                                if (row && row.id !== undefined && row.id !== null) { store.put(row); total++; }
                            }
                            tx.oncomplete = resolve;
                            tx.onerror = () => reject(tx.error || new Error('Gagal memulihkan ' + storeName));
                            tx.onabort = () => reject(tx.error || new Error('Pemulihan dibatalkan: ' + storeName));
                        });
                    }
                    if (data.localStorage && typeof data.localStorage === 'object') {
                        for (const [key, value] of Object.entries(data.localStorage)) {
                            if (kunciLocalStorageAman(key) && typeof value === 'string') {
                                try { localStorage.setItem(key, value); } catch (e) { console.warn('Pengaturan tidak dapat dipulihkan:', key, e); }
                            }
                        }
                    }
                    // Segarkan cache aktif dari hasil pemulihan database.
                    if (data.database[DB_STORE_CACHE]) {
                        for (const row of data.database[DB_STORE_CACHE]) {
                            if (row && row.id && row.value) cacheTerjemahan[row.id] = row.value;
                        }
                    }
                    try { localStorage.setItem(CACHE_KEY, JSON.stringify(cacheTerjemahan)); } catch (_) {}
                    alert('Pemulihan selesai. ' + total + ' data database diproses. Aplikasi akan dimuat ulang agar semua pengaturan terbaca.');
                    location.reload();
                } catch (e) {
                    console.error('Pemulihan cadangan gagal:', e);
                    alert('Pemulihan gagal: ' + (e.message || e));
                } finally { input.value=''; }
            };
            reader.onerror = () => { alert('File cadangan tidak dapat dibaca.'); input.value=''; };
            reader.readAsText(file);
        });

        // ====== EKSPOR/IMPOR CACHE ======
        function exportCache() {
            let blob = new Blob([JSON.stringify({version:2, exported_at:new Date().toISOString(), cache:cacheTerjemahan}, null, 2)], {type:'application/json'});
            let a = document.createElement('a'); a.href = URL.createObjectURL(blob);
            a.download = 'cache_kitab_' + Date.now() + '.json'; a.click();
            URL.revokeObjectURL(a.href); toast("📤 Cache diekspor");
        }
        function importCacheTrigger() { document.getElementById('importCacheFile').click(); }
        document.getElementById('importCacheFile').addEventListener('change', function() {
            const f = this.files[0]; if (!f) return;
            const r = new FileReader();
            r.onload = (e) => {
                try {
                    let data = JSON.parse(e.target.result);
                    if (data.cache && typeof data.cache === 'object') {
                        Object.assign(cacheTerjemahan, data.cache); cacheSave();
                        toast("📥 Cache diimpor (" + Object.keys(data.cache).length + " entri)");
                        if (document.getElementById('tocSection').style.display === 'block') tampilkanDaftarIsi();
                    } else toast("❌ Format cache tidak dikenal");
                } catch(err) { toast("❌ File tidak valid"); }
            };
            r.readAsText(f); this.value = "";
        });

        // ====== MANAJEMEN BACK FISIK HP + RIWAYAT ======
        // Tombol Back perangkat mengikuti riwayat internal; tombol Forward di layar
        // memungkinkan kembali ke halaman yang baru saja ditinggalkan.
        appNavStack = [ambilStatusLayar()];
        appNavIndex = 0;
        perbaruiTombolNavigasi();
        requestAnimationFrame(posisikanNavigasiBawah);
        window.addEventListener('resize', posisikanNavigasiBawah);
        history.pushState({ screen: 'app', uiTab: 'books', bookSubTab: 'downloaded' }, null, location.href);

        window.onpopstate = async function (event) {
            // Jika pengguna sedang di tab Pengaturan/Cari & Unduh, tombol Back
            // kembali ke tab sebelumnya (umumnya Kitab Terunduh), bukan keluar aplikasi.
            if (event && event.state && event.state.uiTab && window.__restoreAppUiState && window.__restoreAppUiState(event.state)) {
                history.pushState(event.state, null, location.href);
                return;
            }
            const screen = ambilStatusLayar().screen;
            if (screen !== 'home') {
                if (isAutoPlaying && !confirm("Bacaan sedang berjalan. Hentikan dan kembali ke halaman sebelumnya?")) {
                    history.pushState({ screen: 'app', uiTab: 'books', bookSubTab: 'downloaded' }, null, location.href);
                    return;
                }
                if (isAutoPlaying) hentikanBacaan();
                await navigasiMundur();
            } else if (confirm("Keluar dari aplikasi?")) {
                window.location.href = "about:blank";
            }
            history.pushState({ screen: 'app', uiTab: 'books', bookSubTab: 'downloaded' }, null, location.href);
        };
