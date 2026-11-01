// Which MWGP commands do the local converted games really run in the player?
//
// Plays each project under MWGP_versions/ for a while with a simple bot (arrow keys and Enter, like the soak of
// tools/test-browser.mjs) on a page where globalThis.__MWGP_EXEC__ is set: the player adds 1 under a command's key each time it
// runs the command through one of its own handlers (see countExecutions in src/player/player-core.js). The totals, the uncaught
// page errors and the maps reached are written to references/exec-evidence.json, which references/promote_from_exec_evidence.py
// turns into player ratings.
//
//   node tools/exec-evidence.mjs [seconds per game, default 45] [--only <project name>]
import { createRequire } from 'node:module';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { execSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const seconds = Number(process.argv.slice(2).find(argument => /^\d+$/.test(argument))) || 45;
const onlyIndex = process.argv.indexOf('--only');
const only = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
const port = Number(process.env.RPGM_PORT) || 4195;

async function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = ['playwright'];
  try { candidates.push(join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'playwright')); } catch { /* npm not on PATH */ }
  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', 'playwright'));
  for (const candidate of candidates) {
    try { return require(candidate); } catch { /* next */ }
    try { return await import(pathToFileURL(candidate).href); } catch { /* next */ }
  }
  throw new Error('playwright is not installed');
}

function installedChromium() {
  const dir = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'ms-playwright');
  if (!dir || !existsSync(dir)) return undefined;
  const builds = readdirSync(dir).filter(name => /^chromium-\d+$/.test(name)).sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) for (const rel of ['chrome-win/chrome.exe', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
    const file = join(dir, build, rel);
    if (existsSync(file)) return file;
  }
  return undefined;
}

const games = readdirSync(join(root, 'MWGP_versions'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(root, 'MWGP_versions', entry.name, 'mwgp.json')))
  .map(entry => entry.name).filter(name => !only || name.includes(only));
if (!games.length) { console.log('no converted project to play'); process.exit(0); }

const playwright = await loadPlaywright();
const server = spawn('node', ['src/server.js'], { cwd: root, env: { ...process.env, RPGM_PORT: String(port) }, stdio: 'ignore' });
await new Promise(resolve => setTimeout(resolve, 2500));
const browser = await playwright.chromium.launch({ executablePath: installedChromium(), args: ['--enable-unsafe-swiftshader', '--use-gl=angle'] });
const report = { generatedAt: new Date().toISOString(), secondsPerGame: seconds, games: {} };

for (const name of games) {
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  await context.addInitScript(() => { globalThis.__MWGP_EXEC__ = {}; });
  const page = await context.newPage();
  const totals = {}, errors = [], maps = new Set(['start']);
  let last = {};
  let seed = 4242;
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  page.on('pageerror', error => errors.push(String(error?.message || error).slice(0, 160)));
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) { const map = new URL(frame.url()).searchParams.get('map'); if (map) maps.add(map); } });
  const harvest = async () => {
    const current = await page.evaluate(() => ({ ...(globalThis.__MWGP_EXEC__ || {}) })).catch(() => null);
    if (!current) return;
    for (const [key, count] of Object.entries(current)) totals[key] = (totals[key] || 0) + (count >= (last[key] || 0) ? count - (last[key] || 0) : count);   // a reload starts the counter again
    last = current;
  };
  try {
    await page.goto(`http://127.0.0.1:${port}/player.html?id=${encodeURIComponent(Buffer.from(name, 'utf8').toString('base64url'))}&skipTitle=1`, { waitUntil: 'domcontentloaded' });
    const end = Date.now() + seconds * 1000;
    const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    while (Date.now() < end) {
      try {
        await page.waitForFunction(() => Boolean(globalThis.__MWG__?.currentScene?.mover) && !document.querySelector('#loading'), null, { timeout: 30000 });
        const dialogue = await page.evaluate(() => Boolean(globalThis.__MWG__?.currentScene?.dialogue)).catch(() => false);
        if (dialogue || random() < 0.2) await page.keyboard.press('Enter');
        else { const key = keys[Math.floor(random() * keys.length)]; await page.keyboard.down(key); await page.waitForTimeout(150); await page.keyboard.up(key); }
        await harvest();
        await page.waitForTimeout(60);
      } catch { await page.waitForTimeout(500); }
    }
    await harvest();
    // Exploration: load maps spread over the project and run every event that can be started by the action or touch trigger through the
    // player's own handlers (Enter pressed through the dialogues), within a time budget per game. The commands run are the real converted
    // ones; an uncaught page error still disqualifies the commands of that game.
    const mapIds = await page.evaluate(() => (globalThis.__MWG__?.currentScene?.project?.maps || []).map(map => Number(map.id)).filter(Number.isFinite)).catch(() => []);
    const wanted = Math.min(mapIds.length, Number(process.env.EXPLORE_MAPS) || 14);
    const chosen = Array.from({ length: wanted }, (_, i) => mapIds[Math.floor(i * mapIds.length / Math.max(1, wanted))]);
    const exploreEnd = Date.now() + (Number(process.env.EXPLORE_SECONDS) || 60) * 1000;
    for (const mapId of chosen) {
      if (Date.now() > exploreEnd) break;
      try {
        await page.goto(`http://127.0.0.1:${port}/player.html?id=${encodeURIComponent(Buffer.from(name, 'utf8').toString('base64url'))}&skipTitle=1&map=${mapId}`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => Boolean(globalThis.__MWG__?.currentScene?.mover) && !document.querySelector('#loading'), null, { timeout: 30000 });
        maps.add(String(mapId));
        const total = await page.evaluate(id => (globalThis.__MWG__.currentScene.project.maps.find(map => Number(map.id) === id)?.mwgEvents || []).length, mapId).catch(() => 0);
        for (let index = 0; index < Math.min(total, 60) && Date.now() < exploreEnd; index++) {
          const started = await page.evaluate(([id, i]) => {
            const scene = globalThis.__MWG__?.currentScene;
            const event = scene?.project?.maps?.find(map => Number(map.id) === id)?.mwgEvents?.[i];
            return Boolean(event) && (scene.runEventAt(event.x, event.y, 'action') || scene.runEventAt(event.x, event.y, 'touch'));
          }, [mapId, index]).catch(() => false);
          for (let wait = 0; wait < 12; wait++) {
            const busy = await page.evaluate(() => Boolean(globalThis.__MWG__?.currentScene?.eventRunning || globalThis.__MWG__?.currentScene?.dialogue)).catch(() => false);
            if (!busy) break;
            await page.keyboard.press('Enter'); await page.waitForTimeout(80);
          }
          if (started) await harvest();
        }
        await harvest();
      } catch { /* a map that does not start is skipped */ }
    }
  } catch (error) { errors.push(`could not play: ${String(error?.message || error).slice(0, 160)}`); }
  report.games[name] = { pageErrors: errors, mapsReached: maps.size, commands: Object.fromEntries(Object.entries(totals).sort()) };
  console.log(`${name}: ${Object.keys(totals).length} command kind(s) run, ${errors.length} page error(s), ${maps.size} map(s)`);
  await context.close();
}
await browser.close();
server.kill();
writeFileSync(join(root, 'references', 'exec-evidence.json'), JSON.stringify(report, null, 1));
console.log('written references/exec-evidence.json');
