/*
 * Lanceur de l'appli (fait partie du paquet installé, jamais mis à jour à distance : il doit
 * rester simple et sûr).
 *
 * Au démarrage, il lance :
 *  - la version téléchargée depuis GitHub (mise à jour à distance) si elle est plus récente
 *    que celle du paquet et qu'elle n'a pas planté au lancement précédent ;
 *  - sinon la version livrée dans le paquet.
 * Si une version téléchargée plante avant d'avoir fini de démarrer, elle est écartée et le
 * lancement suivant repart sur la version du paquet.
 */
(function () {
  'use strict';

  var PKG = window.PACKAGE_VERSION || { build: 0, name: 'dev' };
  var FILES = window.TVIPTV_FILES || { css: [], js: [] };
  var BOOT_KEY = 'tviptv.boot';
  var BAD_KEY = 'tviptv.badBuild';
  var started = false;

  function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { }
  }

  function openDb() {
    return new Promise(function (resolve, reject) {
      var req = indexedDB.open('tviptv', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function dbRun(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('kv', mode);
        var req = fn(tx.objectStore('kv'));
        tx.oncomplete = function () { resolve(req && req.result); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve) {
      var done = false;
      setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
      promise.then(function (v) { if (!done) { done = true; resolve(v); } }, function () { if (!done) { done = true; resolve(null); } });
    });
  }

  function startApp() {
    if (started) return;
    started = true;
    if (window.App && typeof window.App.start === 'function') window.App.start();
  }

  /** Version livrée dans le paquet : fichiers chargés un par un. */
  function runBundled() {
    writeJson(BOOT_KEY, { build: PKG.build, ota: false, ok: true });
    window.APP_VERSION = { build: PKG.build, name: PKG.name, ota: false };
    FILES.css.forEach(function (href) {
      var link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      document.head.appendChild(link);
    });
    var i = 0;
    (function next() {
      if (i >= FILES.js.length) { startApp(); return; }
      var s = document.createElement('script');
      s.src = FILES.js[i++];
      s.onload = next;
      s.onerror = next;
      document.body.appendChild(s);
    })();
  }

  /** Version téléchargée : code enregistré sur la TV (IndexedDB), injecté dans la page. */
  function runOta(code) {
    writeJson(BOOT_KEY, { build: code.build, ota: true, ok: false });
    window.APP_VERSION = { build: code.build, name: code.name, ota: true, installed: code.installed || null };
    var style = document.createElement('style');
    style.textContent = code.css;
    document.head.appendChild(style);
    var script = document.createElement('script');
    script.text = code.js + '\n//# sourceURL=tv-iptv-' + code.build + '.js';
    document.body.appendChild(script);
    if (!window.App || typeof window.App.start !== 'function') {
      // Le code téléchargé ne s'est pas chargé : on l'écarte et on lance celui du paquet.
      writeJson(BAD_KEY, code.build);
      style.remove();
      script.remove();
      runBundled();
      return;
    }
    startApp();
  }

  window.TVIPTV_LOADER = {
    packageVersion: PKG,
    /** Appelé par l'appli une fois démarrée sans erreur. */
    markOk: function () {
      var boot = readJson(BOOT_KEY);
      if (boot) { boot.ok = true; writeJson(BOOT_KEY, boot); }
    },
    /** Enregistre une version téléchargée ; elle sera lancée au prochain démarrage. */
    saveOta: function (code) {
      return dbRun('readwrite', function (s) { return s.put(code, 'ota:code'); }).then(function () {
        if (readJson(BAD_KEY) === code.build) localStorage.removeItem(BAD_KEY);
      });
    },
    /** Revient à la version du paquet installé. */
    resetOta: function () {
      return dbRun('readwrite', function (s) { return s.delete('ota:code'); });
    },
    badBuild: function () { return readJson(BAD_KEY); },
  };

  function main() {
    // Version téléchargée qui n'a pas fini de démarrer la dernière fois : on ne la relance pas.
    var last = readJson(BOOT_KEY);
    if (last && last.ota && !last.ok) writeJson(BAD_KEY, last.build);
    var bad = readJson(BAD_KEY);
    var hasDb = typeof indexedDB !== 'undefined';
    var load = hasDb ? withTimeout(dbRun('readonly', function (s) { return s.get('ota:code'); }), 2000) : Promise.resolve(null);
    load.then(function (code) {
      if (code && code.js && code.css && +code.build > +PKG.build && code.build !== bad) runOta(code);
      else runBundled();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
