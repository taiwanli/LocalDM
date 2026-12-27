/**
 * Build distributable browser extension packages:
 *   release/LocalDM-Extension-Chrome-<version>.zip
 *   release/LocalDM-Extension-Firefox-<version>.zip
 * Firefox variant rewrites `chrome.` calls to `browser.` (promise-based WebExtension API).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extDir = path.join(root, 'extension');
const releaseDir = path.join(root, 'release');
const stagingRoot = path.join(root, '.tmp-extension-build');
const chromeManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
const version = chromeManifest.version || '0.0.0';

function copyDir(src, dest, skip = new Set()) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(from, to, skip);
    else fs.copyFileSync(from, to);
  }
}

function zipDir(dir, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.rmSync(outFile, { force: true });
  if (process.platform === 'win32') {
    const ps = `Compress-Archive -Path '${path.join(dir, '*').replace(/'/g, "''")}' -DestinationPath '${outFile.replace(/'/g, "''")}' -Force`;
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'inherit',
    });
    if (result.status !== 0) throw new Error(`Compress-Archive failed (${result.status})`);
  } else {
    const result = spawnSync('zip', ['-qr', outFile, '.'], { cwd: dir, stdio: 'inherit' });
    if (result.status !== 0) throw new Error(`zip failed (${result.status})`);
  }
}

fs.rmSync(stagingRoot, { recursive: true, force: true });
const chromeStage = path.join(stagingRoot, 'chrome');
const firefoxStage = path.join(stagingRoot, 'firefox');
copyDir(extDir, chromeStage, new Set(['manifest.firefox.json']));
copyDir(extDir, firefoxStage, new Set(['manifest.json', 'manifest.firefox.json']));

// Firefox build: swap manifest and use browser.* promise API.
const ffManifest = fs.readFileSync(path.join(extDir, 'manifest.firefox.json'), 'utf8');
fs.writeFileSync(path.join(firefoxStage, 'manifest.json'), ffManifest, 'utf8');
for (const rel of ['background.js', 'content.js', 'popup/popup.js']) {
  const file = path.join(firefoxStage, rel);
  const code = fs.readFileSync(file, 'utf8').replace(/\bchrome\./g, 'browser.');
  fs.writeFileSync(file, code, 'utf8');
}

const chromeZip = path.join(releaseDir, `LocalDM-Extension-Chrome-${version}.zip`);
const firefoxZip = path.join(releaseDir, `LocalDM-Extension-Firefox-${version}.zip`);
zipDir(chromeStage, chromeZip);
zipDir(firefoxStage, firefoxZip);
fs.rmSync(stagingRoot, { recursive: true, force: true });
console.log(`Chrome extension: ${chromeZip}`);
console.log(`Firefox extension: ${firefoxZip}`);