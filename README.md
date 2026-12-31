# MY WORKOUT TRACKER

Aplikasi pencatat latihan pribadi untuk Android. Offline, data hanya tersimpan di ponsel.

## Unduh
Buka **Releases** di repository ini, unduh `workout-tracker.apk`, lalu pasang.

## Struktur
- `app/src/main/assets/www` : aplikasi (HTML/CSS/JavaScript)
- `app/src/main/java` : pembungkus Android (alarm, notifikasi, backup)
- `.github/workflows/apk.yml` : membangun dan merilis APK

Setiap push ke `main` membangun APK baru. Butuh secret `KEYSTORE_B64` (kunci tanda tangan).

Font: Inter (SIL Open Font License 1.1).
