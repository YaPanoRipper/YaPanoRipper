#!/usr/bin/env node
/**
 * YaPanoRipper Frontend Builder
 *
 * Generates both targets from `frontend/` single source of truth:
 *   1. `index.html` (standalone single-file Web app, also deployed to yapanoripper.github.io)
 *   2. `windows/dist/index.html` + `windows/dist/app.js` (Tauri Desktop app with strict CSP & offline fonts)
 *
 * Pass `--check` in CI to assert generated outputs are up-to-date.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const stylesCss = fs.readFileSync(path.join(ROOT, 'frontend', 'styles.css'), 'utf8').trim();
const bodyHtml = fs.readFileSync(path.join(ROOT, 'frontend', 'body.html'), 'utf8').trim();
const coreJs = fs.readFileSync(path.join(ROOT, 'frontend', 'core.js'), 'utf8').trim();
const desktopJs = fs.readFileSync(path.join(ROOT, 'frontend', 'desktop.js'), 'utf8').trim();

function renderBody({ subtitle, desktopControls, shortUrlHint, aboutSection }) {
  return bodyHtml
    .replace('{{HEADER_SUBTITLE}}', subtitle)
    .replace('{{DESKTOP_HEADER_CONTROLS}}', desktopControls)
    .replace('{{SHORT_URL_HINT}}', shortUrlHint)
    .replace('{{DESKTOP_ABOUT_SECTION}}', aboutSection);
}

// ── 1. Web standalone `index.html` ───────────────────────────────────────────
const webBody = renderBody({
  subtitle: 'Yandex Maps · Hi-Res Downloader',
  desktopControls: '',
  shortUrlHint: '',
  aboutSection: '',
});

const webHtml = `<!DOCTYPE html>
<!--
  YaPanoRipper - Yandex Maps panorama downloader
  Copyright (c) 2026 SkyNeko1
  Licensed under the Elastic License 2.0.
  See LICENSE or https://www.elastic.co/licensing/elastic-license
  Source: https://github.com/yapanoripper/YaPanoRipper
-->
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="description" content="Сайт для скачивания панорам Яндекс Карт в оригинальном разрешении.">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self' data: blob: https://pano.maps.yandex.net https://core-sat.maps.yandex.net https://core-renderer-tiles.maps.yandex.net https://core-stv-renderer.maps.yandex.net https://*.yandex.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://unpkg.com; font-src https://fonts.gstatic.com data:; script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net; connect-src 'self' https://api-maps.yandex.ru https://*.yandex.net https://photon.komoot.io https://geocoding-api.open-meteo.com;">
<meta name="referrer" content="no-referrer">
<title>YaPanoRipper</title>
<link rel="icon" type="image/png" href="favicon.png">
<link rel="apple-touch-icon" href="favicon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;700&family=Bebas+Neue&family=Syne:wght@400;700;800&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" integrity="sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H" crossorigin="anonymous"/>
<style>
${stylesCss}
</style>
</head>
<body>
${webBody}
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js" integrity="sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH" crossorigin="anonymous"></script>
<script src="https://cdn.jsdelivr.net/npm/proj4@2.9.2/dist/proj4.js" integrity="sha384-ya9rOV6flD2e7foN1ut7/l/2s6X6qzHni8jM2di15mILoBTx+nT9/u/FGLOcNFQG" crossorigin="anonymous"></script>
<script src="https://cdn.jsdelivr.net/npm/proj4leaflet@1.0.2/src/proj4leaflet.js" integrity="sha384-aDnBHDK9AhLbrYhThBxEVMriFbix8Sz2059IlD3HbZhz7+WNmz+pSkOcI7MY72cE" crossorigin="anonymous"></script>
<script>
${coreJs}
</script>
</body>
</html>
`;

// ── 2. Desktop Tauri `windows/dist/index.html` & `windows/dist/app.js` ───────
const desktopControlsHtml = `<button type="button" id="protPill" class="prot-pill" title="Защита: ротация User-Agent">
    <span class="dot"></span><span id="protPillTxt">Booting</span>
  </button>
  <button type="button" class="hdr-about" id="btn-about" title="О программе" aria-label="О программе">i</button>`;

const desktopAboutHtml = `<div id="updBannerHost" class="upd-banner-host" role="region" aria-label="Уведомление об обновлении">
  <div class="upd-banner">
    <span class="dot"></span>
    <span class="upd-banner-txt" id="updBannerText">Доступно обновление</span>
    <button type="button" class="upd-banner-btn" id="btn-upd-install">Установить</button>
    <button type="button" class="upd-banner-x" id="btn-upd-dismiss" title="Скрыть" aria-label="Скрыть">×</button>
  </div>
</div>

<section class="about-screen" id="about-screen" aria-label="О программе" aria-hidden="true">
  <div class="about-base"></div>
  <video class="about-video" id="about-video" muted loop playsinline preload="metadata">
    <source src="assets/about-bg.mp4" type="video/mp4">
  </video>
  <div class="about-shade"></div>
  <div class="about-top">
    <button class="about-close" id="btn-about-close" type="button" aria-label="Закрыть">×</button>
  </div>
  <div class="about-card">
    <div class="about-kicker">Desktop utility</div>
    <h1 class="about-title">YaPanoRipper</h1>
    <div class="about-version">Версия 2.2</div>
    <p class="about-desc">Скачивание панорам Яндекс Карт в оригинальном разрешении с потоковой склейкой и ротацией User-Agent.</p>
    <div class="about-status" id="about-status">Установлена актуальная версия</div>
    <div class="about-actions">
      <button class="about-btn primary" id="about-update-btn" type="button">Проверить обновления</button>
      <button class="about-btn" id="btn-about-github" type="button">GitHub</button>
    </div>
    <div class="about-build">Desktop v2.2 · Windows · macOS · Linux</div>
  </div>
</section>`;

const desktopBody = renderBody({
  subtitle: 'Yandex Maps · Desktop 2.2',
  desktopControls: desktopControlsHtml,
  shortUrlHint: ' (включая короткие /-/ ссылки)',
  aboutSection: desktopAboutHtml,
});

const desktopHtml = `<!DOCTYPE html>
<!--
  YaPanoRipper Desktop
  Copyright (c) 2026 SkyNeko1
  Licensed under the Elastic License 2.0.
  Source: https://github.com/yapanoripper/YaPanoRipper
-->
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="description" content="Десктоп-утилита для скачивания панорам Яндекс Карт в оригинальном разрешении.">
<meta name="referrer" content="no-referrer">
<title>YaPanoRipper Desktop</title>
<link rel="icon" type="image/png" href="favicon.png">
<link rel="apple-touch-icon" href="favicon.png">
<link rel="stylesheet" href="assets/fonts/fonts.css"/>
<link rel="stylesheet" href="vendor/leaflet.css"/>
<style>
${stylesCss}
</style>
</head>
<body>
${desktopBody}
<script src="vendor/leaflet.js"></script>
<script src="vendor/proj4.js"></script>
<script src="vendor/proj4leaflet.js"></script>
<script src="app.js"></script>
</body>
</html>
`;

const desktopAppJs = `${desktopJs}\n\n${coreJs}\n`;

const targets = [
  { file: path.join(ROOT, 'index.html'), content: webHtml },
  { file: path.join(ROOT, 'windows', 'dist', 'index.html'), content: desktopHtml },
  { file: path.join(ROOT, 'windows', 'dist', 'app.js'), content: desktopAppJs },
];

const checkOnly = process.argv.includes('--check');
let mismatch = false;

for (const t of targets) {
  const normNew = t.content.replace(/\r\n/g, '\n');
  if (checkOnly) {
    const existing = fs.existsSync(t.file)
      ? fs.readFileSync(t.file, 'utf8').replace(/\r\n/g, '\n')
      : '';
    if (existing !== normNew) {
      console.error(`Out of sync: ${path.relative(ROOT, t.file)} (run: node scripts/build.mjs)`);
      mismatch = true;
    }
  } else {
    fs.writeFileSync(t.file, normNew, 'utf8');
    console.log(`Built ${path.relative(ROOT, t.file)} (${Buffer.byteLength(normNew)} bytes)`);
  }
}

if (checkOnly && mismatch) {
  process.exit(1);
}
