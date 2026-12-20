/* YaPanoRipper v2.1 — Tauri Desktop Integration */
(function () {
  'use strict';

  const GITHUB_URL = 'https://github.com/yapanoripper/YaPanoRipper';
  const $ = (id) => document.getElementById(id);

  function tauriInvoke(command, args) {
    const inv = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
    if (!inv) return Promise.reject(new Error('Tauri backend unavailable'));
    return inv(command, args);
  }

  function tauriListen(eventName, handler) {
    const listen = window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen;
    if (!listen) return Promise.resolve(() => {});
    return listen(eventName, handler);
  }

  function flash(title, desc, kind, dur) {
    if (window.YPR_TOAST && window.YPR_TOAST.flashToast) {
      window.YPR_TOAST.flashToast(title, desc, kind, dur);
    }
  }

  // Register native Rust capabilities for core.js
  window.YPR_BACKEND = {
    isDesktop: true,
    yandexFindSingle: (req) => tauriInvoke('yandex_api_find', { req }),
    resolveShortUrl: (url) => tauriInvoke('resolve_yandex_short_url', { url }),
    pickSavePath: (defaultName, format) =>
      tauriInvoke('pick_save_path', { defaultName, format }),
    downloadNative: (req) => tauriInvoke('download_panorama_native', { req }),
    cancelNativeDownload: () => tauriInvoke('cancel_panorama_download').catch(() => {}),
    revealInFolder: (path) =>
      tauriInvoke('reveal_in_folder', { path }).catch((e) =>
        flash('Проводник', (e && e.message) || String(e), 'warn', 4000)
      ),
  };

  function summarizeUa(ua) {
    if (!ua) return '';
    const m = ua.match(/(Edg|Firefox|Chrome|Version)\/(\d+)/);
    if (!m) return 'Desktop UA';
    const name = m[1] === 'Edg' ? 'Edge' : (m[1] === 'Version' ? 'Safari' : m[1]);
    return `${name} ${m[2]}`;
  }

  function setPill(state, txt, title) {
    const el = $('protPill');
    if (!el) return;
    el.classList.remove('ok', 'warn', 'err');
    if (state) el.classList.add(state);
    const txtEl = $('protPillTxt');
    if (txtEl) txtEl.textContent = txt;
    if (title) el.title = title;
  }

  function applyStatus(s) {
    if (!s) return;
    if (window.YPR_TOAST && window.YPR_TOAST.setSystemToast) {
      window.YPR_TOAST.setSystemToast(s.toast);
    }
    const srcLabel = s.ua_source === 'external' ? 'внешний пул' : 'встроенный пул';
    const uaShort = summarizeUa(s.ua);
    const tip = `Защита: ${uaShort || 'User-Agent'} (${srcLabel}). Нажми для смены UA`;

    if (s.toast && s.toast.kind === 'err') setPill('err', 'Offline', tip);
    else if (s.toast && s.toast.kind === 'warn') setPill('warn', 'Whitelist', tip);
    else if (s.toast && s.toast.kind === 'info') setPill('warn', 'Updating', tip);
    else if (s.ready || s.ua) setPill('ok', 'Protected', tip);
    else setPill('', 'Booting', 'Инициализация защиты…');
  }

  async function onRotateProtection() {
    const pill = $('protPill');
    if (pill) pill.disabled = true;
    try {
      const s = await tauriInvoke('rotate_protection');
      applyStatus(s);
      flash('Защита обновлена', `Новый профиль: ${summarizeUa(s && s.ua)}`, 'info', 3400);
    } catch (e) {
      flash('Защита', (e && e.message) || String(e), 'warn', 4200);
    } finally {
      if (pill) pill.disabled = false;
    }
  }

  // ── About screen (instant video playback, paused when closed -> 0% idle GPU) ─
  function openAbout() {
    const screen = $('about-screen');
    const video = $('about-video');
    if (!screen) return;
    screen.classList.add('open');
    screen.setAttribute('aria-hidden', 'false');
    if (video) {
      video.play().catch(() => {});
    }
  }

  function closeAbout() {
    const screen = $('about-screen');
    const video = $('about-video');
    if (!screen) return;
    screen.classList.remove('open');
    screen.setAttribute('aria-hidden', 'true');
    if (video) {
      try { video.pause(); } catch (_) {}
    }
  }

  function updateModeText(mode) {
    if (mode === 'portable') return 'Portable';
    if (mode === 'msi') return 'MSI';
    if (mode === 'dmg') return 'macOS DMG';
    if (mode === 'appimage') return 'AppImage';
    if (mode === 'deb') return 'DEB';
    if (mode === 'rpm') return 'RPM';
    return 'Setup';
  }

  function resetUpdateButton() {
    const btn = $('about-update-btn');
    if (!btn) return;
    btn.disabled = false;
    btn.textContent = 'Проверить обновления';
    btn.onclick = () => checkForAppUpdate(false);
  }

  function showUpdateBanner(info) {
    const host = $('updBannerHost');
    const txt = $('updBannerText');
    const btn = $('btn-upd-install');
    if (!host || !txt || !btn) return;
    txt.textContent = `Доступно обновление ${info.latest_version}`;
    btn.disabled = false;
    btn.textContent = 'Установить';
    btn.style.display = '';
    host.classList.add('show');
    document.body.classList.add('has-upd-banner');
  }

  function hideUpdateBanner() {
    const host = $('updBannerHost');
    if (host) host.classList.remove('show');
    document.body.classList.remove('has-upd-banner');
  }

  function applyAvailableUpdateUi(info) {
    const status = $('about-status');
    const btn = $('about-update-btn');
    if (status) {
      status.textContent = `Доступна ${info.latest_version} · ${updateModeText(info.mode)}`;
    }
    if (btn) {
      btn.textContent = 'Установить обновление';
      btn.onclick = installAppUpdate;
      btn.disabled = false;
    }
    showUpdateBanner(info);
  }

  async function checkForAppUpdate(silentStartup) {
    const status = $('about-status');
    const btn = $('about-update-btn');
    if (!silentStartup) {
      if (status) status.textContent = 'Проверяю обновления...';
      if (btn) btn.disabled = true;
    }
    try {
      const info = await tauriInvoke('check_app_update');
      if (info.has_update) {
        applyAvailableUpdateUi(info);
        if (!silentStartup) {
          flash('Обновление найдено', `${info.latest_version} · ${info.asset_name}`, 'info', 4200);
        }
      } else if (!silentStartup) {
        if (status) status.textContent = 'Установлена актуальная версия';
        resetUpdateButton();
        flash('Обновления', 'Установлена актуальная версия', 'info', 3200);
      }
    } catch (e) {
      if (!silentStartup) {
        if (status) status.textContent = 'Не удалось проверить обновления';
        resetUpdateButton();
        flash('Обновления', (e && e.message) || String(e), 'warn', 5200);
      }
    }
  }

  async function installAppUpdate() {
    const status = $('about-status');
    const btn = $('about-update-btn');
    const bannerTxt = $('updBannerText');
    const bannerBtn = $('btn-upd-install');
    if (status) status.textContent = 'Скачиваю обновление...';
    if (btn) btn.disabled = true;
    if (bannerTxt) bannerTxt.textContent = 'Скачиваю обновление...';
    if (bannerBtn) {
      bannerBtn.disabled = true;
      bannerBtn.textContent = 'Загрузка...';
    }
    try {
      const result = await tauriInvoke('install_app_update');
      const doneMsg = (result.mode === 'portable' || result.mode === 'appimage')
        ? 'Проверяю SHA-256, обновляю файл и перезапускаю...'
        : ((result.mode === 'deb' || result.mode === 'rpm')
          ? 'Пакет скачан в Загрузки (SHA-256 проверен)'
          : 'Проверяю SHA-256 и открываю установщик...');
      if (status) status.textContent = doneMsg;
      if (bannerTxt) bannerTxt.textContent = doneMsg;
      if (bannerBtn) bannerBtn.style.display = 'none';
      flash('Обновление', `${result.version} · ${result.asset_name}`, 'info', 5200);
    } catch (e) {
      if (status) status.textContent = 'Не удалось установить обновление';
      if (bannerTxt) bannerTxt.textContent = 'Ошибка обновления';
      if (bannerBtn) {
        bannerBtn.disabled = false;
        bannerBtn.textContent = 'Повторить';
      }
      resetUpdateButton();
      flash('Обновление', (e && e.message) || String(e), 'err', 6500);
    }
  }

  function openGithubExternal(e) {
    if (e) e.preventDefault();
    tauriInvoke('open_github').catch(() => window.open(GITHUB_URL, '_blank'));
  }

  function initDesktop() {
    // Allow right-click Copy/Cut/Paste inside text inputs while keeping WebView2 chrome clean elsewhere
    window.addEventListener('contextmenu', (e) => {
      if (e.target && typeof e.target.closest === 'function' && e.target.closest('input, textarea')) {
        return;
      }
      e.preventDefault();
    });

    const ghLink = $('ghLink');
    if (ghLink) ghLink.addEventListener('click', openGithubExternal);

    const pill = $('protPill');
    if (pill) pill.addEventListener('click', onRotateProtection);

    const btnAbout = $('btn-about');
    if (btnAbout) btnAbout.addEventListener('click', openAbout);

    const btnAboutClose = $('btn-about-close');
    if (btnAboutClose) btnAboutClose.addEventListener('click', closeAbout);

    const btnAboutGh = $('btn-about-github');
    if (btnAboutGh) btnAboutGh.addEventListener('click', openGithubExternal);

    const btnUpdInstall = $('btn-upd-install');
    if (btnUpdInstall) btnUpdInstall.addEventListener('click', installAppUpdate);

    const btnUpdDismiss = $('btn-upd-dismiss');
    if (btnUpdDismiss) btnUpdDismiss.addEventListener('click', hideUpdateBanner);

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const screen = $('about-screen');
        if (screen && screen.classList.contains('open')) {
          closeAbout();
        }
      }
    });

    resetUpdateButton();

    // Event-driven updates (zero 1s polling!)
    tauriListen('status-changed', (ev) => applyStatus(ev && ev.payload)).catch(() => {});
    tauriListen('pano-progress', (ev) => {
      const p = ev && ev.payload;
      if (p && window.YPR_PROGRESS) {
        window.YPR_PROGRESS.updateProgressUi(p.done, p.total, p.failed, p.phase);
      }
    }).catch(() => {});
    tauriListen('update-progress', (ev) => {
      const p = ev && ev.payload;
      if (p && typeof p.pct === 'number') {
        const msg = `Скачиваю обновление... ${p.pct}%`;
        const status = $('about-status');
        const bannerTxt = $('updBannerText');
        if (status) status.textContent = msg;
        if (bannerTxt) bannerTxt.textContent = msg;
      }
    }).catch(() => {});

    tauriInvoke('get_status')
      .then(applyStatus)
      .catch(() => setPill('err', 'No backend', 'Нет связи с Tauri backend'));

    // Automatic silent update check on startup -> shows top "Доступно обновление [Установить]" banner
    setTimeout(() => checkForAppUpdate(true), 2200);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDesktop, { once: true });
  } else {
    initDesktop();
  }
})();

/* YaPanoRipper v2.1 — Shared Core (Web + Tauri Desktop) */
(function () {
  'use strict';

  const QUALITY_LEVELS = [
    { label: 'HI-RES',  desc: 'Максимальное' },
    { label: 'HIGH',    desc: 'Высокое' },
    { label: 'MEDIUM',  desc: 'Среднее' },
    { label: 'LOW',     desc: 'Быстрая загрузка' },
    { label: 'PREVIEW', desc: 'Миниатюра' },
    { label: 'MINI',    desc: 'Эскиз' },
  ];

  const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 760;
  const BATCH = IS_MOBILE ? 5 : 12;
  const MAX_TILE_ATTEMPTS = 3;
  const HAS_OFFSCREEN = typeof OffscreenCanvas !== 'undefined';
  const STORAGE_FORMAT_KEY = 'yapanoripper.exportFormat';
  const STORAGE_QUALITY_KEY = 'yapanoripper.exportQuality';
  const WEBP_MAX_DIM = 16383;
  const OID_RE = /^\d{1,12}_\d{1,12}_\d{1,6}_\d{1,12}$/;
  const IMAGE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

  const $ = (id) => document.getElementById(id);
  const backend = () => window.YPR_BACKEND || null;
  const isDesktop = () => Boolean(backend() && backend().isDesktop);

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  // ── Toast helper (used in both Web and Desktop) ─────────────────────────────
  let _toastLockUntil = 0;
  function setSystemToast(t) {
    if (Date.now() < _toastLockUntil) return;
    const host = $('toastHost');
    if (!host) return;
    if (!t) {
      host.classList.remove('show', 'info', 'warn', 'err');
      return;
    }
    host.classList.remove('info', 'warn', 'err');
    host.classList.add(t.kind || 'info');
    $('toastTitle').textContent = t.title || '';
    $('toastDesc').textContent = t.desc || '';
    host.classList.add('show');
  }

  function flashToast(title, desc, kind, durationMs) {
    const dur = durationMs || 4000;
    _toastLockUntil = Date.now() + dur;
    const host = $('toastHost');
    if (!host) return;
    host.classList.remove('info', 'warn', 'err');
    host.classList.add(kind || 'info');
    $('toastTitle').textContent = title || '';
    $('toastDesc').textContent = desc || '';
    host.classList.add('show');
    setTimeout(() => {
      if (Date.now() >= _toastLockUntil) {
        host.classList.remove('show', 'info', 'warn', 'err');
      }
    }, dur + 40);
  }

  window.YPR_TOAST = { setSystemToast, flashToast };

  // ── Tile fetching with AbortController & HTTP 404 distinction ───────────────
  function tileUrl(id, zoom, x, y) {
    return `https://pano.maps.yandex.net/${id}/${zoom}.${x | 0}.${y | 0}`;
  }

  class TileNotFoundError extends Error {
    constructor() {
      super('tile 404');
      this.notFound = true;
    }
  }

  async function fetchTileSource(url, signal) {
    if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const resp = await fetch(url, { referrerPolicy: 'no-referrer', signal });
    if (resp.status === 404 || resp.status === 410) {
      throw new TileNotFoundError();
    }
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    const blob = await resp.blob();
    if (typeof createImageBitmap === 'function') {
      return await createImageBitmap(blob);
    }
    return await decodeBlobImage(blob, signal);
  }

  function decodeBlobImage(blob, signal) {
    return new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      const cleanup = () => {
        try { URL.revokeObjectURL(objUrl); } catch (_) {}
      };
      if (signal) {
        signal.addEventListener('abort', () => {
          img.src = '';
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
      }
      img.onload = () => { cleanup(); resolve(img); };
      img.onerror = () => { cleanup(); reject(new Error('tile decode failed')); };
      img.src = objUrl;
    });
  }

  async function loadTileRetry(url, signal) {
    let lastErr = null;
    for (let a = 0; a < MAX_TILE_ATTEMPTS; a++) {
      if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        return await fetchTileSource(url, signal);
      } catch (e) {
        if (e && (e.name === 'AbortError' || e.notFound)) throw e;
        lastErr = e;
        if (a < MAX_TILE_ATTEMPTS - 1) {
          await sleep(250 * Math.pow(3, a) + Math.random() * 200);
        }
      }
    }
    throw lastErr;
  }

  // Adaptive-concurrency pool: halves concurrency only on transient/rate-limit errors (ignores 404s)
  async function runPool(items, initialLimit, worker, shouldStop) {
    let idx = 0, running = 0, doneCount = 0;
    let limit = Math.max(1, initialLimit);
    let recentFails = 0, recentOks = 0;
    const stopped = () => Boolean(shouldStop && shouldStop());

    return new Promise((resolve) => {
      if (items.length === 0) return resolve({ cancelled: false });
      function finishIfDone() {
        if (doneCount === items.length || (stopped() && running === 0)) {
          resolve({ cancelled: stopped() });
          return true;
        }
        return false;
      }
      function pump() {
        if (finishIfDone()) return;
        while (running < limit && idx < items.length && !stopped()) {
          const i = idx++;
          running++;
          Promise.resolve(worker(items[i], i)).then(
            (res) => {
              running--;
              doneCount++;
              if (res && res.transientFail) {
                recentFails++;
                recentOks = 0;
                if (recentFails >= 3 && limit > 2) {
                  limit = Math.max(2, Math.floor(limit / 2));
                  recentFails = 0;
                }
              } else {
                recentOks++;
                if (recentOks > 10 && limit < initialLimit) {
                  limit++;
                  recentOks = 0;
                }
                recentFails = Math.max(0, recentFails - 1);
              }
              if (!finishIfDone()) pump();
            },
            () => {
              running--;
              doneCount++;
              if (!finishIfDone()) pump();
            }
          );
        }
        finishIfDone();
      }
      pump();
    });
  }

  // ── Canvas capability & export helpers ──────────────────────────────────────
  function canAllocateWebCanvas(w, h) {
    if (isDesktop()) return w <= 65535 && h <= 65535;
    if (!w || !h) return false;
    // iOS Safari caps canvas area at 16,777,216 px; desktop browsers allow ~268M px (16384^2) or more
    const isIOS = /iP(hone|ad|od)/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    if (isIOS && w * h > 16777216) return false;
    if (w > 32767 || h > 32767 || w * h > 268435456) return false;
    return true;
  }

  function makeCanvas(w, h) {
    if (HAS_OFFSCREEN) {
      try {
        const oc = new OffscreenCanvas(w, h);
        if (oc.getContext('2d')) return oc;
      } catch (_) {}
    }
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function canvasToBlob(canvas, type, quality) {
    if (canvas.convertToBlob) return canvas.convertToBlob({ type, quality });
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Браузер не смог закодировать изображение в выбранном формате.'))),
        type,
        quality
      );
    });
  }

  // ── Zero-copy EXIF (GPS + DateTimeOriginal) & 360° GPano XMP for JPEG ───────
  function wrapApp1Segment(payloadBytes) {
    const len = payloadBytes.length + 2;
    const seg = new Uint8Array(2 + payloadBytes.length + 2);
    seg[0] = 0xff;
    seg[1] = 0xe1;
    seg[2] = (len >> 8) & 0xff;
    seg[3] = len & 0xff;
    seg.set(payloadBytes, 4);
    return seg;
  }

  function gpsDmsSafe(value, maxDeg) {
    const abs = Math.min(maxDeg, Math.max(0, Math.abs(Number(value) || 0)));
    const totalMicro = Math.round(abs * 3600000000);
    const deg = Math.floor(totalMicro / 3600000000);
    const rem = totalMicro - deg * 3600000000;
    const min = Math.floor(rem / 60000000);
    const sec = rem - min * 60000000;
    return [[deg, 1], [min, 1], [sec, 1000000]];
  }

  function formatExifDateTimeUtc(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
    const d = new Date(ts * 1000);
    if (Number.isNaN(d.getTime())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}:${pad(d.getUTCMonth() + 1)}:${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}\0`;
  }

  function buildExifSegment(lat, lon, timestamp) {
    const hasCoords = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    const dtStr = formatExifDateTimeUtc(timestamp);
    if (!hasCoords && !dtStr) return null;

    const enc = new TextEncoder();
    const swBytes = enc.encode('YaPanoRipper 2.1\0');
    const dtBytes = dtStr ? enc.encode(dtStr) : null;

    let ifd0Entries = 1 + (dtBytes ? 1 : 0) + (hasCoords ? 1 : 0);
    const ifd0Offset = 8;
    let cursor = ifd0Offset + 2 + ifd0Entries * 12 + 4;

    const swOffset = cursor;
    cursor += swBytes.length;
    if (cursor % 2 !== 0) cursor += 1;

    let exifIfdOffset = 0, dtOffset = 0;
    if (dtBytes) {
      exifIfdOffset = cursor;
      dtOffset = exifIfdOffset + 2 + 12 + 4;
      cursor = dtOffset + 20;
    }

    let gpsOffset = 0, latOffset = 0, lonOffset = 0;
    if (hasCoords) {
      gpsOffset = cursor;
      latOffset = gpsOffset + 2 + 5 * 12 + 4;
      lonOffset = latOffset + 24;
      cursor = lonOffset + 24;
    }

    const payload = new Uint8Array(6 + cursor);
    payload.set([0x45, 0x78, 0x69, 0x66, 0, 0], 0);
    const tiff = 6;
    const view = new DataView(payload.buffer);
    payload[tiff] = 0x49;
    payload[tiff + 1] = 0x49;
    view.setUint16(tiff + 2, 42, true);
    view.setUint32(tiff + 4, ifd0Offset, true);

    function writeEntry(base, index, tag, type, count, value) {
      const pos = tiff + base + 2 + index * 12;
      view.setUint16(pos, tag, true);
      view.setUint16(pos + 2, type, true);
      view.setUint32(pos + 4, count, true);
      if (Array.isArray(value)) {
        payload.fill(0, pos + 8, pos + 12);
        payload.set(value.slice(0, 4), pos + 8);
      } else {
        view.setUint32(pos + 8, value, true);
      }
    }

    view.setUint16(tiff + ifd0Offset, ifd0Entries, true);
    let idx = 0;
    writeEntry(ifd0Offset, idx++, 0x0131, 2, swBytes.length, swOffset);
    payload.set(swBytes, tiff + swOffset);

    if (dtBytes) {
      writeEntry(ifd0Offset, idx++, 0x8769, 4, 1, exifIfdOffset);
      view.setUint16(tiff + exifIfdOffset, 1, true);
      writeEntry(exifIfdOffset, 0, 0x9003, 2, 20, dtOffset);
      view.setUint32(tiff + exifIfdOffset + 2 + 12, 0, true);
      payload.set(dtBytes, tiff + dtOffset);
    }

    if (hasCoords) {
      writeEntry(ifd0Offset, idx++, 0x8825, 4, 1, gpsOffset);
      view.setUint16(tiff + gpsOffset, 5, true);
      writeEntry(gpsOffset, 0, 0x0000, 1, 4, [2, 3, 0, 0]);
      writeEntry(gpsOffset, 1, 0x0001, 2, 2, [lat >= 0 ? 78 : 83, 0, 0, 0]);
      writeEntry(gpsOffset, 2, 0x0002, 5, 3, latOffset);
      writeEntry(gpsOffset, 3, 0x0003, 2, 2, [lon >= 0 ? 69 : 87, 0, 0, 0]);
      writeEntry(gpsOffset, 4, 0x0004, 5, 3, lonOffset);
      view.setUint32(tiff + gpsOffset + 2 + 5 * 12, 0, true);

      const writeRationals = (off, vals) => {
        vals.forEach(([num, den], i) => {
          const p = tiff + off + i * 8;
          view.setUint32(p, num, true);
          view.setUint32(p + 4, den, true);
        });
      };
      writeRationals(latOffset, gpsDmsSafe(lat, 90));
      writeRationals(lonOffset, gpsDmsSafe(lon, 180));
    }

    view.setUint32(tiff + ifd0Offset + 2 + ifd0Entries * 12, 0, true);
    return wrapApp1Segment(payload);
  }

  function buildGpanoXmpSegment(width, height, headingDeg, pitchOriginDeg) {
    const fullW = Math.max(1, width | 0);
    const fullH = Math.max(height | 0, Math.max(1, Math.round(fullW / 2)));
    let cropTop = 0;
    if (height < fullH) {
      if (typeof pitchOriginDeg === 'number' && Number.isFinite(pitchOriginDeg) && pitchOriginDeg > 0 && pitchOriginDeg <= 90) {
        cropTop = Math.min(fullH - height, Math.max(0, Math.round(((90 - pitchOriginDeg) / 180) * fullH)));
      } else {
        cropTop = Math.floor((fullH - height) / 2);
      }
    }
    const headingAttr = (typeof headingDeg === 'number' && Number.isFinite(headingDeg))
      ? `\n      GPano:PoseHeadingDegrees="${(((headingDeg % 360) + 360) % 360).toFixed(2)}"`
      : '';

    const xml =
      `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
      `<x:xmpmeta xmlns:x="adobe:ns:meta/">` +
      `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
      `<rdf:Description rdf:about="" xmlns:GPano="http://ns.google.com/photos/1.0/panorama/"` +
      `\n      GPano:UsePanoramaViewer="True"` +
      `\n      GPano:StitchingSoftware="YaPanoRipper 2.1"` +
      `\n      GPano:ProjectionType="equirectangular"` +
      `\n      GPano:FullPanoWidthPixels="${fullW}"` +
      `\n      GPano:FullPanoHeightPixels="${fullH}"` +
      `\n      GPano:CroppedAreaImageWidthPixels="${width | 0}"` +
      `\n      GPano:CroppedAreaImageHeightPixels="${height | 0}"` +
      `\n      GPano:CroppedAreaLeftPixels="0"` +
      `\n      GPano:CroppedAreaTopPixels="${cropTop}"${headingAttr}/>` +
      `</rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

    const enc = new TextEncoder();
    const hdr = enc.encode('http://ns.adobe.com/xap/1.0/\0');
    const body = enc.encode(xml);
    const payload = new Uint8Array(hdr.length + body.length);
    payload.set(hdr, 0);
    payload.set(body, hdr.length);
    return wrapApp1Segment(payload);
  }

  async function addMetadataToJpegBlob(blob, meta) {
    try {
      // Zero-copy header inspection: reads at most 64 KB instead of copying 120+ MB into RAM!
      const headLen = Math.min(blob.size, 65536);
      const head = new Uint8Array(await blob.slice(0, headLen).arrayBuffer());
      if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return blob;

      let insertAt = 2;
      while (insertAt + 4 < head.length && head[insertAt] === 0xff) {
        const marker = head[insertAt + 1];
        if (marker < 0xe0 || marker > 0xef) break;
        const size = (head[insertAt + 2] << 8) | head[insertAt + 3];
        if (size < 2 || insertAt + 2 + size > blob.size) break;
        insertAt += 2 + size;
      }

      const parts = [blob.slice(0, insertAt)];
      const exif = buildExifSegment(Number(meta.pano_lat), Number(meta.pano_lon), meta.timestamp);
      if (exif) parts.push(exif);
      const xmp = buildGpanoXmpSegment(meta.width, meta.height, meta.heading_deg, meta.pitch_origin_deg);
      if (xmp) parts.push(xmp);
      parts.push(blob.slice(insertAt));
      return new Blob(parts, { type: 'image/jpeg' });
    } catch (_) {
      return blob;
    }
  }

  // ── Export format, compression & smart filenames ────────────────────────────
  function getSelectedFormat() {
    const el = $('format-select');
    const v = el ? el.value : 'jpeg';
    return v === 'png' || v === 'webp' ? v : 'jpeg';
  }

  function getSelectedQualityInt() {
    const el = $('quality-select');
    const n = parseInt(el ? el.value : '92', 10);
    return Number.isFinite(n) ? Math.min(100, Math.max(50, n)) : 92;
  }

  function loadSavedPrefs() {
    try {
      const f = localStorage.getItem(STORAGE_FORMAT_KEY);
      if (f === 'png' || f === 'webp' || f === 'jpeg') {
        const fsel = $('format-select');
        if (fsel) fsel.value = f;
      }
      const q = localStorage.getItem(STORAGE_QUALITY_KEY);
      if (q && $('quality-select')) {
        if (['92', '98', '82'].includes(q)) $('quality-select').value = q;
      }
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_FORMAT_KEY, getSelectedFormat());
      localStorage.setItem(STORAGE_QUALITY_KEY, String(getSelectedQualityInt()));
    } catch (_) {}
  }

  function formatExt(format) {
    if (format === 'png') return 'png';
    if (format === 'webp') return 'webp';
    return 'jpg';
  }

  function formatMime(format) {
    if (format === 'png') return 'image/png';
    if (format === 'webp') return 'image/webp';
    return 'image/jpeg';
  }

  function normalizeFilename(name, format) {
    const fallback = 'panorama';
    const clean = String(name || fallback)
      .replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_')
      .replace(/\.(jpe?g|png|webp)$/i, '')
      .trim()
      .slice(0, 180) || fallback;
    return `${clean}.${formatExt(format)}`;
  }

  function buildSmartFilename(data, format) {
    const parts = [data.provider === 'air' ? 'aero' : 'pano'];
    if (data.year_label) {
      parts.push(String(data.year_label).replace(/[^0-9A-Za-zА-Яа-я_-]/g, ''));
    } else if (data.timestamp) {
      const y = new Date(data.timestamp * 1000).getUTCFullYear();
      if (y >= 2000 && y <= 2100) parts.push(String(y));
    }
    if (data.address) {
      const slug = data.address
        .replace(/[\/\\:*?"<>|,.;]+/g, ' ')
        .trim()
        .replace(/\s+/g, '_')
        .slice(0, 48);
      if (slug) parts.push(slug);
    } else if (Number.isFinite(data.pano_lat) && Number.isFinite(data.pano_lon)) {
      parts.push(`${data.pano_lat.toFixed(5)}_${data.pano_lon.toFixed(5)}`);
    } else if (data.image_id) {
      parts.push(data.image_id.slice(0, 16));
    }
    return normalizeFilename(parts.filter(Boolean).join('_'), format);
  }

  function syncExportControls() {
    const format = getSelectedFormat();
    const qSel = $('quality-select');
    if (qSel) qSel.style.display = format === 'png' ? 'none' : '';

    const metaTag = $('meta-info-tag');
    if (metaTag) {
      if (format === 'jpeg') {
        metaTag.textContent = '✦ JPEG · 360° GPano XMP + EXIF GPS';
      } else if (format === 'png') {
        metaTag.textContent = '✦ PNG без потерь';
      } else {
        metaTag.textContent = '✦ WebP сжатие';
      }
    }

    const zInfo = foundData && selectedZoom !== null ? foundData.zooms[selectedZoom] : null;
    const webpOpt = document.querySelector('#format-select option[value="webp"]');
    const webpNote = $('webp-limit-note');
    const exceedsWebp = Boolean(zInfo && (zInfo.width > WEBP_MAX_DIM || zInfo.height > WEBP_MAX_DIM));
    if (webpOpt) {
      webpOpt.disabled = exceedsWebp;
      webpOpt.textContent = exceedsWebp ? 'WebP (≤16K)' : 'WebP';
    }
    if (webpNote) {
      webpNote.textContent = exceedsWebp ? 'WebP ограничен 16383 px' : '';
    }
    if (exceedsWebp && format === 'webp') {
      $('format-select').value = 'jpeg';
      return syncExportControls();
    }

    savePrefs();
    const fnInput = $('filename');
    if (fnInput) {
      if (fnInput.dataset.auto === '1' && foundData) {
        fnInput.value = buildSmartFilename(foundData, format);
      } else {
        fnInput.value = normalizeFilename(fnInput.value, format);
      }
    }
  }

  // ── Yandex Panorama API & URL/OID/Coordinate parsing ────────────────────────
  function formatCaptureDate(ts) {
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts * 1000);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('ru-RU', { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function parseApiResponse(data, provider) {
    try {
      const root = (data && data.data) || {};
      const inner = root.Data;
      if (!inner) return null;
      const annot = root.Annotation || {};
      const imgs = inner.Images || inner.images || {};
      const zooms = (imgs.Zooms || imgs.zooms || [])
        .map((z) => ({
          width: typeof z.width === 'number' && Number.isFinite(z.width) ? Math.trunc(z.width) : 0,
          height: typeof z.height === 'number' && Number.isFinite(z.height) ? Math.trunc(z.height) : 0,
        }))
        .filter((z) => z.width > 0 && z.height > 0);
      if (!zooms.length) return null;

      const tiles = imgs.Tiles || imgs.tiles || {};
      const imageId = String(imgs.imageId || imgs.image_id || inner.panoramaId || '');
      if (!IMAGE_ID_RE.test(imageId)) return null;

      const panoramaId = String(inner.panoramaId || '');
      const coords = (inner.Point || {}).coordinates || [];
      const panoLon = typeof coords[0] === 'number' && Number.isFinite(coords[0]) ? coords[0] : null;
      const panoLat = typeof coords[1] === 'number' && Number.isFinite(coords[1]) ? coords[1] : null;
      const address =
        ((inner.Address || annot.Address || {}).formatted) ||
        ((inner.Point || {}).name) ||
        '';
      const timestamp = typeof inner.timestamp === 'number' && Number.isFinite(inner.timestamp)
        ? Math.trunc(inner.timestamp)
        : null;

      const origin = ((inner.EquirectangularProjection || {}).Origin) || [];
      const headingDeg = typeof origin[0] === 'number' && Number.isFinite(origin[0]) ? origin[0] : null;
      const pitchOriginDeg = typeof origin[1] === 'number' && Number.isFinite(origin[1]) ? origin[1] : null;

      const rawHist = annot.HistoricalPanoramas || inner.HistoricalPanoramas || [];
      const histMap = new Map();
      if (Array.isArray(rawHist)) {
        for (const item of rawHist) {
          const conn = (item && item.Connection) || {};
          const hOid = String(conn.oid || '').trim();
          if (!OID_RE.test(hOid)) continue;
          const hTs = typeof item.timestamp === 'number' && Number.isFinite(item.timestamp)
            ? Math.trunc(item.timestamp)
            : null;
          const hYear = conn.name
            ? String(conn.name).trim()
            : (hTs ? String(new Date(hTs * 1000).getUTCFullYear()) : hOid.slice(-4));
          histMap.set(hOid, { oid: hOid, label: hYear, timestamp: hTs });
        }
      }
      if (OID_RE.test(panoramaId) && !histMap.has(panoramaId)) {
        const curYear = timestamp
          ? String(new Date(timestamp * 1000).getUTCFullYear())
          : 'Текущая';
        histMap.set(panoramaId, { oid: panoramaId, label: curYear, timestamp });
      }
      const historical = Array.from(histMap.values()).sort((a, b) => {
        if (a.timestamp && b.timestamp) return b.timestamp - a.timestamp;
        return String(b.label).localeCompare(String(a.label), 'ru', { numeric: true });
      });

      const activeHist = histMap.get(panoramaId);

      return {
        provider: provider === 'air' ? 'air' : 'streetview',
        panorama_id: panoramaId,
        image_id: imageId,
        zooms,
        tile_width: tiles.width || 512,
        tile_height: tiles.height || 512,
        pano_lon: panoLon,
        pano_lat: panoLat,
        address,
        timestamp,
        year_label: activeHist ? activeHist.label : null,
        heading_deg: headingDeg,
        pitch_origin_deg: pitchOriginDeg,
        historical,
      };
    } catch (_) {
      return null;
    }
  }

  function yandexHttpError(status) {
    if (status === 429) return 'Яндекс.Карты временно ограничили запросы (HTTP 429). Попробуй чуть позже.';
    return `Ошибка API Яндекса (HTTP ${status}). Попробуй другую точку или повтори позже.`;
  }

  let _lastFindError = null;

  async function yandexFindSingle({ oid, lat, lon, provider }) {
    const p = provider === 'air' ? 'air' : 'streetview';
    const layer = p === 'air' ? 'sta' : 'stv';

    try {
      let status = 0;
      let body = null;

      if (isDesktop() && backend().yandexFindSingle) {
        const res = await backend().yandexFindSingle({ oid: oid || null, lat, lon, layer, provider: p });
        status = res.status;
        body = res.body;
      } else {
        const query = oid
          ? `oid=${encodeURIComponent(oid)}`
          : `ll=${encodeURIComponent(`${lon},${lat}`)}`;
        const url = `https://api-maps.yandex.ru/services/panoramas/1.x/?l=${layer}&lang=ru_RU&${query}&origin=userAction&provider=${p}`;
        const r = await fetch(url, { referrerPolicy: 'no-referrer' });
        status = r.status;
        if (r.ok) body = await r.json();
      }

      if (status < 200 || status >= 300) {
        _lastFindError = yandexHttpError(status);
        return null;
      }
      if (!body || body.status !== 'success') {
        _lastFindError = 'Панорама в этой точке не найдена';
        return null;
      }
      const parsed = parseApiResponse(body, p);
      if (parsed) return parsed;
      _lastFindError = 'Панорама в этой точке не найдена';
      return null;
    } catch (e) {
      _lastFindError = e && e.name === 'TypeError'
        ? 'Не удалось получить данные от Яндекс.Карт. Проверь подключение к интернету.'
        : `Ошибка: ${(e && e.message) || String(e)}`;
      return null;
    }
  }

  async function yandexFind(params) {
    _lastFindError = null;
    const { oid, lat, lon } = params;
    const provider = params.provider || 'unknown';
    const providers = provider === 'unknown' ? ['air', 'streetview'] : [provider];
    for (const p of providers) {
      const res = await yandexFindSingle({ oid, lat, lon, provider: p });
      if (res) return res;
    }
    return null;
  }

  function extractFirstUrl(rawText) {
    const trimmed = String(rawText || '').trim();
    const m = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
    return m ? m[0] : trimmed;
  }

  function isAllowedYandexHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    if (h === 'ya.ru' || h.endsWith('.ya.ru')) return true;
    return /^(?:[a-z0-9-]+\.)*yandex\.(?:ru|com|com\.tr|kz|by|uz|co\.il|az|am|ge|md|tj|tm|ee|lt|lv|eu)$/i.test(h);
  }

  function isShortYandexUrl(u) {
    return /^\/maps\/-\/[A-Za-z0-9_-]+/i.test(u.pathname) || (u.hostname === 'ya.ru' && /^\/maps\/-\//i.test(u.pathname));
  }

  function parseLonLatPair(str) {
    if (!str) return null;
    const parts = String(str).split(',');
    if (parts.length < 2) return null;
    const lon = parseFloat(parts[0]);
    const lat = parseFloat(parts[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat, lon };
  }

  function parseYandexUrl(rawInput) {
    const candidate = extractFirstUrl(rawInput);
    if (!candidate) return { error: 'Вставь ссылку Яндекс.Карт' };

    // Also allow pasting a bare OID straight into the URL field!
    if (OID_RE.test(candidate)) {
      return { oid: candidate, provider: 'unknown' };
    }

    let u;
    try {
      u = new URL(candidate);
    } catch (_) {
      return { error: 'Некорректная ссылка. Вставь полную ссылку https://yandex.ru/maps/...' };
    }

    if (!isAllowedYandexHost(u.hostname)) {
      return { error: 'Ссылка должна вести на Яндекс.Карты (yandex.ru/maps/...)' };
    }

    if (isShortYandexUrl(u)) {
      return { shortUrl: u.toString() };
    }

    const decodedHref = (() => {
      try { return decodeURIComponent(u.href); } catch (_) { return u.href; }
    })();
    const qs = new URLSearchParams(u.search);
    const isAir =
      decodedHref.includes('panorama[air]=true') ||
      qs.get('panorama[air]') === 'true' ||
      qs.get('l') === 'sta' ||
      (qs.get('l') || '').split(',').includes('sta');

    const oid = qs.get('panorama[id]') || qs.get('panorama[oid]') || qs.get('oid');
    if (oid && OID_RE.test(oid.trim())) {
      return { oid: oid.trim(), provider: isAir ? 'air' : 'unknown' };
    }

    const oidMatch = decodedHref.match(/panorama\[(?:id|oid)\]=(\d{1,12}_\d{1,12}_\d{1,6}_\d{1,12})/);
    if (oidMatch) {
      return { oid: oidMatch[1], provider: isAir ? 'air' : 'unknown' };
    }

    const pair =
      parseLonLatPair(qs.get('panorama[point]')) ||
      parseLonLatPair(qs.get('whatshere[point]')) ||
      parseLonLatPair(qs.get('sll')) ||
      parseLonLatPair(qs.get('ll'));

    if (pair) {
      return { lat: pair.lat, lon: pair.lon, provider: isAir ? 'air' : 'unknown' };
    }

    const atMatch = decodedHref.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (atMatch) {
      const lat = parseFloat(atMatch[1]);
      const lon = parseFloat(atMatch[2]);
      if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon, provider: isAir ? 'air' : 'unknown' };
      }
    }

    return { error: 'В ссылке не найдены ни OID панорамы, ни координаты' };
  }

  function haversine(lat1, lon1, lat2, lon2) {
    const R = 6371000, p = Math.PI / 180;
    const a = 0.5 - Math.cos((lat2 - lat1) * p) / 2 +
      Math.cos(lat1 * p) * Math.cos(lat2 * p) * (1 - Math.cos((lon2 - lon1) * p)) / 2;
    return R * 2 * Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
  }

  // ── Map, Layers, Panorama Coverage Overlay & Address Search ─────────────────
  let map = null;
  let clickMarker = null;
  let satLayer = null;
  let sklLayer = null;
  let schemeLayer = null;
  let panoCoverageLayer = null;
  let coverageEnabled = false;

  function initMap() {
    proj4.defs(
      'EPSG:3395',
      '+proj=merc +a=6378137 +b=6356752.3142 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs'
    );
    const resolutions = [];
    for (let i = 0; i <= 20; i++) resolutions.push(156543.03392800014 / Math.pow(2, i));

    const yandexCRS = new L.Proj.CRS(
      'EPSG:3395',
      '+proj=merc +a=6378137 +b=6356752.3142 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +wktext +no_defs',
      { resolutions, origin: [-20037508.34, 20037508.34] }
    );

    map = L.map('map', {
      crs: yandexCRS,
      zoomControl: true,
      attributionControl: false,
      preferCanvas: true,
      fadeAnimation: true,
      zoomAnimation: true,
      markerZoomAnimation: true,
      inertia: true,
      inertiaDeceleration: 2200,
      inertiaMaxSpeed: 1500,
      easeLinearity: 0.1,
      zoomSnap: 0,
      zoomDelta: 0.5,
      wheelDebounceTime: 50,
      wheelPxPerZoomLevel: 180,
    }).setView([55.7558, 37.6173], 13);

    satLayer = L.tileLayer(
      'https://core-sat.maps.yandex.net/tiles?l=sat&x={x}&y={y}&z={z}&scale=1&lang=ru_RU',
      { maxZoom: 19, maxNativeZoom: 19 }
    );
    sklLayer = L.tileLayer(
      'https://core-renderer-tiles.maps.yandex.net/tiles?l=skl&x={x}&y={y}&z={z}&scale=1&lang=ru_RU',
      { maxZoom: 19, maxNativeZoom: 19, pane: 'overlayPane' }
    );
    schemeLayer = L.tileLayer(
      'https://core-renderer-tiles.maps.yandex.net/tiles?l=map&x={x}&y={y}&z={z}&scale=1&lang=ru_RU&theme=dark',
      { maxZoom: 19, maxNativeZoom: 19 }
    );
    panoCoverageLayer = L.tileLayer(
      'https://core-stv-renderer.maps.yandex.net/2.x/tiles?l=stv,sta&x={x}&y={y}&z={z}&scale=1&v=2025.01.01.00.00-1',
      { maxZoom: 19, maxNativeZoom: 19, pane: 'overlayPane', opacity: 0.94 }
    );

    setBaseLayer('hybrid');
    applyCoverageOverlay(coverageEnabled);

    map.on('mousemove', (e) => {
      $('map-coords').textContent = `${e.latlng.lat.toFixed(6)},  ${e.latlng.lng.toFixed(6)}`;
    });

    map.on('click', (e) => {
      const { lat, lng } = e.latlng;
      $('lat').value = lat.toFixed(7);
      $('lon').value = lng.toFixed(7);
      const hint = $('map-hint');
      if (hint) hint.style.display = 'none';
      placeMarker(lat, lng, false);
      // On mobile map view, clicking directly searches for a panorama at the tapped point!
      if (window.innerWidth <= 760) {
        onFindCoords();
      }
    });
  }

  function setBaseLayer(mode) {
    if (!map) return;
    [satLayer, sklLayer, schemeLayer].forEach((l) => {
      if (l && map.hasLayer(l)) map.removeLayer(l);
    });
    if (mode === 'sat') {
      satLayer.addTo(map);
    } else if (mode === 'map') {
      schemeLayer.addTo(map);
    } else {
      satLayer.addTo(map);
      sklLayer.addTo(map);
    }
    if (coverageEnabled && panoCoverageLayer) {
      if (map.hasLayer(panoCoverageLayer)) map.removeLayer(panoCoverageLayer);
      panoCoverageLayer.addTo(map);
    }
    document.querySelectorAll('[data-base-layer]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.baseLayer === mode);
    });
  }

  function applyCoverageOverlay(enabled) {
    coverageEnabled = Boolean(enabled);
    const btn = $('btn-toggle-cov');
    if (btn) btn.classList.toggle('active', coverageEnabled);
    if (!map || !panoCoverageLayer) return;
    if (coverageEnabled) {
      if (!map.hasLayer(panoCoverageLayer)) panoCoverageLayer.addTo(map);
    } else if (map.hasLayer(panoCoverageLayer)) {
      map.removeLayer(panoCoverageLayer);
    }
  }

  function placeMarker(lat, lng, confirmed) {
    if (!map) return;
    if (clickMarker) map.removeLayer(clickMarker);
    clickMarker = L.circleMarker([lat, lng], {
      radius: confirmed ? 9 : 7,
      color: '#ffffff',
      weight: 2,
      fillColor: confirmed ? '#00b4ff' : '#2a3a50',
      fillOpacity: confirmed ? 1 : 0.75,
    }).addTo(map);
  }

  // ── Geocoder Search (Photon OSM + Open-Meteo fallback) ──────────────────────
  let _searchAbort = null;
  let _searchTimer = null;

  async function queryGeocoder(q, signal) {
    // Allow typing coordinates directly in the map search bar!
    const coordMatch = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (coordMatch) {
      const a = parseFloat(coordMatch[1]);
      const b = parseFloat(coordMatch[2]);
      if (Math.abs(a) <= 90 && Math.abs(b) <= 180) {
        return [{ title: `${a.toFixed(6)}, ${b.toFixed(6)}`, sub: 'Координаты', lat: a, lon: b, zoom: 16 }];
      }
    }

    try {
      const r = await fetch(
        `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6`,
        { referrerPolicy: 'no-referrer', signal }
      );
      if (r.ok) {
        const d = await r.json();
        const items = (d.features || [])
          .map((f) => {
            const c = (f.geometry && f.geometry.coordinates) || [];
            const p = f.properties || {};
            if (!Number.isFinite(c[1]) || !Number.isFinite(c[0])) return null;
            const title = p.name || p.street || p.city || q;
            const sub = [p.street && p.housenumber ? `${p.street}, ${p.housenumber}` : p.street, p.city, p.state, p.country]
              .filter((x) => x && x !== title)
              .join(' · ');
            const zoom = p.housenumber || p.street ? 16 : (p.city || p.town ? 13 : 11);
            return { title, sub, lat: c[1], lon: c[0], zoom };
          })
          .filter(Boolean);
        if (items.length) return items;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
    }

    const r2 = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=ru&format=json`,
      { referrerPolicy: 'no-referrer', signal }
    );
    if (!r2.ok) return [];
    const d2 = await r2.json();
    return (d2.results || []).map((item) => ({
      title: item.name,
      sub: [item.admin1, item.country].filter(Boolean).join(' · '),
      lat: item.latitude,
      lon: item.longitude,
      zoom: 13,
    }));
  }

  async function runMapSearch(immediate) {
    const input = $('map-search-input');
    const list = $('map-search-list');
    const clearBtn = $('map-search-clear');
    if (!input || !list) return;
    const q = input.value.trim();
    if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
    if (q.length < 2) {
      list.classList.remove('open');
      list.replaceChildren();
      return;
    }

    if (_searchAbort) _searchAbort.abort();
    const ctrl = new AbortController();
    _searchAbort = ctrl;

    try {
      const results = await queryGeocoder(q, ctrl.signal);
      if (ctrl.signal.aborted) return;
      list.replaceChildren();
      if (!results.length) {
        if (immediate) {
          const empty = document.createElement('div');
          empty.className = 'map-search-item';
          empty.textContent = 'Ничего не найдено';
          list.appendChild(empty);
          list.classList.add('open');
        } else {
          list.classList.remove('open');
        }
        return;
      }

      if (immediate && results.length === 1) {
        selectSearchResult(results[0]);
        return;
      }

      for (const item of results) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'map-search-item';
        const t = document.createElement('span');
        t.textContent = item.title;
        btn.appendChild(t);
        if (item.sub) {
          const s = document.createElement('span');
          s.className = 'map-search-sub';
          s.textContent = item.sub;
          btn.appendChild(s);
        }
        btn.addEventListener('click', () => selectSearchResult(item));
        list.appendChild(btn);
      }
      list.classList.add('open');
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
  }

  function selectSearchResult(item) {
    const list = $('map-search-list');
    if (list) list.classList.remove('open');
    $('lat').value = item.lat.toFixed(7);
    $('lon').value = item.lon.toFixed(7);
    if (map) {
      map.setView([item.lat, item.lon], item.zoom || 14);
      placeMarker(item.lat, item.lon, false);
    }
  }

  // ── Sidebar & Search Actions ────────────────────────────────────────────────
  let coordSearchMode = 'auto'; // 'auto' | 'streetview' | 'air'
  let selectedZoom = null;
  let foundData = null;
  let modalSessionHistorical = [];
  let modalNearbyCandidates = [];
  let previewAbortController = null;
  let activeDownloadAbort = null;
  let isDownloading = false;
  let _currentObjectUrl = null;
  let _lastSavedNativePath = null;

  function setCurrentObjectUrl(url) {
    if (_currentObjectUrl && _currentObjectUrl !== url) {
      try { URL.revokeObjectURL(_currentObjectUrl); } catch (_) {}
    }
    _currentObjectUrl = url;
  }
  window.addEventListener('beforeunload', () => {
    if (_currentObjectUrl) {
      try { URL.revokeObjectURL(_currentObjectUrl); } catch (_) {}
    }
  });

  function setBtn(id, loading) {
    const btn = $('btn-' + id);
    const txt = $('btn-' + id + '-txt');
    if (!btn || !txt) return;
    btn.disabled = loading;
    if (loading) {
      const s = document.createElement('span');
      s.className = 'spin';
      txt.replaceChildren(s, document.createTextNode('ПОИСК...'));
    } else {
      const labels = {
        coords: '⟶ НАЙТИ ПАНОРАМУ',
        oid: '⟶ НАЙТИ ПО OID',
        url: '⟶ РАЗОБРАТЬ ССЫЛКУ',
      };
      txt.textContent = labels[id] || '';
    }
  }

  function showErr(id, msg) {
    const el = $(id + '-err');
    if (!el) return;
    el.textContent = msg;
    el.style.display = 'block';
  }

  function hideErr(id) {
    const el = $(id + '-err');
    if (el) el.style.display = 'none';
  }

  function trySplitPastedCoordinates(raw) {
    const m = String(raw || '').trim().match(/^(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)$/);
    if (!m) return false;
    const a = parseFloat(m[1].replace(',', '.'));
    const b = parseFloat(m[2].replace(',', '.'));
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    $('lat').value = a.toFixed(7);
    $('lon').value = b.toFixed(7);
    return true;
  }

  async function pasteIntoField(targetId, errScope) {
    hideErr(errScope);
    try {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        throw new Error('Буфер обмена недоступен (используй Ctrl+V)');
      }
      const text = (await navigator.clipboard.readText()) || '';
      const el = $(targetId);
      if (!el) return;
      el.value = text.trim().slice(0, targetId === 'oid-input' ? 60 : 2000);
      el.focus();
    } catch (e) {
      showErr(errScope, 'Не удалось вставить: ' + ((e && e.message) || String(e)));
    }
  }

  async function onFindCoords() {
    hideErr('coords');
    trySplitPastedCoordinates($('lat').value);
    const lat = parseFloat(String($('lat').value).replace(',', '.'));
    const lon = parseFloat(String($('lon').value).replace(',', '.'));
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      showErr('coords', 'Введи корректные широту и долготу');
      return;
    }
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      showErr('coords', 'Широта должна быть от -90 до 90, долгота — от -180 до 180');
      return;
    }

    setBtn('coords', true);
    const candidates = [];

    if (coordSearchMode === 'auto') {
      const [streetRes, airRes] = await Promise.all([
        yandexFindSingle({ lat, lon, provider: 'streetview' }),
        yandexFindSingle({ lat, lon, provider: 'air' }),
      ]);
      if (streetRes) {
        const dist = (Number.isFinite(streetRes.pano_lat) && Number.isFinite(streetRes.pano_lon))
          ? haversine(lat, lon, streetRes.pano_lat, streetRes.pano_lon)
          : 0;
        if (dist <= 350) candidates.push({ data: streetRes, dist });
      }
      if (airRes) {
        const dist = (Number.isFinite(airRes.pano_lat) && Number.isFinite(airRes.pano_lon))
          ? haversine(lat, lon, airRes.pano_lat, airRes.pano_lon)
          : 0;
        if (dist <= 900) candidates.push({ data: airRes, dist });
      }
      candidates.sort((a, b) => a.dist - b.dist);
    } else {
      const maxDist = coordSearchMode === 'air' ? 1200 : 400;
      const single = await yandexFindSingle({ lat, lon, provider: coordSearchMode });
      if (single) {
        const dist = (Number.isFinite(single.pano_lat) && Number.isFinite(single.pano_lon))
          ? haversine(lat, lon, single.pano_lat, single.pano_lon)
          : 0;
        if (dist <= maxDist) {
          candidates.push({ data: single, dist });
        } else {
          setBtn('coords', false);
          showErr('coords', `Ближайшая панорама слишком далеко (${Math.round(dist)} м). Кликни ближе к синей линии или шару.`);
          return;
        }
      }
    }

    setBtn('coords', false);

    if (!candidates.length) {
      showErr('coords', _lastFindError || 'Рядом с этой точкой панорамы не найдены. Включи слой «Панорамы» на карте.');
      return;
    }

    const chosen = candidates[0].data;
    modalNearbyCandidates = candidates;
    modalSessionHistorical = chosen.historical.slice();
    focusMapOnPanorama(chosen, lat, lon);
    openZoomModal(chosen, true);
  }

  async function onFindOid() {
    hideErr('oid');
    const raw = $('oid-input').value.trim();
    if (!raw) {
      showErr('oid', 'Введи OID панорамы');
      return;
    }
    if (!OID_RE.test(raw)) {
      showErr('oid', 'Неверный формат OID (ожидаются 4 числа через _)');
      return;
    }
    setBtn('oid', true);
    const result = await yandexFind({ oid: raw, provider: 'unknown' });
    setBtn('oid', false);
    if (!result) {
      showErr('oid', _lastFindError || 'Панорама с таким OID не найдена');
      return;
    }
    modalNearbyCandidates = [];
    modalSessionHistorical = result.historical.slice();
    focusMapOnPanorama(result, null, null);
    openZoomModal(result, true);
  }

  async function onParseUrl() {
    hideErr('url');
    const raw = $('yandex-url').value.trim();
    if (!raw) {
      showErr('url', 'Вставь ссылку Яндекс.Карт');
      return;
    }

    setBtn('url', true);
    let parsed = parseYandexUrl(raw);

    if (parsed.shortUrl) {
      if (isDesktop() && backend().resolveShortUrl) {
        try {
          const expanded = await backend().resolveShortUrl(parsed.shortUrl);
          parsed = parseYandexUrl(expanded);
        } catch (e) {
          setBtn('url', false);
          showErr('url', (e && e.message) || String(e));
          return;
        }
      } else {
        setBtn('url', false);
        showErr('url', 'Короткие ссылки yandex.ru/maps/-/... в браузере блокируются CORS. Открой её во вкладке и скопируй полный URL из адресной строки (или используй Desktop-версию).');
        return;
      }
    }

    if (parsed.error) {
      setBtn('url', false);
      showErr('url', parsed.error);
      return;
    }

    let result = null;
    if (parsed.oid) {
      result = await yandexFind(parsed);
    } else {
      const [airRes, streetRes] = parsed.provider === 'air'
        ? [await yandexFindSingle({ lat: parsed.lat, lon: parsed.lon, provider: 'air' }), null]
        : [
            null,
            await yandexFindSingle({ lat: parsed.lat, lon: parsed.lon, provider: 'streetview' }),
          ];
      result = airRes || streetRes || await yandexFind(parsed);
    }

    setBtn('url', false);
    if (!result) {
      showErr('url', _lastFindError || 'Панорама по ссылке не найдена');
      return;
    }

    modalNearbyCandidates = [];
    modalSessionHistorical = result.historical.slice();
    focusMapOnPanorama(result, parsed.lat, parsed.lon);
    openZoomModal(result, true);
  }

  function focusMapOnPanorama(data, fallbackLat, fallbackLon) {
    const pLat = Number.isFinite(data.pano_lat) ? data.pano_lat : fallbackLat;
    const pLon = Number.isFinite(data.pano_lon) ? data.pano_lon : fallbackLon;
    if (Number.isFinite(pLat) && Number.isFinite(pLon) && map) {
      placeMarker(pLat, pLon, true);
      map.setView([pLat, pLon], Math.max(map.getZoom(), 15));
    }
  }

  // ── Modal, Historical Year Switcher & Progressive Preview ───────────────────
  function openModal(id) {
    const el = $(id);
    if (el) el.classList.add('open');
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.remove('open');
    if (id === 'm-zoom' && previewAbortController) {
      previewAbortController.abort();
      previewAbortController = null;
    }
  }

  function mergeHistoricalLists(existing, incoming) {
    const byOid = new Map();
    for (const item of [...(existing || []), ...(incoming || [])]) {
      if (item && OID_RE.test(item.oid)) byOid.set(item.oid, item);
    }
    return Array.from(byOid.values()).sort((a, b) => {
      if (a.timestamp && b.timestamp) return b.timestamp - a.timestamp;
      return String(b.label).localeCompare(String(a.label), 'ru', { numeric: true });
    });
  }

  async function switchHistoricalOid(oid, provider) {
    const errEl = $('m-zoom-err');
    if (errEl) errEl.style.display = 'none';
    const pills = document.querySelectorAll('#year-switch-pills .pill-btn');
    pills.forEach((b) => { b.disabled = true; });
    const next = await yandexFind({ oid, provider: provider || 'unknown' });
    pills.forEach((b) => { b.disabled = false; });
    if (!next) {
      if (errEl) {
        errEl.textContent = _lastFindError || 'Не удалось загрузить выбранный год';
        errEl.style.display = 'block';
      }
      return;
    }
    modalSessionHistorical = mergeHistoricalLists(modalSessionHistorical, next.historical);
    focusMapOnPanorama(next, null, null);
    openZoomModal(next, false);
  }

  function renderNearbyTypeSwitcher(currentData) {
    const bar = $('type-switch-bar');
    const host = $('type-switch-pills');
    if (!bar || !host) return;
    host.replaceChildren();
    if (modalNearbyCandidates.length < 2) {
      bar.classList.remove('show');
      return;
    }
    for (const cand of modalNearbyCandidates) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isAir = cand.data.provider === 'air';
      btn.className = 'pill-btn' + (cand.data.image_id === currentData.image_id ? ' active' : '');
      btn.textContent = `${isAir ? '🛰 Аэро' : '🚗 Улица'} · ${Math.round(cand.dist)} м`;
      btn.addEventListener('click', () => {
        if (cand.data.image_id === foundData.image_id) return;
        modalSessionHistorical = cand.data.historical.slice();
        focusMapOnPanorama(cand.data, null, null);
        openZoomModal(cand.data, false);
      });
      host.appendChild(btn);
    }
    bar.classList.add('show');
  }

  function renderHistoricalSwitcher(currentData) {
    const bar = $('year-switch-bar');
    const host = $('year-switch-pills');
    if (!bar || !host) return;
    host.replaceChildren();
    modalSessionHistorical = mergeHistoricalLists(modalSessionHistorical, currentData.historical);
    if (modalSessionHistorical.length < 2) {
      bar.classList.remove('show');
      return;
    }
    for (const item of modalSessionHistorical) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isCurrent = item.oid === currentData.panorama_id;
      btn.className = 'pill-btn' + (isCurrent ? ' active' : '');
      btn.textContent = item.label;
      if (item.timestamp) btn.title = formatCaptureDate(item.timestamp);
      btn.addEventListener('click', () => {
        if (!isCurrent) switchHistoricalOid(item.oid, currentData.provider);
      });
      host.appendChild(btn);
    }
    bar.classList.add('show');
  }

  function selectQualityCard(index) {
    if (!foundData || !foundData.zooms[index]) return;
    const z = foundData.zooms[index];
    const q = QUALITY_LEVELS[index] || { label: `Z${index}`, desc: '' };
    selectedZoom = index;
    document.querySelectorAll('#qgrid .qcard').forEach((el, idx) => {
      el.classList.toggle('sel', idx === index);
    });
    const btnDl = $('btn-dl');
    const btnTxt = $('btn-dl-txt');
    if (btnDl) btnDl.disabled = isDownloading;
    if (btnTxt) {
      btnTxt.textContent = isDownloading
        ? '⟳ ДОЖДИСЬ ТЕКУЩЕЙ ЗАГРУЗКИ'
        : `↓ СКАЧАТЬ ${q.label} · ${z.width.toLocaleString()}×${z.height.toLocaleString()}`;
    }
    syncExportControls();
  }

  function openZoomModal(data, resetAutoFilename) {
    foundData = data;
    selectedZoom = null;
    loadSavedPrefs();

    const errEl = $('m-zoom-err');
    if (errEl) errEl.style.display = 'none';

    const badge = $('zoom-badge');
    if (badge) {
      const isAir = data.provider === 'air';
      badge.textContent = isAir ? '🛰 АЭРО' : '🚗 УЛИЦА';
      badge.classList.toggle('air', isAir);
    }

    const dateBadge = $('zoom-date');
    if (dateBadge) {
      const dateStr = formatCaptureDate(data.timestamp);
      if (dateStr) {
        dateBadge.textContent = dateStr;
        dateBadge.style.display = 'inline-block';
      } else {
        dateBadge.style.display = 'none';
      }
    }

    const coordFallback = (Number.isFinite(data.pano_lat) && Number.isFinite(data.pano_lon))
      ? `${data.pano_lat.toFixed(6)}, ${data.pano_lon.toFixed(6)}`
      : data.image_id;
    $('zoom-addr').textContent = data.address || coordFallback;

    const fnInput = $('filename');
    if (fnInput && (resetAutoFilename || fnInput.dataset.auto === '1')) {
      fnInput.dataset.auto = '1';
      fnInput.value = buildSmartFilename(data, getSelectedFormat());
    }

    renderNearbyTypeSwitcher(data);
    renderHistoricalSwitcher(data);

    // Cancel any previous preview download and stream tiles progressively into a visible canvas!
    if (previewAbortController) previewAbortController.abort();
    previewAbortController = new AbortController();
    const pidx = data.zooms.length - 1;
    const pz = data.zooms[pidx];
    const wrap = $('preview-wrap');
    wrap.innerHTML = '<div class="preview-skel"></div>';
    if (pz) {
      buildClientPreview(
        data.image_id,
        pidx,
        data.tile_width || 512,
        data.tile_height || 512,
        pz.width,
        pz.height,
        wrap,
        previewAbortController.signal
      );
    }

    const grid = $('qgrid');
    grid.replaceChildren();
    let firstSupportedIndex = null;

    data.zooms.forEach((z, i) => {
      const q = QUALITY_LEVELS[i] || { label: `Z${i}`, desc: '' };
      const supported = canAllocateWebCanvas(z.width, z.height);
      if (supported && firstSupportedIndex === null) firstSupportedIndex = i;

      const card = document.createElement('div');
      card.className = 'qcard' + (supported ? '' : ' disabled');
      card.appendChild(Object.assign(document.createElement('div'), { className: 'qcard-lvl', textContent: q.label }));
      card.appendChild(Object.assign(document.createElement('div'), {
        className: 'qcard-desc',
        textContent: supported ? q.desc : 'Лимит памяти браузера',
      }));
      card.appendChild(Object.assign(document.createElement('div'), {
        className: 'qcard-px',
        textContent: `${z.width.toLocaleString()}×${z.height.toLocaleString()}`,
      }));

      if (supported) {
        card.addEventListener('click', () => selectQualityCard(i));
      } else {
        card.title = 'Этот браузер ограничивает максимальный размер Canvas. Выбери меньшее разрешение или используй Desktop-версию.';
      }
      grid.appendChild(card);
    });

    if (firstSupportedIndex !== null) {
      selectQualityCard(firstSupportedIndex);
    } else {
      $('btn-dl').disabled = true;
      $('btn-dl-txt').textContent = '↓ НЕДОСТУПНО В ЭТОМ БРАУЗЕРЕ';
      syncExportControls();
    }

    openModal('m-zoom');
  }

  async function buildClientPreview(id, zoom, tw, th, pw, ph, wrap, signal) {
    const xr = Math.ceil(pw / tw);
    const yr = Math.ceil(ph / th);
    const canvas = document.createElement('canvas');
    canvas.width = pw;
    canvas.height = ph;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#080e1a';
    ctx.fillRect(0, 0, pw, ph);

    let mounted = false;
    const coords = [];
    for (let y = 0; y < yr; y++) {
      for (let x = 0; x < xr; x++) coords.push([x, y]);
    }

    await runPool(
      coords,
      IS_MOBILE ? 4 : 6,
      async ([x, y]) => {
        if (signal && signal.aborted) return;
        try {
          const bmp = await loadTileRetry(tileUrl(id, zoom, x, y), signal);
          if (signal && signal.aborted) return;
          if (!mounted) {
            mounted = true;
            wrap.replaceChildren(canvas);
          }
          ctx.drawImage(bmp, x * tw, y * th);
          if (bmp && typeof bmp.close === 'function') bmp.close();
        } catch (_) {}
      },
      () => Boolean(signal && signal.aborted)
    );

    if (!mounted && !(signal && signal.aborted)) {
      wrap.replaceChildren(canvas);
    }
  }

  // ── Download (Native Rust streaming on Desktop, Canvas + Zero-Copy Blob on Web)
  function plog(msg, cls) {
    const el = $('plog');
    if (!el) return;
    const d = document.createElement('div');
    d.className = cls || '';
    d.textContent = `[${new Date().toLocaleTimeString('ru-RU', { hour12: false })}] ${msg}`;
    el.appendChild(d);
    el.scrollTop = el.scrollHeight;
  }

  function updateProgressUi(done, total, failed, phase) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    $('track-fill').style.width = `${pct}%`;
    $('prog-pct').textContent = `${pct}%`;
    if (phase === 'encode') {
      $('prog-sub').textContent = 'финализация файла...';
    } else {
      $('prog-sub').textContent = `${done} / ${total} тайлов` + (failed ? ` (✗${failed})` : '');
    }
  }

  window.YPR_PROGRESS = { updateProgressUi, plog };

  function cancelDownload() {
    const btn = $('btn-cancel-dl');
    if (btn) btn.disabled = true;
    $('prog-sub').textContent = 'отмена...';
    if (activeDownloadAbort) activeDownloadAbort.abort();
    if (isDesktop() && backend().cancelNativeDownload) {
      backend().cancelNativeDownload();
    }
  }

  async function startDownload() {
    if (!foundData || selectedZoom === null || isDownloading) return;

    const zoom = selectedZoom;
    const zInfo = foundData.zooms[zoom];
    const tw = foundData.tile_width || 512;
    const th = foundData.tile_height || 512;
    const pw = zInfo.width;
    const ph = zInfo.height;
    const format = getSelectedFormat();
    const qualityInt = getSelectedQualityInt();
    const fname = normalizeFilename($('filename').value || 'panorama', format);
    $('filename').value = fname;

    // Desktop path: ask native OS Save File dialog first, then stream tiles -> disk in Rust!
    let nativeSavePath = null;
    if (isDesktop() && backend().pickSavePath && backend().downloadNative) {
      try {
        nativeSavePath = await backend().pickSavePath(fname, format);
        if (!nativeSavePath) return; // user cancelled OS Save dialog
      } catch (e) {
        const errEl = $('m-zoom-err');
        if (errEl) {
          errEl.textContent = (e && e.message) || String(e);
          errEl.style.display = 'block';
        }
        return;
      }
    }

    isDownloading = true;
    closeModal('m-zoom');

    // Switch mobile layout back to search/sidebar so the user sees the progress bar!
    setMobileView('search');

    $('prog-wrap').style.display = 'block';
    $('done-wrap').style.display = 'none';
    const cancelBtn = $('btn-cancel-dl');
    if (cancelBtn) cancelBtn.disabled = false;
    $('plog').replaceChildren();
    $('track-fill').style.width = '0%';
    $('prog-pct').textContent = '0%';
    $('prog-sub').textContent = 'инициализация...';
    plog(`${pw.toLocaleString()}×${ph.toLocaleString()} px · ${format.toUpperCase()}`, 'inf');

    try {
      if (nativeSavePath) {
        const res = await backend().downloadNative({
          image_id: foundData.image_id,
          zoom,
          width: pw,
          height: ph,
          tile_width: tw,
          tile_height: th,
          format,
          quality: qualityInt,
          save_path: nativeSavePath,
          pano_lat: foundData.pano_lat,
          pano_lon: foundData.pano_lon,
          timestamp: foundData.timestamp,
          heading_deg: foundData.heading_deg,
          pitch_origin_deg: foundData.pitch_origin_deg,
        });

        if (res.cancelled) {
          $('prog-sub').textContent = 'отменено';
          plog('✕ загрузка отменена', 'err');
          return;
        }
        if (res.failed_tiles > 0) {
          plog(`Пропущено тайлов: ${res.failed_tiles} из ${res.total_tiles}`, 'err');
        }
        $('prog-wrap').style.display = 'none';
        showDoneNative(res.saved_path, zInfo, res.size_bytes);
        return;
      }

      // Web browser path
      await runWebDownload(foundData, zoom, zInfo, tw, th, pw, ph, format, qualityInt, fname);
    } catch (e) {
      plog('✗ ' + ((e && e.message) || String(e)), 'err');
    } finally {
      isDownloading = false;
      activeDownloadAbort = null;
    }
  }

  async function runWebDownload(data, zoom, zInfo, tw, th, pw, ph, format, qualityInt, fname) {
    const canvas = makeCanvas(pw, ph);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Браузер не выделил память для Canvas такого разрешения. Выбери HIGH/MEDIUM или Desktop-версию.');
    }

    const ctrl = new AbortController();
    activeDownloadAbort = ctrl;
    const xr = Math.ceil(pw / tw);
    const yr = Math.ceil(ph / th);
    const total = xr * yr;
    let done = 0;
    let failed = 0;

    const coords = [];
    for (let x = 0; x < xr; x++) {
      for (let y = 0; y < yr; y++) coords.push([x, y]);
    }
    for (let i = coords.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [coords[i], coords[j]] = [coords[j], coords[i]];
    }

    const poolRes = await runPool(
      coords,
      BATCH,
      async ([x, y]) => {
        if (ctrl.signal.aborted) return;
        let transientFail = false;
        try {
          const bmp = await loadTileRetry(tileUrl(data.image_id, zoom, x, y), ctrl.signal);
          if (!ctrl.signal.aborted) {
            ctx.drawImage(bmp, x * tw, y * th);
          }
          if (bmp && typeof bmp.close === 'function') bmp.close();
        } catch (e) {
          if (!ctrl.signal.aborted) {
            failed++;
            if (!(e && e.notFound)) transientFail = true;
          }
        } finally {
          done++;
          if (!ctrl.signal.aborted) updateProgressUi(done, total, failed, 'tiles');
        }
        return { transientFail };
      },
      () => ctrl.signal.aborted
    );

    if (poolRes.cancelled || ctrl.signal.aborted) {
      $('prog-sub').textContent = 'отменено';
      plog('✕ загрузка отменена', 'err');
      return;
    }

    if (failed > 0) {
      plog(`Не удалось скачать часть тайлов: ${failed} из ${total}. Возможны пропуски.`, 'err');
    }

    plog('✓ кодирование файла...', 'inf');
    updateProgressUi(total, total, failed, 'encode');

    const mime = formatMime(format);
    const qFloat = format === 'png' ? undefined : qualityInt / 100;
    let blob = await canvasToBlob(canvas, mime, qFloat);
    // Free huge canvas memory immediately after encoding
    canvas.width = 1;
    canvas.height = 1;

    if (format === 'jpeg') {
      blob = await addMetadataToJpegBlob(blob, {
        width: pw,
        height: ph,
        pano_lat: data.pano_lat,
        pano_lon: data.pano_lon,
        timestamp: data.timestamp,
        heading_deg: data.heading_deg,
        pitch_origin_deg: data.pitch_origin_deg,
      });
    }

    const objUrl = URL.createObjectURL(blob);
    setCurrentObjectUrl(objUrl);
    $('prog-wrap').style.display = 'none';
    showDoneWeb(fname, zInfo, objUrl, blob.size);
  }

  function showDoneWeb(filename, zInfo, objectUrl, size) {
    $('done-wrap').style.display = 'block';
    $('done-title').textContent = 'Готово';
    const mb = (size / 1024 / 1024).toFixed(1);
    $('done-meta').textContent = `${filename}  ·  ${zInfo.width.toLocaleString()}×${zInfo.height.toLocaleString()} px  ·  ${mb} MB`;

    const a = $('btn-save');
    const rev = $('btn-reveal');
    if (rev) rev.style.display = 'none';
    a.style.display = 'inline-flex';
    a.href = objectUrl;
    a.download = filename;
    a.onclick = () => {
      flashToast('Сохранение', filename, 'info', 3500);
      setTimeout(() => {
        try { URL.revokeObjectURL(objectUrl); } catch (_) {}
        if (_currentObjectUrl === objectUrl) _currentObjectUrl = null;
      }, 120000);
    };
  }

  function showDoneNative(savedPath, zInfo, size) {
    _lastSavedNativePath = savedPath;
    const baseName = String(savedPath).split(/[\\/]/).pop() || savedPath;
    $('done-wrap').style.display = 'block';
    $('done-title').textContent = 'Сохранено';
    const mb = (size / 1024 / 1024).toFixed(1);
    $('done-meta').textContent = `${baseName}  ·  ${zInfo.width.toLocaleString()}×${zInfo.height.toLocaleString()} px  ·  ${mb} MB`;

    $('btn-save').style.display = 'none';
    const rev = $('btn-reveal');
    if (rev) rev.style.display = 'inline-flex';
    flashToast('Файл сохранён', baseName, 'info', 4200);
  }

  // ── Mobile tabs & Event Wiring ──────────────────────────────────────────────
  function setMobileView(view) {
    const layout = $('app-layout');
    if (layout) layout.dataset.mobView = view;
    document.querySelectorAll('[data-mob-tab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mobTab === view);
    });
    if (view === 'map' && map) {
      setTimeout(() => map.invalidateSize(), 60);
    }
  }

  function wireCoreEvents() {
    window.addEventListener('pageshow', () => {
      ['yandex-url', 'oid-input', 'lat', 'lon'].forEach((id) => {
        const el = $(id);
        if (el) el.value = '';
      });
    });

    $('btn-coords').addEventListener('click', onFindCoords);
    $('btn-oid').addEventListener('click', onFindOid);
    $('btn-url').addEventListener('click', onParseUrl);
    $('btn-paste-url').addEventListener('click', () => pasteIntoField('yandex-url', 'url'));
    $('btn-paste-oid').addEventListener('click', () => pasteIntoField('oid-input', 'oid'));
    $('btn-cancel-dl').addEventListener('click', cancelDownload);

    $('btn-zoom-close').addEventListener('click', () => closeModal('m-zoom'));
    $('btn-zoom-cancel').addEventListener('click', () => closeModal('m-zoom'));
    $('m-zoom').addEventListener('click', (e) => {
      if (e.target === $('m-zoom')) closeModal('m-zoom');
    });

    $('format-select').addEventListener('change', syncExportControls);
    $('quality-select').addEventListener('change', syncExportControls);
    $('filename').addEventListener('input', () => {
      $('filename').dataset.auto = '0';
    });
    $('btn-dl').addEventListener('click', startDownload);

    const revBtn = $('btn-reveal');
    if (revBtn) {
      revBtn.addEventListener('click', () => {
        if (_lastSavedNativePath && isDesktop() && backend().revealInFolder) {
          backend().revealInFolder(_lastSavedNativePath);
        }
      });
    }

    // Coordinate pair paste support ("55.7558, 37.6173") & Enter shortcuts
    $('lat').addEventListener('paste', (e) => {
      const txt = (e.clipboardData && e.clipboardData.getData('text')) || '';
      if (trySplitPastedCoordinates(txt)) e.preventDefault();
    });
    $('lat').addEventListener('keydown', (e) => { if (e.key === 'Enter') onFindCoords(); });
    $('lon').addEventListener('keydown', (e) => { if (e.key === 'Enter') onFindCoords(); });
    $('oid-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') onFindOid(); });
    $('yandex-url').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        onParseUrl();
      }
    });

    // Coordinate mode selector (Auto / Street / Air)
    document.querySelectorAll('[data-coord-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        coordSearchMode = btn.dataset.coordMode || 'auto';
        document.querySelectorAll('[data-coord-mode]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
      });
    });

    // Map layer & coverage controls
    document.querySelectorAll('[data-base-layer]').forEach((btn) => {
      btn.addEventListener('click', () => setBaseLayer(btn.dataset.baseLayer));
    });
    $('btn-toggle-cov').addEventListener('click', () => applyCoverageOverlay(!coverageEnabled));

    // Map geocoder search controls
    const sInput = $('map-search-input');
    const sClear = $('map-search-clear');
    const sBtn = $('map-search-btn');
    sInput.addEventListener('input', () => {
      clearTimeout(_searchTimer);
      _searchTimer = setTimeout(() => runMapSearch(false), 260);
    });
    sInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        clearTimeout(_searchTimer);
        runMapSearch(true);
      } else if (e.key === 'Escape') {
        $('map-search-list').classList.remove('open');
      }
    });
    sBtn.addEventListener('click', () => runMapSearch(true));
    sClear.addEventListener('click', () => {
      sInput.value = '';
      sClear.style.display = 'none';
      $('map-search-list').classList.remove('open');
      sInput.focus();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#map-search')) {
        $('map-search-list').classList.remove('open');
      }
    });

    // Mobile view switcher
    document.querySelectorAll('[data-mob-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setMobileView(btn.dataset.mobTab));
    });

    // Global Escape closes modal
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('m-zoom').classList.contains('open')) {
        closeModal('m-zoom');
      }
    });
  }

  function boot() {
    wireCoreEvents();
    loadSavedPrefs();
    try {
      initMap();
    } catch (err) {
      console.error('Map initialization failed', err);
      flashToast('Карта', 'Не удалось инициализировать карту', 'err', 6500);
    }
  }

  if (typeof window !== 'undefined' && window.__YPR_ENABLE_TEST_API__) {
    window.__YPR_TEST_API__ = {
      parseYandexUrl,
      gpsDmsSafe,
      addMetadataToJpegBlob,
      parseApiResponse,
      buildSmartFilename,
    };
    return;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
