'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

// tile-studio/ sits beside tile-generation/ and regions.json, so generator
// paths derive from the app location. Per-region geography + publish targets
// live in regions.json; the (shared) SSH connection lives in config.json.
const PROJECT_ROOT = path.resolve(__dirname, '..');
const GEN = {
  venvPython: path.join(PROJECT_ROOT, 'venv', 'bin', 'python'),
  generatorCwd: path.join(PROJECT_ROOT, 'tile-generation'),
  generatorScript: path.join(PROJECT_ROOT, 'tile-generation', 'build-toronto-tiles.py'),
  processorScript: path.join(PROJECT_ROOT, 'tile-generation', 'osm_tile_processor.py'),
};
const CONFIG_FILE = path.join(__dirname, 'config.json');
const REGIONS_FILE = path.join(PROJECT_ROOT, 'regions.json');

let mainWindow = null;
let runningChild = null; // one long task at a time

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 820,
    minWidth: 720,
    title: 'Tile Studio',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------- helpers ---
function safeMtimeMs(p) {
  try { return fs.statSync(p).mtimeMs; } catch { return 0; }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

const readConfig = () => readJson(CONFIG_FILE, { ssh: {} });
const readRegions = () => readJson(REGIONS_FILE, { activeRegion: null, regions: [] });
const regionById = (id) => (readRegions().regions || []).find((r) => r.id === id);

function regionPaths(region) {
  const localDir = path.join(PROJECT_ROOT, region.localDir);
  return {
    localDir,
    tilesDir: path.join(localDir, 'tiles'),
    tileIndex: path.join(localDir, 'tile-index.json'),
  };
}

function pipeToRenderer(child, sender, channel) {
  child.stdout.on('data', (d) => sender.send('log', { channel, stream: 'out', text: d.toString() }));
  child.stderr.on('data', (d) => sender.send('log', { channel, stream: 'err', text: d.toString() }));
  child.on('close', (code) => {
    runningChild = null;
    sender.send('log', { channel, stream: 'sys', text: `\n— finished (exit code ${code}) —\n` });
    sender.send('task:done', { channel, code });
  });
  child.on('error', (err) => {
    runningChild = null;
    sender.send('log', { channel, stream: 'err', text: `\n— failed to start: ${err.message} —\n` });
    sender.send('task:done', { channel, code: -1 });
  });
}

// ------------------------------------------------------------------- IPC ----
ipcMain.handle('regions:get', () => {
  const r = readRegions();
  const regions = r.regions || [];
  return {
    regions,
    activeRegion: r.activeRegion || (regions[0] && regions[0].id) || null,
    ssh: readConfig().ssh || {},
  };
});

ipcMain.handle('regions:setActive', (_e, { regionId }) => {
  const r = readRegions();
  r.activeRegion = regionId;
  fs.writeFileSync(REGIONS_FILE, JSON.stringify(r, null, 2) + '\n');
  return { ok: true };
});

ipcMain.handle('config:saveSsh', (_e, ssh) => {
  const c = readConfig();
  c.ssh = ssh;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2) + '\n');
  return { ok: true };
});

// Inventory + staleness for one region. A tile is "stale" if it predates the
// most recent change to the generator code.
ipcMain.handle('tiles:list', (_e, { regionId }) => {
  const region = regionById(regionId);
  if (!region) return { error: 'Unknown region.', total: 0, present: 0, missing: 0, stale: 0, tiles: [] };

  const { tilesDir, tileIndex } = regionPaths(region);
  const generatorMtime = Math.max(safeMtimeMs(GEN.generatorScript), safeMtimeMs(GEN.processorScript));

  if (!fs.existsSync(tileIndex)) {
    return {
      empty: true,
      message: `No tiles generated yet for "${region.label}". Generate them, then refresh.`,
      generatorMtime: generatorMtime ? new Date(generatorMtime).toISOString() : null,
      total: 0, present: 0, missing: 0, stale: 0, tiles: [],
    };
  }

  const index = readJson(tileIndex, { tiles: [] });
  const tiles = (index.tiles || []).map((t) => {
    // Index schemas differ: older indexes carry "file" (e.g. "43.6_-79.3.svg.gz"),
    // the regenerated ones carry "id" (e.g. "43.6_-79.3"). Normalise to a filename.
    const fileName = t.file || (t.id != null ? `${t.id}.svg.gz` : null);
    const m = fileName ? safeMtimeMs(path.join(tilesDir, fileName)) : 0;
    const present = m > 0;
    return {
      file: fileName, lat: t.lat, lng: t.lng,
      present,
      stale: present && generatorMtime > 0 && m < generatorMtime,
      mtime: present ? new Date(m).toISOString() : null,
    };
  });

  return {
    generatorMtime: generatorMtime ? new Date(generatorMtime).toISOString() : null,
    total: tiles.length,
    present: tiles.filter((t) => t.present).length,
    missing: tiles.filter((t) => !t.present).length,
    stale: tiles.filter((t) => t.stale).length,
    tiles,
  };
});

// Run the generator through the project venv. NOTE: the generator does not yet
// take a region argument — it builds its own built-in (Toronto) bounds. Region-
// driven generation (bounds from regions.json) is Phase 2. We surface that so
// the selection isn't silently ignored.
ipcMain.handle('generate:start', (e, { regionId }) => {
  if (runningChild) return { ok: false, error: 'A task is already running.' };
  if (!fs.existsSync(GEN.venvPython)) return { ok: false, error: `venv Python not found at ${GEN.venvPython}` };
  runningChild = spawn(GEN.venvPython, [GEN.generatorScript], { cwd: GEN.generatorCwd });
  pipeToRenderer(runningChild, e.sender, 'generate');
  return {
    ok: true,
    note: regionId === 'toronto'
      ? null
      : `Heads up: the generator has no region CLI yet, so this builds Toronto regardless of the "${regionId}" selection. Region-driven generation is Phase 2.`,
  };
});

// Publish one region's tiles + index to its remote path via rsync over SSH.
ipcMain.handle('publish:start', (e, { regionId, dryRun }) => {
  if (runningChild) return { ok: false, error: 'A task is already running.' };
  const region = regionById(regionId);
  if (!region) return { ok: false, error: 'Unknown region.' };

  const ssh = readConfig().ssh || {};
  const missing = ['host', 'user'].filter((k) => !ssh[k] || String(ssh[k]).startsWith('REPLACE_'));
  if (missing.length) return { ok: false, error: `Set SSH ${missing.join(', ')} in Settings first.` };
  if (!region.remotePath) return { ok: false, error: `Region "${region.label}" has no remotePath in regions.json.` };

  const { localDir } = regionPaths(region);
  if (!fs.existsSync(path.join(localDir, 'tile-index.json'))) {
    return { ok: false, error: `Nothing to publish — "${region.label}" has no generated tiles yet.` };
  }

  const sshKey = ssh.sshKey ? ssh.sshKey.replace(/^~/, process.env.HOME || '~') : null;
  const sshCmd = `ssh -p ${ssh.port || 22}${sshKey ? ` -i "${sshKey}"` : ''}`;
  const rsyncArgs = [
    '-avz', '--progress',
    ...(dryRun ? ['--dry-run'] : []),
    '--exclude', 'data/', '--exclude', '*.osm.pbf', '--exclude', '*.osm',
    '-e', sshCmd,
    localDir + '/',
    `${ssh.user}@${ssh.host}:${region.remotePath}`,
  ];

  runningChild = spawn('rsync', rsyncArgs);
  pipeToRenderer(runningChild, e.sender, 'publish');
  return { ok: true, command: `rsync ${rsyncArgs.join(' ')}` };
});

ipcMain.handle('task:cancel', () => {
  if (runningChild) { runningChild.kill('SIGINT'); return { ok: true }; }
  return { ok: false, error: 'Nothing is running.' };
});
