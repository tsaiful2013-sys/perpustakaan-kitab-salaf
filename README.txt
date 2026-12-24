PENERJEMAH KITAB UNIVERSAL v10.31

Pembaruan Kamus Koreksi Pelafalan TTS:
1. Masukkan kata/frasa terjemahan yang salah dibaca.
2. Susun ejaan pengganti pada kolom kedua. Papan pilihan huruf Arab menyediakan beberapa pendekatan ejaan Latin untuk dicoba; tekan tombol untuk menyisipkan pada posisi kursor.
3. Tekan Coba Suara untuk mendengarkan ejaan pengganti menggunakan suara TTS Indonesia perangkat.
4. Tekan Simpan aturan. Aturan disimpan pada perangkat/browser ini.
5. Aturan dapat diedit, dihapus, diekspor, dan diimpor.

Kamus v10.29 dimigrasikan otomatis. Format lama latin/speak tetap dapat diimpor. Tidak perlu menghapus cache, data kitab, atau IndexedDB.

Catatan: pilihan Latin pada papan huruf adalah pendekatan untuk menguji pelafalan TTS, bukan transliterasi ilmiah yang mutlak. Hasil pengucapan bergantung pada mesin dan suara TTS perangkat.

Versi 10.31: papan padanan huruf TTS mengambang di sisi kanan, editor pelafalan ringkas/membesar saat fokus, tombol uji suara di samping input, dan Enter menutup papan serta mengecilkan editor.

Versi 10.32: daftar aturan pelafalan TTS dibuka melalui tombol Edit; daftar dapat digulir dan memilih aturan untuk dimuat ke editor di atas. Kolom ejaan TTS dibatasi dua baris. Batas penyimpanan cache terjemahan dinaikkan menjadi 12.000 entri agar bagian yang sudah diterjemahkan lebih lama tersimpan saat pengguna kembali membaca.

Versi 10.33: cache terjemahan kini memiliki penyimpanan permanen lintas kitab di IndexedDB (maksimal 30.000 blok), dipulihkan saat aplikasi dibuka, dan disimpan lebih cepat ketika halaman ditinggalkan. Cache terikat pada ID kitab dan sidik teks sehingga kitab yang dibaca bergantian tidak saling tertukar. Data cache lama di localStorage tetap dibaca sebagai sumber pemulihan.

Versi 10.34: alur pemilihan file diperkuat. Teks yang berhasil dibaca langsung diproses sebelum operasi IndexedDB; kegagalan/timeout penyimpanan tidak lagi menghentikan parser. Ditambahkan penanganan error FileReader, pesan diagnostik, dan reset input agar file yang sama bisa dipilih ulang.

Versi 10.35: akses IndexedDB diperkuat dengan batas waktu, penanganan database yang terkunci tab lain, dan penutupan koneksi saat versi berubah. Menu Kelola Kitab kini selalu menutup indikator loading dan menampilkan penyebab kegagalan yang sebenarnya, bukan terus berputar. Daftar kitab utama juga menampilkan pesan jika penyimpanan tidak dapat dibaca. Pesan gagal simpan kini menyertakan rincian error browser. Tidak ada penghapusan atau reset data otomatis.

Versi 10.36: guliran TTS diubah menjadi bertahap. Saat satu blok mulai dibaca, posisi diarahkan ke awal terjemahan dengan ruang di atasnya agar bagian akhir teks Arab tetap terlihat. Teks terjemahan dibagi menjadi potongan kira-kira tujuh baris; layar bergeser sekitar tujuh baris setelah setiap potongan selesai dibacakan. Guliran otomatis ditahan sementara setelah pengguna menyentuh/menggulir layar. Alur penerjemahan, cache, penyimpanan kitab, dan kamus pelafalan tidak diubah.


Versi 10.37: menambahkan pemberitahuan aktivitas ringan saat membuka daftar bab, membuka bab/halaman bacaan, serta saat antrean penerjemahan berjalan. Fitur lain dipertahankan.

Versi 10.38:
- TTS kini mengirim teks per kalimat/paragraf utuh berdasarkan tanda baca (. ! ? …), bukan memotong setiap sekitar 7 baris.
- Nomor seperti "No. 1" dijaga agar tidak terpotong pada titik singkatan.
- Gulir otomatis disesuaikan dengan panjang kalimat dan tetap berhenti saat pengguna menggulir manual.

Versi 10.39: pemeriksaan cache antrean disamakan dengan kunci worker terjemahan; antrean tertunda dibersihkan saat pengguna menggulir dan dijadwalkan ulang setelah 3 detik berhenti. Hasil yang sudah selesai tetap tersimpan dan tidak diterjemahkan ulang saat kembali ke atas.

Versi 10.40: tombol Lanjutkan dari Bacaan Terakhir kini otomatis memulai TTS dari segmen tersimpan. Pemutar menunggu terjemahan tersedia, menggulir ke panel terjemahan, lalu membacakan tanpa menekan tombol Bacakan.


VERSI 10.41
- Menambahkan tombol 'Unduh TXT' pada setiap kitab di menu Kelola Kitab.
- Tombol membuat salinan .txt dari kitab yang tersimpan di IndexedDB dan memulai unduhan melalui browser (umumnya masuk ke folder Download).
- Tidak mengubah isi kitab, data perpustakaan, cache terjemahan, posisi bacaan, atau fitur lain.


VERSI 10.42 - PERBAIKAN SCREEN WAKE LOCK
- Memastikan permintaan Screen Wake Lock tidak dibuat berulang jika masih aktif.
- Meminta kembali Screen Wake Lock ketika halaman kembali terlihat selama bacaan otomatis masih berjalan dan tidak dijeda.
- Perubahan hanya pada js/app-core.js serta penanda versi/dokumentasi. Fitur ekspor kitab v10.41 tetap dipertahankan.


VERSI 10.43 - PERBAIKAN UNDUHAN WAQFEYA
- Memperbaiki pembacaan kolom txt_paths dari index.tsv yang memakai format daftar Python (tanda kutip tunggal dan tanda kurung siku).
- Normalisasi alamat file TXT sebelum membentuk URL unduhan, agar tidak menghasilkan URL salah yang berujung HTTP 404.
- Tidak mengubah fitur lain; seluruh perubahan fungsi Waqfeya berada di js/app-core.js.


Versi 10.44 — Unduh kitab lengkap dari Wikisource:
- Menambahkan pilihan untuk mengunduh seluruh halaman di bawah halaman induk Siyar A’lam an-Nubala, bukan hanya satu halaman biografi.
- Mengambil daftar seluruh subhalaman melalui API allpages dengan paginasi, lalu mengambil teks secara berkelompok dan menggabungkannya menjadi satu berkas kitab di perpustakaan aplikasi.
- Menampilkan jumlah halaman dan karakter selama proses; membatasi daftar sampai 12.000 halaman untuk melindungi memori perangkat.
- Unduhan satu halaman yang lama tetap tersedia. Fitur perpustakaan, cache, penerjemahan, TTS, Wake Lock, dan ekspor TXT tidak diubah.
- Catatan: kelengkapan akhir mengikuti halaman teks yang memang tersedia di Wikisource; halaman kosong/redirect tidak dimasukkan.


VERSI 10.46
- Terjemahan otomatis dimulai saat halaman/bab bacaan dibuka; tidak perlu menekan atau membuka hadis satu per satu.
- Menyiapkan cache halaman aktif, satu halaman sebelumnya, dan satu halaman sesudahnya.
- Cache hasil terjemahan disimpan ke IndexedDB dan disinkronkan saat aplikasi masuk latar/ditinggalkan.
- Perubahan dibatasi pada penjadwalan terjemahan dan penyimpanan cache; fitur lain dipertahankan.


Fitur v10.66: Cadangkan Seluruh Data dan Pulihkan Cadangan. Cadangan mencakup kitab, metadata, cache terjemahan, serta pengaturan localStorage yang bukan rahasia/token.


Pembaruan v10.67 — TTS Campuran Indonesia–Arab:
1. Terjemahan yang mengandung kutipan Arab kini dipisah menjadi bagian Indonesia dan Arab. Setiap bagian dibacakan dengan bahasa/voice yang sesuai secara berurutan.
2. Pengaturan suara Arab ditambahkan terpisah dari suara Indonesia. Daftar suara mengikuti voice yang benar-benar tersedia pada mesin TTS perangkat.
3. Pengaturan pitch ditambahkan untuk menaikkan/menurunkan karakter tinggi suara. Pitch bukan pengganti voice gender; pilihan pria/wanita bergantung pada mesin TTS.
4. Data kitab, IndexedDB, cache terjemahan, kamus pelafalan, Worker, dan API Key tidak diubah.
Catatan: ketersediaan suara Arab bergantung pada mesin TTS Android dan browser. Jika belum tersedia, instal data suara Arab pada mesin TTS perangkat lalu buka ulang pengaturan.
