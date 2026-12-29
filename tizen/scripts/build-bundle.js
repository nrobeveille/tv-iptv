#!/usr/bin/env node
/*
 * Fabrique le paquet de mise à jour à distance (tv-iptv-bundle.json) : tout le code JS et CSS
 * de l'appli dans un seul fichier, téléchargé par la TV au démarrage.
 *
 *   node tizen/scripts/build-bundle.js <build> <nom> <fichier de sortie>
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const [build, name, out] = process.argv.slice(2);
if (!build || !name || !out) {
  console.error('Usage : build-bundle.js <build> <nom> <sortie>');
  process.exit(1);
}

const root = path.join(__dirname, '..');
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, 'js/files.js'), 'utf8'), sandbox);
const files = sandbox.window.TVIPTV_FILES;

const js = files.js.map((f) => `/* ${f} */\n` + fs.readFileSync(path.join(root, f), 'utf8')).join('\n;\n');
const css = files.css.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');

// Le paquet doit au moins se compiler.
new vm.Script(js, { filename: 'bundle.js' });

const bundle = { build: Number(build), name, created: new Date().toISOString(), files: files.js, js, css };
fs.writeFileSync(out, JSON.stringify(bundle));
console.log(`${out} : version ${name}, ${files.js.length} fichiers JS, ${(Buffer.byteLength(JSON.stringify(bundle)) / 1024).toFixed(0)} Ko`);
