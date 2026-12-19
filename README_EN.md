<div align="center">

![YaPanoRipper](logo.png)

**Download Yandex Maps panoramas at full resolution**

[![Web App](https://img.shields.io/badge/Web_App-yapanoripper.github.io-0c1422?style=flat-square&logo=googlechrome&logoColor=00b4ff)](https://yapanoripper.github.io)
[![License](https://img.shields.io/badge/License-Elastic--2.0-0c1422?style=flat-square&logoColor=00b4ff)](LICENSE)
[![Built with Claude](https://img.shields.io/badge/Built_with-Claude_AI-0c1422?style=flat-square&logo=anthropic&logoColor=00b4ff)](https://claude.ai)

**[Русский](README.md) | English**

</div>

---

## ⬡ What is this

**YaPanoRipper** downloads Yandex Maps street-level and aerial panoramas (including historical capture years) at their original resolution. It stitches tiles together and exports **JPEG, PNG, or WebP** images enriched with 360° Photo Sphere and EXIF GPS metadata.

```
19712 × 9856 px  ·  HI-RES  ·  360° GPano XMP + EXIF GPS
```

---

## ⭐ Recommended — online

Open directly in your browser:

### → **[yapanoripper.github.io](https://yapanoripper.github.io)** ←

No installation required. Works on desktop and mobile browsers.

---

## 🖥 Desktop version for Windows, macOS, and Linux (v2.1)

Native **Tauri 2 (Rust)** application featuring:
- **Cross-platform builds** — Windows (Setup / MSI / Portable), macOS (Universal `.dmg` for Apple Silicon & Intel), and Linux (`.AppImage` / `.deb` / `.rpm`)
- **True desktop User-Agent rotation** applied to all API lookups and tile downloads
- **Row-streaming Rust stitcher** (~30–45 MB peak RAM even on 194 MP `19712 × 9856` panoramas, bypassing browser `<canvas>` memory caps)
- **Automatic short-URL expansion** (`yandex.ru/maps/-/...`, `ya.ru/...`)
- **Native "Save As…" dialog** and one-click reveal in system file manager
- **Bundled offline fonts** for reliable rendering
- **Built-in auto-updater** verified via `SHA-256` checksums

**Download the latest release:**

- 📦 **[YaPanoRipper Releases](https://github.com/yapanoripper/YaPanoRipper/releases)** — Windows, macOS, and Linux builds

Desktop sources live in `windows/`, and shared frontend sources live in `frontend/` (built via `node scripts/build.mjs`).

---

## ✦ Features

- 🛰 **Aerial & street panoramas** — click directly on the map, search by OID, or paste any link
- 🔵 **Panorama coverage overlay** — street blue lines & aerial balloon icons on the map + Hybrid / Satellite / Dark Scheme layers + city & address search
- 🕰 **Historical panoramas (year switcher)** — switch between archived capture years right inside the modal
- 🌐 **360° Photo Sphere (`GPano` XMP) + EXIF** — exported JPEGs open directly as interactive 360° spheres in VR headsets, Google Photos, Telegram, Windows Viewer, and 3D tools, preserving GPS coordinates and capture date
- 📐 **Quality & format selector** — `HI-RES` / `HIGH` / `MEDIUM` / `LOW`, export as **JPEG** (selectable compression), **PNG**, or **WebP**
- 🖼 **Progressive live preview** and smart filenames generated from address, capture year, and coordinates

---

## ◈ Usage

**By map or coordinates** — enable the `🔵 Панорамы` overlay, jump to any city/street via the map search bar, and click a blue street line or aerial balloon icon (or enter/paste `lat, lon` manually).

**By panorama OID** — paste the 4-part OID from a Yandex Maps URL (supports both aerial and street/historical panoramas).

**By link** — paste any Yandex Maps panorama link. Type, coordinates, and parameters are detected automatically.

---

## ◈ Quality

| Quality | Example resolution |
|---------|--------------------|
| HI-RES  | 19712 × 9856 px    |
| HIGH    | 7168 × 3584 px     |
| MEDIUM  | 3584 × 1792 px     |
| LOW     | 1792 × 896 px      |

*Actual dimensions depend on the specific panorama and camera generation*

---

<details>
<summary><h2>🔽 Standalone single-file local Web version</h2></summary>

If you prefer running the Web version locally without installing the desktop app:

1. Download **[index.html](https://raw.githubusercontent.com/yapanoripper/YaPanoRipper/main/index.html)** (right-click → "Save as…")
2. Open the saved file in your browser by double-clicking it

One file — one page.

</details>

---

## ◈ Built with

Developed in collaboration with AI assistants.

---

## ⚠ Disclaimer

This tool is created for **educational and research purposes**.

- All data (panoramas, imagery, geodata) belongs to **Yandex LLC** and is used in accordance with the [Yandex Maps Terms of Use](https://yandex.ru/legal/maps_termsofuse/)
- The user is solely responsible for complying with applicable laws and Yandex Maps terms when using this tool
- The author bears no responsibility for how third parties use this tool

---

## ✿ Acknowledgments

- **[zer0-dev/yandex-pano-downloader](https://github.com/zer0-dev/yandex-pano-downloader)** — for the original idea and API insights.

---

## License

Distributed under the [Elastic License 2.0](LICENSE). Hosting as a managed service is prohibited without the author's consent.
