/* Two isolated guest browsers use synthetic public card videos in a temporary
 * signalling room. The room lookup is mocked; no database room/account is created. */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { chromium } = require('playwright');

const fixtures = [
 ['Yugioh', 'yugioh', '46986414', 'Dark Magician', '89631139', 'Blue-Eyes White Dragon'],
 ['Pokemon', 'pokemon', 'base1-4', 'Charizard', 'base1-58', 'Pikachu'],
 ['Magic', 'magic', '00006596-1166-4a79-8443-ca9f82e6db4e', 'Kor Outfitter', '803a6ac7-9327-4c2f-b023-93f5f65f83b8', 'Awaken the Bear'],
 ['One Piece', 'onepiece', 'EB01-001', 'Kouzuki Oden', 'OP09-072', 'Franky'],
 ['Dragon Ball', 'dragonball', 'FB01-001', 'Son Goku', 'ST01-071', 'Vegeta'],
 ['Riftbound', 'riftbound', 'ogn-001-298', 'Blazing Scorcher', 'ogn-275-298', 'Altar to Unity'],
].filter(row => !process.argv[2] || process.argv.slice(2).includes(row[1]));

async function scene(game, id) {
 const file = game === 'yugioh' ? `../scanner-cache/${id}.jpg` : `.scanner-cache/${game}/${encodeURIComponent(id)}.webp`;
 const card = await sharp(fs.readFileSync(file)).resize({ width: 230, height: 330, fit: 'inside' }).png().toBuffer();
 const { width, height } = await sharp(card).metadata();
 return 'data:image/png;base64,' + (await sharp({ create: { width: 640, height: 480, channels: 3, background: '#30343b' } })
  .composite([{ input: card, left: Math.round((640 - width) / 2), top: Math.round((480 - height) / 2) }]).png().toBuffer()).toString('base64');
}

(async () => {
 const base = process.env.BASE_URL || 'http://localhost:3102';
 const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
 try {
  for (const [roomGame, game, id, name, otherId, otherName] of fixtures) {
   const room = randomUUID(), contexts = [], pages = [], errors = [];
   try {
    for (const cardId of [id, otherId]) {
     const context = await browser.newContext({ locale: 'it-IT', viewport: { width: 1440, height: 1100 } });
     contexts.push(context);
     const page = await context.newPage(); pages.push(page);
     page.on('pageerror', error => errors.push(error.message));
     page.on('websocket', socket => {
      socket.on('framereceived', ({ payload }) => {
       try { const frame = JSON.parse(String(payload)); const data = frame.payload || frame[4]; if (data?.status === 'error') console.log('SIGNALLING ERROR', JSON.stringify(data.response)); } catch {}
      });
     });
     await page.route('**/rest/v1/rooms?*', route => route.fulfill({ json: {
      settings: { gameType: roomGame, matchMode: 'ffa' }, host_id: null, format: 'Test', max_players: 2,
     } }));
     await page.addInitScript(async url => {
      window.__cameraRequests = 0; window.__channels = []; window.__cardMessages = []; window.__activeScannerWorkers = 0;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
       constructor(...args) { super(...args); this.scanner = String(args[0]).includes('/scanner/worker.js'); if (this.scanner) window.__activeScannerWorkers++; }
       terminate() { if (this.scanner) { this.scanner = false; window.__activeScannerWorkers--; } super.terminate(); }
      };
      const NativePeer = window.RTCPeerConnection;
      const watch = channel => {
       window.__channels.push(channel);
       const send = channel.send.bind(channel);
       channel.send = data => { try { const message = JSON.parse(data); if (message.type === 'card-declared') window.__cardMessages.push(message.data); } catch {} return send(data); };
      };
      window.RTCPeerConnection = class extends NativePeer {
       constructor(...args) { super(...args); this.addEventListener('datachannel', event => watch(event.channel)); }
       createDataChannel(...args) { const channel = super.createDataChannel(...args); watch(channel); return channel; }
      };
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext('2d');
      window.__replaceScene = async next => {
       const image = await createImageBitmap(await (await fetch(next)).blob());
       window.__sceneImage?.close(); window.__sceneImage = image;
       canvas.width = image.width; canvas.height = image.height; ctx.drawImage(image, 0, 0);
      };
      const prepared = window.__replaceScene(url);
      navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'test-camera', label: 'Test camera', groupId: 'test', toJSON() { return {}; } }];
      navigator.mediaDevices.getUserMedia = async () => {
       window.__cameraRequests++; await prepared;
       window.__tableStream = canvas.captureStream(12);
       return window.__tableStream;
      };
      setInterval(() => { if (window.__sceneImage) ctx.drawImage(window.__sceneImage, 0, 0); }, 80);
     }, await scene(game, cardId));
    }
    const [page, opponent] = pages;
    let injectedFailure = false;
    if (game === 'yugioh') await page.route('**/scanner/yugioh/refs-*.json', async route => {
     if (!injectedFailure) { injectedFailure = true; return route.fulfill({ status: 503, body: 'Temporary test outage' }); }
     return route.continue();
    });
    await Promise.all(pages.map(page => page.goto(`${base}/?room=${room}`)));
    await Promise.all(pages.map(page => page.locator('.game-room-container').waitFor({ timeout: 60000 })));
    await Promise.all(pages.map(page => page.waitForFunction(() => window.__channels.some(channel => channel.readyState === 'open'), null, { timeout: 60000 })));
    console.log(game, 'two-peer connection OPEN');
    const panel = page.getByRole('region', { name: 'Riconoscimento carte', exact: true });
    await panel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).click();
    await panel.getByRole('heading', { name, exact: true }).waitFor({ timeout: 90000 });
    const image = panel.getByAltText(`Carta riconosciuta: ${name}`);
    await image.evaluate(image => image.complete && image.naturalWidth ? true : new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; }));
    assert.equal(await page.evaluate(() => window.__cardMessages.length), 0, 'Recognition must not automatically declare a card');
    if (game === 'yugioh') assert.equal(injectedFailure, true, 'Reference retry must be exercised');
    await panel.getByRole('button', { name: 'Dichiara carta', exact: true }).click();
    await opponent.locator('.card-name-overlay').getByText(name, { exact: true }).waitFor({ timeout: 30000 });
    console.log(game, 'local recognition / preview / explicit declaration RECEIVED');
    const peerOption = panel.locator('select option:not([value="self"])').first();
    await peerOption.waitFor({ state: 'attached' });
    const peerSource = await peerOption.getAttribute('value'); assert.ok(peerSource);
    await panel.getByLabel('Video da analizzare', { exact: false }).selectOption(peerSource);
    await panel.getByRole('heading', { name: otherName, exact: true }).waitFor({ timeout: 60000 });
    assert.equal(await panel.getByRole('heading', { name, exact: true }).count(), 0, 'Old source result must clear');
    await panel.getByRole('button', { name: 'Interrompi riconoscimento', exact: true }).click();
    assert.equal(await panel.locator('figure').count(), 0);
    assert.equal(await page.evaluate(() => window.__activeScannerWorkers), 0);
    assert.equal(await page.evaluate(() => window.__tableStream.getVideoTracks()[0].readyState), 'live');
    assert.equal(await page.evaluate(() => window.__cameraRequests), 1, 'Scanner must reuse the table camera');
    assert.equal(await page.evaluate(() => window.__channels.some(channel => channel.readyState === 'open')), true);
    console.log(game, 'remote recognition / stop / shared-camera ownership PASS');

    if (game === 'yugioh') {
     await panel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).click();
     await panel.getByLabel('Video da analizzare', { exact: false }).selectOption('self');
     await panel.getByRole('heading', { name, exact: true }).waitFor();
     const rawScene = Buffer.from((await scene(game, id)).split(',')[1], 'base64');
     const rotatedScene = 'data:image/png;base64,' + (await sharp(rawScene).rotate(270).png().toBuffer()).toString('base64');
     await page.evaluate(url => window.__replaceScene(url), rotatedScene);
     await page.locator('.rotate-btn').click();
     await panel.getByRole('heading', { name, exact: true }).waitFor({ timeout: 30000 });
     await opponent.locator('.video-frame video.rot-90').waitFor();
     const otherPanel = opponent.getByRole('region', { name: 'Riconoscimento carte', exact: true });
     await otherPanel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).click();
     const remoteOption = otherPanel.locator('select option:not([value="self"])').first();
     await remoteOption.waitFor({ state: 'attached' });
     await otherPanel.getByLabel('Video da analizzare', { exact: false }).selectOption(await remoteOption.getAttribute('value'));
     await otherPanel.getByRole('heading', { name, exact: true }).waitFor({ timeout: 30000 });
     await otherPanel.getByRole('button', { name: 'Interrompi riconoscimento', exact: true }).click();
     console.log(game, 'local and remote rotation PASS');

     await page.getByTitle('Disattiva Camera', { exact: true }).click();
     await page.waitForFunction(() => window.__activeScannerWorkers === 0);
     assert.equal(await panel.locator('figure').count(), 0);
     await page.getByTitle('Accendi Camera', { exact: true }).click();
     await panel.getByRole('heading', { name, exact: true }).waitFor({ timeout: 30000 });
     assert.equal(await page.evaluate(() => window.__cameraRequests), 1);
     await panel.getByLabel('Video da analizzare', { exact: false }).selectOption(peerSource);
     await panel.getByRole('heading', { name: otherName, exact: true }).waitFor();
     await contexts[1].close();
     await page.waitForFunction(() => window.__activeScannerWorkers === 0);
     assert.equal(await panel.locator('figure').count(), 0, 'Disconnected peer result must clear');
     assert.equal(await page.evaluate(() => window.__tableStream.getVideoTracks()[0].readyState), 'live');
     console.log(game, 'camera pause/resume and peer departure PASS');

     await panel.getByLabel('Video da analizzare', { exact: false }).selectOption('self');
     await panel.getByRole('heading', { name, exact: true }).waitFor();
     await page.unroute('**/rest/v1/rooms?*');
     await page.route('**/rest/v1/rooms?*', route => route.fulfill({ json: {
      settings: { gameType: 'Pokemon', matchMode: 'ffa' }, host_id: null, format: 'Test', max_players: 2,
     } }));
     await page.evaluate(room => history.pushState(null, '', `?room=${room}`), randomUUID());
     await page.waitForFunction(() => window.__activeScannerWorkers === 0);
     assert.equal(await page.locator('.card-name-overlay').count(), 0, 'Previous room history must clear');
     await page.evaluate(url => window.__replaceScene(url), await scene('pokemon', 'base1-4'));
     for (let i = 0; i < 3; i++) await page.locator('.rotate-btn').click();
     await panel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).click();
     await panel.getByRole('heading', { name: 'Charizard', exact: true }).waitFor({ timeout: 60000 });
     await panel.getByRole('button', { name: 'Interrompi riconoscimento', exact: true }).click();
     assert.equal(await page.evaluate(() => window.__cameraRequests), 1);
     console.log(game, 'room/game switch and automatic catalogue PASS');
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTitle('Cerca e mostra carte', { exact: true }).click();
    assert.equal(await panel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).isVisible(), true);
    await panel.getByRole('button', { name: 'Avvia riconoscimento', exact: true }).click();
    await panel.getByRole('heading', { name: game === 'yugioh' ? 'Charizard' : otherName, exact: true }).waitFor({ timeout: 60000 });
    await page.waitForFunction(() => {
     const images = [...document.querySelectorAll('section[aria-label] figure img')];
     return images.length && images.every(image => image.complete && image.naturalWidth && getComputedStyle(image).opacity === '1');
    });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Mobile overflow');
    if (game === 'yugioh' || game === 'riftbound') await page.screenshot({ path: `../table-scanner-mobile-${game}.png`, fullPage: true });
    await panel.getByRole('button', { name: 'Dichiara carta', exact: true }).click();
    if (game !== 'yugioh') await opponent.locator('.card-name-overlay').getByText(otherName, { exact: true }).waitFor();
    await panel.getByRole('button', { name: 'Interrompi riconoscimento', exact: true }).click();
    assert.deepEqual(errors, [], 'Browser errors');
    console.log(game, 'mobile PASS');
   } catch (error) {
    for (const [i, page] of pages.entries()) {
     await page.getByRole('button', { name: 'Logs', exact: true }).click().catch(() => {});
     console.log(game, 'DIAGNOSTIC', i, (await page.locator('body').innerText()).slice(-5000));
     console.log('MEDIA', await page.evaluate(() => ({ calls: window.__cameraRequests, tracks: window.__tableStream?.getTracks().map(t => ({ state: t.readyState, muted: t.muted })), channels: window.__channels.map(c => c.readyState) })));
     await page.screenshot({ path: `../table-scanner-failure-${i}.png`, fullPage: true });
    }
    throw error;
   } finally { await Promise.all(contexts.map(context => context.close())); }
  }
  console.log('ALL TABLE SCANNER TESTS PASSED');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
