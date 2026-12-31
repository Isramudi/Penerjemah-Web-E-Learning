# BukuTranslate — Ekstensi Penerjemah Web & E-Learning Akurat (Manifest V3)

Ekstensi browser untuk menerjemahkan modul kursus *e-learning* (Linux Foundation, Articulate Rise/SCORM, Coursera), dokumentasi teknis, dan aplikasi React/SPA ke Bahasa Indonesia yang **rapi, kontekstual, dan seakurat bahasa buku teks**.

## Keunggulan Utama

1. **Menembus *Iframe* Berlapis & *Shadow DOM***
   - Menggunakan `all_frames`, `match_about_blank`, dan `match_origin_as_fallback` serta penelusuran *open Shadow DOM*.
   - Permintaan terjemahan dikirim melalui *background service worker* (`src/background.js`) sehingga bebas dari blokir CORS/CSP halaman kursus, lengkap dengan antrean global agar banyak *iframe* tidak memicu *rate limit* secara bersamaan.
2. **Terjemahan Utuh Tingkat Paragraf (Bukan Potongan Kata)**
   - Mengelompokkan satu blok kalimat/paragraf utuh beserta elemen *inline* (`<a>`, `<strong>`, `<em>`, `<span>`) menggunakan penanda `[[0]]...[[/0]]` agar tata bahasa Indonesia tetap utuh dan tidak kaku.
   - Melindungi blok kode dan perintah (`<code>`, `<pre>`, `<kbd>`, `<samp>`, `<var>`) dengan token `{{C0}}` agar perintah Linux/kode tidak ikut diterjemahkan.
   - Mendukung terjemahan label `<text>`/`<tspan>` pada diagram `<svg>`, atribut HTML yang terlihat (`placeholder`, `title`, `aria-label`, `alt`), serta melewati elemen tersembunyi agar kuota API tetap hemat.
   - **Aman untuk React:** hanya memperbarui `nodeValue` *text node* dan menyimpan teks asli di `WeakMap` untuk fitur **Kembalikan Teks Asli** instan.
3. **Mesin AI Kualitas Bahasa Buku + Auto-Fallback Gratis**
   - **Gemini AI** (`gemini-3.5-flash-lite`, tersedia kuota gratis via Google AI Studio), **OpenAI / Groq / OpenRouter / Ollama**, dan **DeepL API** dengan *prompt* khusus penerjemah buku teks baku (KBBI & EYD V), konteks judul halaman, serta **Glosarium Khusus**.
   - **Google Translate (Gratis, Tanpa API Key)** siap pakai langsung setelah instalasi, sekaligus berfungsi sebagai *auto-fallback* jika kuota AI sementara habis (`429`).
4. **Fitur Belajar Interaktif**
   - **Pratinjau Teks Asli saat *Hover*:** Arahkan kursor ke paragraf terjemahan untuk melihat kalimat aslinya tanpa mengembalikan seluruh halaman.
   - **Pantau Konten Baru (`MutationObserver`):** Otomatis menerjemahkan tab/akordion/pelajaran baru pada SPA.
   - **Pintasan & Klik Kanan:** Tekan `Alt+T` untuk *toggle* Terjemahkan / Kembalikan Teks Asli, atau klik kanan teks yang diblok → **Terjemahkan Teks Terpilih (BukuTranslate)**.

## Cara Memasang di Brave / Chrome

1. Buka `brave://extensions` atau `chrome://extensions`.
2. Aktifkan **Developer mode** di pojok kanan atas.
3. Klik **Load unpacked** dan pilih folder proyek ini.
4. Sematkan (*pin*) ikon **BukuTranslate** di bilah atas browser.
5. Buka **Pengaturan API & Glosarium** dari popup ekstensi, pilih **Gemini AI**, masukkan **Gemini API Key** Anda sendiri (dari Google AI Studio), lalu klik **Simpan Pengaturan** dan **Uji Terjemahan**.
6. Buka halaman kursus atau dokumentasi (tekan `Ctrl+R` sekali jika tab sudah terbuka sebelum instalasi), lalu klik **Terjemahkan Semua Frame** atau tekan `Alt+T`.
