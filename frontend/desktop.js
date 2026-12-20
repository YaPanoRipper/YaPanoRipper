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
