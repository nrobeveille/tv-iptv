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
 * Cherche une mise à jour. force = l'installer tout de suite (au démarrage, ou depuis les
 * paramètres) : écran de chargement, téléchargement, redémarrage.
 */
App.checkUpdate = function (silent, force) {
  if (App.update.status === 'checking' || App.update.status === 'installing') return Promise.resolve(false);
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
    if (force && App.update.status === 'available' && window.TVIPTV_LOADER) {
      // Garde-fou : si la même version a déjà été tentée il y a peu sans succès, on ne boucle pas.
      var last = Store.get('ota.lastAttempt', null);
      if (last && last.build === latest.build && Date.now() - last.time < 10 * 60000) {
        toast('La mise à jour ' + latest.name + ' n\'a pas pu s\'installer, nouvel essai au prochain démarrage');
        return false;
      }
      App.installUpdate(latest);
      return true;
    }
    return false;
  }).catch(function (e) {
    App.update = { status: silent ? 'idle' : 'error', message: 'Vérification impossible : ' + e.message };
    App.refreshVisible();
    return false;
  });
};

/** Écran plein de mise à jour : logo qui tourne + explication. Bloque la télécommande. */
App.showUpdateScreen = function (latest) {
  var el = document.getElementById('update-screen');
  if (!el) {
    el = document.createElement('div');
    el.id = 'update-screen';
    document.body.appendChild(el);
  }
  el.innerHTML = '<div class="update-box"><div class="spinner"></div>' +
    '<h1>Mise à jour en cours</h1>' +
    '<p>Installation de la version <b>' + esc(latest.name) + '</b> (actuelle : ' + esc(window.APP_VERSION ? APP_VERSION.name : 'dev') + ').</p>' +
    '<p class="sub">L\'appli redémarre toute seule dans quelques secondes. Tes playlists, favoris et réglages sont conservés.</p>' +
    '<p class="update-step">Téléchargement…</p></div>';
  el.classList.add('show');
  App.blocking = true;
  while (Modal.isOpen()) Modal.close();
};

App.hideUpdateScreen = function () {
  var el = document.getElementById('update-screen');
  if (el) el.classList.remove('show');
  App.blocking = false;
};

App.installUpdate = function (latest) {
  if (!window.TVIPTV_LOADER) { toast('Mise à jour à distance indisponible dans cette version : réinstalle avec le script'); return; }
  App.update = { status: 'installing', latest: latest };
  Store.set('ota.lastAttempt', { build: latest.build, time: Date.now() });
  var top = App.top();
  if (top && top.isPlayer) App.pop();
  App.showUpdateScreen(latest);
  var step = function (t) { var e = document.querySelector('#update-screen .update-step'); if (e) e.textContent = t; };
  fetch(latest.bundleUrl, { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('téléchargement (' + r.status + ')'); return r.json(); })
    .then(function (bundle) {
      if (!bundle || +bundle.build !== latest.build || typeof bundle.js !== 'string' || typeof bundle.css !== 'string' || bundle.js.length < 1000) {
        throw new Error('paquet de mise à jour invalide');
      }
      step('Installation…');
      return TVIPTV_LOADER.saveOta({ build: +bundle.build, name: bundle.name, js: bundle.js, css: bundle.css, installed: Date.now() });
    })
    .then(function () {
      step('Redémarrage…');
      setTimeout(function () { location.reload(); }, 800);
    })
    .catch(function (e) {
      App.hideUpdateScreen();
      App.update = { status: 'error', latest: latest, message: 'Échec de la mise à jour : ' + (e.message || e) };
      App.refreshVisible();
      toast(App.update.message + ' — l\'appli continue avec la version ' + (window.APP_VERSION ? APP_VERSION.name : 'actuelle'));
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

/** Un flux du fichier : { name, url } (lien M3U) ou { name, host, username, password }. */
function parseRemotePlaylist(p, index) {
  if (!p || typeof p !== 'object') throw new Error('flux n°' + (index + 1) + ' invalide');
  var data = {
    name: String(p.name || (index ? 'Flux ' + (index + 1) : 'Mon IPTV')).trim(),
    kind: p.host ? 'xtream' : 'm3u',
    url: String(p.url || '').trim(),
    host: String(p.host || '').trim(),
    username: String(p.username || p.user || '').trim(),
    password: String(p.password || p.pass || '').trim(),
    epg: String(p.epg || p.epgUrl || '').trim(),
  };
  var label = '« ' + data.name + ' »';
  if (data.kind === 'xtream') {
    if (!data.username || !data.password) throw new Error(label + ' : il manque username ou password');
    if (!/^https?:\/\//i.test(data.host)) data.host = 'http://' + data.host;
  } else if (!/^https?:\/\//i.test(data.url)) {
    throw new Error(label + ' : il faut un « url » (lien M3U) ou un « host » (compte Xtream)');
  }
  return data;
}

/**
 * Lit le fichier. Deux formats :
 *  - un seul flux : { "name": …, "host"/"url": … } ;
 *  - plusieurs : { "active": "Principal", "playlists": [ {…}, {…} ] }.
 * Renvoie { items: [flux avec id], activeId }.
 */
App.parseRemoteConfig = function (text) {
  var c;
  try { c = JSON.parse(text); } catch (e) { throw new Error('le fichier n\'est pas du JSON valide'); }
  if (!c || typeof c !== 'object') throw new Error('contenu vide');
  var multi = Array.isArray(c.playlists);
  var raw = multi ? c.playlists : [c.playlist && typeof c.playlist === 'object' ? c.playlist : c];
  if (!raw.length) throw new Error('aucun flux dans « playlists »');
  var used = {};
  var items = raw.map(function (p, i) {
    var d = parseRemotePlaylist(p, i);
    var id = multi ? 'remote-' + (normName(d.name) || i) : 'remote';
    while (used[id]) id += '-' + (i + 1);
    used[id] = true;
    d.id = id;
    return d;
  });
  var activeId = null;
  if (c.active != null) {
    var want = String(c.active).trim();
    var hit = items.filter(function (d) { return d.name === want; })[0] || items.filter(function (d) { return normName(d.name) === normName(want); })[0];
    if (hit) activeId = hit.id;
  }
  return { items: items, activeId: activeId };
};

function isRemoteId(id) { return id === 'remote' || String(id).indexOf('remote-') === 0; }

function configFingerprint(cfg) {
  return JSON.stringify([cfg.activeId, cfg.items.map(function (d) { return [d.id, d.name, d.kind, d.url, d.host, d.username, d.password, d.epg]; })]);
}

function credsOf(p) { return [p.kind || 'm3u', p.url || '', p.host || '', p.username || '', p.password || ''].join('\n'); }

/** Liste lisible des changements par rapport aux flux déjà présents. */
App.describeConfigChanges = function (cfg) {
  var current = App.settings.playlists.filter(function (p) { return isRemoteId(p.id); });
  var byId = {};
  current.forEach(function (p) { byId[p.id] = p; });
  var changes = [];
  cfg.items.forEach(function (d) {
    var old = byId[d.id];
    if (!old) changes.push('« ' + d.name + ' » ajouté');
    else if (credsOf(old) !== credsOf(d)) changes.push('« ' + d.name + ' » : ' + (old.host !== d.host || old.url !== d.url ? 'serveur modifié' : 'identifiants modifiés'));
    else if (old.name !== d.name || (old.epgUrl || '') !== d.epg) changes.push('« ' + d.name + ' » modifié');
  });
  current.forEach(function (p) {
    if (!cfg.items.some(function (d) { return d.id === p.id; })) changes.push('« ' + p.name + ' » retiré');
  });
  if (cfg.activeId && cfg.activeId !== App.settings.activeId) {
    var a = cfg.items.filter(function (d) { return d.id === cfg.activeId; })[0];
    changes.push('flux actif : « ' + a.name + ' »');
  }
  return changes;
};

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
      var cfg = App.parseRemoteConfig(text);
      var fp = configFingerprint(cfg);
      App.remoteConfig = { status: 'ok', checked: Date.now(), data: cfg };
      // Fichier inchangé depuis la dernière application : rien à proposer (même si on a basculé
      // entre-temps sur un autre flux ou modifié une playlist dans l'appli).
      if (Store.get('remoteConfig.applied', null) === fp && App.settings.playlists.some(function (p) { return isRemoteId(p.id); })) {
        App.remoteConfig.status = 'uptodate';
        App.refreshVisible();
        return;
      }
      var changes = App.describeConfigChanges(cfg);
      // Rien de nouveau par rapport à ce qui est déjà dans l'appli.
      if (!changes.length) {
        Store.set('remoteConfig.applied', fp);
        App.remoteConfig.status = 'uptodate';
        App.refreshVisible();
        return;
      }
      // Première configuration (aucune playlist) : appliquée directement.
      if (!App.settings.playlists.length) { App.applyRemoteConfig(cfg, fp); return; }
      App.remoteConfig.status = 'available';
      App.remoteConfig.changes = changes;
      App.refreshVisible();
      if (!prompt) return;
      if (!manual && Store.get('remoteConfig.ignored', null) === fp) return;
      return new Promise(function (resolve) {
        whenNoModal(function () {
          Modal.menu('Nouvelle configuration IPTV', [
            { label: 'Appliquer', action: function () { App.applyRemoteConfig(cfg, fp); resolve(); } },
            { label: 'Plus tard', action: resolve },
            { label: 'Ignorer ce changement', action: function () { Store.set('remoteConfig.ignored', fp); resolve(); } },
          ], changes.slice(0, 5).join(' · ') + (changes.length > 5 ? ' · …' : ''));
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

/** Remplace les flux gérés à distance (les playlists ajoutées à la main ne sont pas touchées). */
App.applyRemoteConfig = function (cfg, fp) {
  var s = App.settings;
  var before = {};
  s.playlists.forEach(function (p) { before[p.id] = p; });
  var active = App.activePlaylist();
  var activeBefore = active ? active.id : null;
  var activeTouched = false;

  var remotes = cfg.items.map(function (d) {
    var p = { id: d.id, name: d.name, kind: d.kind, url: d.url, host: d.host, username: d.username, password: d.password, epgUrl: d.epg };
    var old = before[d.id];
    if (old && credsOf(old) !== credsOf(p)) {
      DB.del('pl:' + p.id); DB.del('xt:' + p.id); DB.del('epg:' + p.id); Store.set('plmeta:' + p.id, {});
      if (p.id === activeBefore) activeTouched = true;
    } else if (old && (old.epgUrl || '') !== p.epgUrl) {
      DB.del('epg:' + p.id);
      if (p.id === activeBefore) activeTouched = true;
    }
    return p;
  });
  s.playlists.forEach(function (p) {
    if (isRemoteId(p.id) && !cfg.items.some(function (d) { return d.id === p.id; })) {
      DB.del('pl:' + p.id); DB.del('xt:' + p.id); DB.del('epg:' + p.id);
    }
  });
  s.playlists = remotes.concat(s.playlists.filter(function (p) { return !isRemoteId(p.id); }));
  if (cfg.activeId) s.activeId = cfg.activeId;
  else if (!s.playlists.some(function (p) { return p.id === s.activeId; })) s.activeId = s.playlists[0].id;
  Store.set('remoteConfig.applied', fp);
  App.save();
  App.remoteConfig.status = 'uptodate';
  toast('Configuration appliquée : ' + remotes.length + ' flux');
  if (s.activeId !== activeBefore || activeTouched || !App.content) {
    App.autoResumeDone = true;
    App.section = 'live';
    App.loadActive();
  } else {
    App.refreshVisible();
  }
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
  // D'abord la mise à jour de l'appli (installée d'office, l'appli redémarre), puis la configuration.
  App.checkUpdate(true, true)
    .then(function (updating) { if (!updating) return App.checkRemoteConfig(true, false); })
    .catch(function () { });
};
