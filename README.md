# WatchLog

[![Live demo](assets/badge-pages.svg)](https://wolver-fik.github.io/WatchLog/)
[![License](assets/badge-license.svg)](LICENSE)

**WatchLog v1.5** is a private, offline-first cinematic tracker for series, movies and anime. It keeps your library, progress, ratings, notes, filler ranges and analytics entirely on your device — no account, no cloud, no telemetry.

![WatchLog](icons/icon-512.png)

---

## English

### Functions

- **Cinematic, distraction-free UI** — obsidian surfaces, crimson/copper accents, 2:3 posters, sharp borders and five selectable themes (`crimson`, `copper`, `emerald`, `sapphire`, `violet`).
- **True offline-first PWA** — installable on Android, iOS and desktop with the `watchlog-v5` Cache-First service worker. IndexedDB is the source of truth, with an automatic `localStorage` migration for the original prototype.
- **Deep progress tracking & quick adjust** — season and episode tracking (`S04 · E82` / `T04 · E82`), exact minute for movies and episodes, one-tap **`+1 Episode`** with automatic season advance, a **Quick adjust** modal (to set exact episode/minute without opening the full form), personal notes, 1–10 star ratings, and completion dates.
- **Rewatch counter (`Rewatch`)** — tracks rewatch counts (`↻ N`) when revisiting a completed title, automatically crediting prior watched hours and episodes in analytics.
- **Filler / canon intelligence** — configure filler episode ranges (global numbering), view the real canon story percentage watched, and jump straight ahead with **"Skip filler to next canon"**.
- **Key-free multi-source search & auto-translation** — parallel search across **TVMaze** (series), **Jikan / MyAnimeList** (anime) and **Cinemeta / IMDb** (movies) with automatic type detection (`Series`, `Anime`, `Movie`), season structure, episode counts, and **automatic translation of genres and synopsis into the active language**. Includes full manual fallback with a poster URL or local image upload resized to `2:3`.
- **Platforms, statuses & instant filters** — supports Netflix, Max, Disney+, Prime Video, Crunchyroll, Apple TV+, Stremio / Local or custom platforms; statuses (`Watching`, `Planned`, `Completed`, `Paused`, `Dropped`) and instant multi-criteria filtering with sorting.
- **Real analytics & Annual Report** — lifetime metrics (`All time`) and isolated yearly activity (`This year`), type distribution, top platforms, favorite genres, top-rated titles, and **Annual Report** export in Markdown (`.md`) and plain text (`.txt`).
- **8 languages with full parity & localized demo library** — complete support across `EN`, `ES` (global neutral Spanish without voseo), `PT`, `FR`, `DE`, `IT`, `JA` and `KO` with automatic offline detection of device language and region, plus 8 official illustrated and translated demo entries.

### Install as an app

- **Android / Chromium**: open the site and use *Install app* or the browser's *Add to Home screen*.
- **iOS / Safari**: *Share → Add to Home Screen*.
- **Desktop**: use the install icon in the address bar or the in-app install button when available.

### Data, privacy and backups

Everything lives in your browser profile:

- **IndexedDB** database `watchlog` (object store `state`).
- **localStorage fallback** if IndexedDB is unavailable.
- **Legacy migration** from the prototype key `watchlog.v1` happens once and is removed after import.

Back up from *Settings → Data* with a JSON file, clipboard copy, or text export. Imports can merge or replace. *Reset everything* removes all local WatchLog data.

### License

[PolyForm Noncommercial License 1.0.0](LICENSE) © 2026 Wolver-Fik.

---

## Español

### Funciones

- **Interfaz cinematográfica y sin distracciones** — superficies obsidiana, acentos carmesí/cobre, pósteres 2:3, bordes definidos y cinco temas seleccionables (`crimson`, `copper`, `emerald`, `sapphire`, `violet`).
- **PWA realmente offline-first** — instalable en Android, iOS y escritorio mediante el service worker Cache-First `watchlog-v5`. IndexedDB es la fuente de verdad, con migración automática desde el `localStorage` del prototipo original.
- **Seguimiento profundo y ajuste rápido** — control por temporada y episodio (`S04 · E82` / `T04 · E82`), minuto exacto para películas y episodios, botón **`+1 Episodio`** con avance automático de temporada, modal de **Ajuste rápido** (para fijar episodio o minuto sin abrir el formulario completo), notas personales, calificación de 1–10 estrellas y fechas de finalización.
- **Contador de visionados (`Rewatch`)** — registro de veces vista (`↻ N`) al volver a ver una obra completada, acreditando automáticamente las horas y episodios previos en las estadísticas.
- **Inteligencia de relleno / canon** — configuración de rangos de episodios de relleno (numeración global), porcentaje real de historia canon vista y botón **"Saltar relleno al siguiente canon"**.
- **Buscador multi-fuente sin API keys y traducción automática** — búsqueda paralela en **TVMaze** (series), **Jikan / MyAnimeList** (anime) y **Cinemeta / IMDb** (películas) con detección automática de tipo (`Serie`, `Anime`, `Película`), estructura de temporadas, conteo de episodios y **traducción automática de géneros y sinopsis al idioma activo**. Incluye respaldo manual completo con URL de póster o subida de imagen local redimensionada a `2:3`.
- **Plataformas, estados y filtros instantáneos** — soporte para Netflix, Max, Disney+, Prime Video, Crunchyroll, Apple TV+, Stremio / Local o plataformas personalizadas; estados (`Viendo`, `Pendiente`, `Completada`, `En pausa`, `Abandonada`) y filtrado multi-criterio con ordenamiento.
- **Analíticas reales e Informe Anual** — métricas históricas (`Todo el tiempo`) y actividad aislada por año (`Este año`), distribución por tipo, top plataformas, géneros favoritos, mejores calificados y exportación de **Informe Anual** en Markdown (`.md`) y texto plano (`.txt`).
- **8 idiomas con paridad completa y biblioteca demo localizada** — soporte total en `EN`, `ES` (español neutro global sin voseo), `PT`, `FR`, `DE`, `IT`, `JA` y `KO` con detección automática offline del idioma y región del dispositivo, más 8 fichas demo oficiales ilustradas y traducidas.

### Instalar como app

- **Android / Chromium**: abre la web y usa *Instalar app* o *Añadir a pantalla de inicio*.
- **iOS / Safari**: *Compartir → Añadir a pantalla de inicio*.
- **Escritorio**: usa el icono de instalación de la barra de direcciones o el botón de la app cuando esté disponible.

### Datos, privacidad y copias

Todo vive en el perfil de tu navegador:

- **IndexedDB** base `watchlog` (almacén `state`).
- **Respaldo en localStorage** si IndexedDB no está disponible.
- **Migración heredada** desde la clave `watchlog.v1` del prototipo, una sola vez, eliminándola después.

Haz copias desde *Ajustes → Datos* con un archivo JSON, el portapapeles o texto. La importación puede combinar o reemplazar. *Restablecer todo* elimina todos los datos locales de WatchLog.

### Licencia

[PolyForm Noncommercial License 1.0.0](LICENSE) © 2026 Wolver-Fik.
