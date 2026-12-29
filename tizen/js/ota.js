/*
 * Au démarrage : mise à jour à distance de l'appli (code publié sur GitHub) et fichier de
 * configuration à distance (lien / identifiants IPTV). Dans les deux cas, l'appli propose le
 * changement : on peut l'accepter ou le refuser.
 */
'use strict';

var OTA_BUNDLE_ASSET = 'tv-iptv-bundle.json';

/* ================================================================== Mise à jour de l'appli */

App.runningBuild = function () { return window.APP_VERSION ? +APP_VERSION.build : 0; };

/** Dernière version Samsung publiée qui contient un paquet de mise à jour à distance. */
App.findLatestRelease = function () {
  return fetch('https://api.github.com/repos/' + GITHUB_REPO + '/releases?per_page=30', { cache: 'no-store' })
    .then(function (r) {
      if (r.status === 403) throw new Error('GitHub limite les requêtes, réessaie dans une heure');
      if (!r.ok) throw new Error('GitHub (' + r.status + ')');
      return r.json();
    })
    .then(function (releases) {
      var latest = null;
      releases.forEach(function (r) {
        var m = /^tizen-v(\d+)\.(\d+)\.(\d+)$/.exec(r.tag_name || '');
        if (!m || r.draft) return;
        var asset = (r.assets || []).filter(function (a) { return a.name === OTA_BUNDLE_ASSET; })[0];
        if (asset && (!latest || +m[3] > latest.build)) {
          latest = { build: +m[3], name: r.tag_name.replace('tizen-v', ''), bundleUrl: asset.browser_download_url, date: r.published_at };
        }
      });
      return latest;
    });
};

/**
 * Cherche une mise à jour. prompt = proposer de l'installer (au démarrage, ou à la demande
 * depuis les paramètres). Renvoie une promesse résolue quand la proposition est traitée.
 */
App.checkUpdate = function (silent, prompt, manual) {
  if (App.update.status === 'checking' || App.update.status === 'installing') return Promise.resolve();
  if (!silent) { App.update = { status: 'checking' }; App.refreshVisible(); }
  return App.findLatestRelease().then(function (latest) {
    var bad = window.TVIPTV_LOADER ? TVIPTV_LOADER.badBuild() : null;
    if (!latest) {
      App.update = { status: silent ? 'idle' : 'error', message: 'Aucune version à distance publiée pour l\'instant' };
    } else if (latest.build > App.runningBuild() && latest.build !== bad) {
      App.update = { status: 'available', latest: latest };
    } else {
      App.update = { status: 'uptodate', latest: latest };
    }
    App.refreshVisible();
    App.renderNav();
    if (prompt && App.update.status === 'available') {
      var ignored = Store.get('ota.ignoredBuild', 0);
      if (manual || latest.build !== ignored) return App.promptUpdate(latest);
    }
  }).catch(function (e) {
    App.update = { status: silent ? 'idle' : 'error', message: 'Vérification impossible : ' + e.message };
    App.refreshVisible();
  });
};

App.promptUpdate = function (latest) {
  return new Promise(function (resolve) {
    whenNoModal(function () {
      Modal.menu('Mise à jour disponible', [
        { label: 'Installer la version ' + latest.name, action: function () { App.installUpdate(latest); resolve(); } },
        { label: 'Plus tard', action: resolve },
        { label: 'Ignorer cette version', action: function () { Store.set('ota.ignoredBuild', latest.build); resolve(); } },
      ], 'Version actuelle : ' + (window.APP_VERSION ? APP_VERSION.name : 'dev') + ' → nouvelle : ' + latest.name +
        '. L\'appli redémarre en quelques secondes ; tes playlists et favoris sont conservés.');
      // Retour = « Plus tard »
      watchModalClosed(resolve);
    });
  });
};

App.installUpdate = function (latest) {
  if (!window.TVIPTV_LOADER) { toast('Mise à jour à distance indisponible dans cette version : réinstalle avec le script'); return; }
  App.update = { status: 'installing', latest: latest };
  App.refreshVisible();
  toast('Téléchargement de la version ' + latest.name + '…');
  fetch(latest.bundleUrl, { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('téléchargement (' + r.status + ')'); return r.json(); })
    .then(function (bundle) {
      if (!bundle || +bundle.build !== latest.build || typeof bundle.js !== 'string' || typeof bundle.css !== 'string' || bundle.js.length < 1000) {
        throw new Error('paquet de mise à jour invalide');
      }
      return TVIPTV_LOADER.saveOta({ build: +bundle.build, name: bundle.name, js: bundle.js, css: bundle.css, installed: Date.now() });
    })
    .then(function () {
      toast('Version ' + latest.name + ' installée, redémarrage…');
      setTimeout(function () { location.reload(); }, 1200);
    })
    .catch(function (e) {
      App.update = { status: 'error', latest: latest, message: 'Échec de la mise à jour : ' + (e.message || e) };
      App.refreshVisible();
      toast(App.update.message);
    });
};

App.resetToPackage = function () {
  if (!window.TVIPTV_LOADER) return;
  TVIPTV_LOADER.resetOta().then(function () {
    toast('Retour à la version installée, redémarrage…');
    setTimeout(function () { location.reload(); }, 1200);
  });
};

/* ================================================================== Configuration à distance */

App.remoteConfig = { status: 'idle', message: null, checked: null };

App.remoteConfigUrl = function () {
  return (App.settings.remoteConfigUrl || window.REMOTE_CONFIG_URL || '').trim();
};

/** Lit et vérifie le fichier : { name, url } (lien M3U) ou { name, host, username, password }. */
App.parseRemoteConfig = function (text) {
  var c;
  try { c = JSON.parse(text); } catch (e) { throw new Error('le fichier n\'est pas du JSON valide'); }
  if (!c || typeof c !== 'object') throw new Error('contenu vide');
  var p = c.playlist && typeof c.playlist === 'object' ? c.playlist : c;
  var data = {
    name: String(p.name || 'Mon IPTV').trim(),
    kind: p.host ? 'xtream' : 'm3u',
    url: String(p.url || '').trim(),
    host: String(p.host || '').trim(),
    username: String(p.username || p.user || '').trim(),
    password: String(p.password || p.pass || '').trim(),
    epg: String(p.epg || p.epgUrl || '').trim(),
  };
  if (data.kind === 'xtream') {
    if (!data.username || !data.password) throw new Error('il manque username ou password');
    if (!/^https?:\/\//i.test(data.host)) data.host = 'http://' + data.host;
  } else if (!/^https?:\/\//i.test(data.url)) {
    throw new Error('il faut un « url » (lien M3U) ou un « host » (compte Xtream)');
  }
  return data;
};

function configFingerprint(d) {
  return JSON.stringify([d.kind, d.url, d.host, d.username, d.password, d.epg, d.name]);
}

/** Cherche un changement du fichier de configuration et propose de l'appliquer. */
App.checkRemoteConfig = function (prompt, manual) {
  var url = App.remoteConfigUrl();
  if (!url) { App.remoteConfig = { status: 'none' }; return Promise.resolve(); }
  App.remoteConfig = { status: 'checking' };
  App.refreshVisible();
  var bust = url + (url.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();
  return fetch(bust, { cache: 'no-store' })
    .catch(function () { throw new Error('fichier injoignable'); })
    .then(function (r) { if (!r.ok) throw new Error('le serveur répond ' + r.status); return r.text(); })
    .then(function (text) {
      var data = App.parseRemoteConfig(text);
      var fp = configFingerprint(data);
      App.remoteConfig = { status: 'ok', checked: Date.now(), data: data };
      var current = App.settings.playlists.filter(function (p) { return p.id === 'remote'; })[0];
      var applied = Store.get('remoteConfig.applied', null) === fp && current;
      if (applied) { App.remoteConfig.status = 'uptodate'; App.refreshVisible(); return; }
      // Première configuration (aucune playlist) : appliquée directement.
      if (!App.settings.playlists.length) { App.applyRemoteConfig(data, fp); return; }
      App.remoteConfig.status = 'available';
      App.refreshVisible();
      if (!prompt) return;
      if (!manual && Store.get('remoteConfig.ignored', null) === fp) return;
      return new Promise(function (resolve) {
        whenNoModal(function () {
          var target = data.kind === 'xtream' ? 'Compte Xtream ' + data.username + ' sur ' + hostOf(data.host) : hostOf(data.url);
          Modal.menu('Nouvelle configuration IPTV', [
            { label: 'Appliquer', action: function () { App.applyRemoteConfig(data, fp); resolve(); } },
            { label: 'Plus tard', action: resolve },
            { label: 'Ignorer ce changement', action: function () { Store.set('remoteConfig.ignored', fp); resolve(); } },
          ], '« ' + data.name + ' » · ' + target + '. La playlist actuelle sera remplacée par celle-ci.');
          watchModalClosed(resolve);
        });
      });
    })
    .catch(function (e) {
      App.remoteConfig = { status: 'error', checked: Date.now(), message: e.message || 'erreur' };
      App.refreshVisible();
      if (manual) toast('Configuration à distance : ' + App.remoteConfig.message);
    });
};

App.applyRemoteConfig = function (data, fp) {
  Store.set('remoteConfig.applied', fp);
  App.remoteConfig.status = 'uptodate';
  App.savePlaylist('remote', data);
  toast('Configuration appliquée : ' + data.name);
};

/* ================================================================== Au démarrage */

/** N'affiche une proposition que quand aucune autre fenêtre n'est ouverte. */
function whenNoModal(fn) {
  if (!Modal.isOpen()) { fn(); return; }
  var t = setInterval(function () { if (!Modal.isOpen()) { clearInterval(t); fn(); } }, 300);
}

/** Résout quand la fenêtre de proposition est fermée (touche Retour comprise). */
function watchModalClosed(resolve) {
  var t = setInterval(function () { if (!Modal.isOpen()) { clearInterval(t); resolve(); } }, 300);
}

App.startupChecks = function () {
  // D'abord la configuration (elle peut changer la playlist), puis la mise à jour de l'appli.
  App.checkRemoteConfig(true, false)
    .then(function () { return App.checkUpdate(true, true, false); })
    .catch(function () { });
};
