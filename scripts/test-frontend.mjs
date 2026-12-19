#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('generated Web and Desktop files exist and contain no stale SkyNeko1 repo URLs', () => {
  const filesToCheck = [
    path.join(ROOT, 'index.html'),
    path.join(ROOT, 'windows', 'dist', 'index.html'),
    path.join(ROOT, 'windows', 'dist', 'app.js'),
    path.join(ROOT, 'windows', 'src-tauri', 'src', 'lib.rs'),
    path.join(ROOT, 'windows', 'src-tauri', 'src', 'updates.rs'),
  ];
  for (const f of filesToCheck) {
    assert.ok(fs.existsSync(f), `Missing file: ${f}`);
    const raw = fs.readFileSync(f, 'utf8');
    // Ignore Rust #[cfg(test)] block at the bottom of updates.rs which explicitly asserts SkyNeko1 is rejected
    const prodCode = raw.split('#[cfg(test)]')[0];
    assert.ok(
      !prodCode.includes('github.com/SkyNeko1/YaPanoRipper'),
      `Stale SkyNeko1 repo URL found in ${path.relative(ROOT, f)}`
    );
  }
});

test('about-bg.jpg fallback is removed and about video does not autoplay while hidden', () => {
  const jpgPath = path.join(ROOT, 'windows', 'dist', 'assets', 'about-bg.jpg');
  assert.ok(!fs.existsSync(jpgPath), 'about-bg.jpg should be removed');

  const desktopHtml = fs.readFileSync(path.join(ROOT, 'windows', 'dist', 'index.html'), 'utf8');
  assert.ok(!desktopHtml.includes('about-bg.jpg'), 'desktop HTML still references about-bg.jpg');
  assert.ok(
    !/<video[^>]*\bautoplay\b/i.test(desktopHtml),
    'about-video must not autoplay in background before About screen is opened'
  );
});

test('local offline fonts exist for Desktop bundle', () => {
  const fontsCss = path.join(ROOT, 'windows', 'dist', 'assets', 'fonts', 'fonts.css');
  assert.ok(fs.existsSync(fontsCss), 'fonts.css missing');
  const css = fs.readFileSync(fontsCss, 'utf8');
  assert.ok(!css.includes('fonts.gstatic.com'), 'fonts.css still points to external gstatic CDN');
});

test('core.js URL parser, API parser, DMS rollover, and zero-copy JPEG metadata injector work accurately', async () => {
  const coreSrc = fs.readFileSync(path.join(ROOT, 'frontend', 'core.js'), 'utf8');
  const windowMock = {
    __YPR_ENABLE_TEST_API__: true,
    innerWidth: 1280,
    addEventListener: () => {},
  };
  const context = vm.createContext({
    window: windowMock,
    navigator: { userAgent: 'Mozilla/5.0 Chrome/133.0.0.0', platform: 'Win32', maxTouchPoints: 0 },
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] },
    Blob,
    Uint8Array,
    DataView,
    TextEncoder,
    URL,
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Map,
    Object,
    Error,
    DOMException,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(coreSrc, context);
  const api = windowMock.__YPR_TEST_API__;
  assert.ok(api, 'Test API was not exposed');

  // 1. Mobile share text + street panorama URL
  const p1 = api.parseYandexUrl(
    'Смотри какая панорама: https://yandex.ru/maps/213/moscow/?ll=37.617300%2C55.755800&panorama%5Bid%5D=1298137299_673203225_23_1752817231&z=17'
  );
  assert.equal(p1.oid, '1298137299_673203225_23_1752817231');

  // 2. Aerial URL without OID preserves air provider + multi-part TLD yandex.com.tr
  const p2 = api.parseYandexUrl(
    'https://yandex.com.tr/maps/?ll=30.3141,59.9386&panorama[air]=true&panorama[point]=30.3141,59.9386'
  );
  assert.equal(p2.provider, 'air');
  assert.ok(Math.abs(p2.lat - 59.9386) < 1e-6);
  assert.ok(Math.abs(p2.lon - 30.3141) < 1e-6);

  // 3. Short link detection
  const p3 = api.parseYandexUrl('https://yandex.ru/maps/-/CDaBcDeF');
  assert.equal(p3.shortUrl, 'https://yandex.ru/maps/-/CDaBcDeF');

  // 4. Equator (0, 0) works and non-Yandex domain is rejected
  const p4 = api.parseYandexUrl('https://yandex.com/maps/?ll=0,0&z=15');
  assert.equal(p4.lat, 0);
  assert.equal(p4.lon, 0);
  const pEvil = api.parseYandexUrl('https://evil-yandex.ru/maps/?ll=37.6,55.7');
  assert.ok(pEvil.error);

  // 5. HistoricalPanoramas & EquirectangularProjection parsing
  const parsedApi = api.parseApiResponse(
    {
      data: {
        Data: {
          panoramaId: '1298108638_673186081_23_1750686791',
          timestamp: 1749988800,
          Point: { coordinates: [37.6122, 55.7575, 0] },
          EquirectangularProjection: { Origin: [153.71, 30] },
          Images: {
            imageId: 'zRYvlTQU6DcP',
            Zooms: [{ width: 5632, height: 1877 }],
            Tiles: { width: 256, height: 256 },
          },
        },
        Annotation: {
          HistoricalPanoramas: [
            { timestamp: 1657886400, Connection: { oid: '1298109084_673185685_23_1659098480', name: '2022' } },
            { timestamp: 1749988800, Connection: { oid: '1298108638_673186081_23_1750686791', name: '2025' } },
          ],
        },
      },
    },
    'streetview'
  );
  assert.ok(parsedApi);
  assert.equal(parsedApi.historical.length, 2);
  assert.equal(parsedApi.historical[0].label, '2025');
  assert.equal(parsedApi.historical[1].label, '2022');
  assert.equal(parsedApi.heading_deg, 153.71);
  assert.equal(parsedApi.pitch_origin_deg, 30);

  // 6. DMS 60-second rounding carry-over
  const dms = JSON.parse(JSON.stringify(api.gpsDmsSafe(55 + 59 / 60 + 59.9999999 / 3600, 90)));
  assert.deepEqual(dms, [[56, 1], [0, 1], [0, 1000000]]);

  // 7. Zero-copy JPEG metadata injection (EXIF + GPano XMP)
  const minimalJpeg = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46, // dummy APP0
    0xff, 0xdb, 0x00, 0x04, 0x00, 0x01, // dummy DQT
    0xff, 0xd9, // EOI
  ]);
  const outBlob = await api.addMetadataToJpegBlob(new Blob([minimalJpeg], { type: 'image/jpeg' }), {
    width: 5632,
    height: 1877,
    pano_lat: 55.7558,
    pano_lon: 37.6173,
    timestamp: 1342353600,
    heading_deg: 153.71,
    pitch_origin_deg: 30,
  });
  const outBytes = new Uint8Array(await outBlob.arrayBuffer());
  const outText = new TextDecoder('latin1').decode(outBytes);
  assert.equal(outBytes[0], 0xff);
  assert.equal(outBytes[1], 0xd8);
  assert.ok(outText.includes('Exif\0\0'), 'Missing EXIF APP1 header');
  assert.ok(outText.includes('2012:07:15 12:00:00'), 'Missing DateTimeOriginal');
  assert.ok(outText.includes('GPano:ProjectionType="equirectangular"'), 'Missing GPano XMP');
  assert.ok(outText.includes('GPano:CroppedAreaTopPixels="939"'), 'Incorrect GPano crop top');
});
