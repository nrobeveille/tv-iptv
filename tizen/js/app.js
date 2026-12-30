/* Appli IPTV pour TV Samsung (Tizen) : état, chargement des données, écrans. */
'use strict';

var GITHUB_REPO = 'nrobeveille/tv-iptv';
var SMALL_CATALOG = 5000; // « Toutes les chaînes » n'est proposé qu'en dessous
var EPG_MAX_AGE = 12 * 3600000;

var USER_AGENTS = {
  'VLC': 'VLC/3.0.20 LibVLC/3.0.20',
  'IPTV Smarters': 'IPTVSmartersPlayer',
  'Navigateur': 'Mozilla/5.0 (SMART-TV; Linux; Tizen 7.0) AppleWebKit/537.36 (KHTML, like Gecko) Version/7.0 TV Safari/537.36',
  'Par défaut (TV)': '',
};
var ASPECTS = { fit: 'Ajusté', fill: 'Étiré', zoom: 'Zoom (recadré)' };

var SECTIONS = [
  { id: 'live', label: 'TV en direct', icon: '📺' },
  { id: 'movies', label: 'Films', icon: '🎬' },
  { id: 'series', label: 'Séries', icon: '🎞' },
  { id: 'favorites', label: 'Favoris', icon: '★' },
  { id: 'search', label: 'Rechercher', icon: '🔍' },
  { id: 'settings', label: 'Paramètres', icon: '⚙' },
];

var App = {
  settings: null,
  catalog: null,
  guide: new EPG.Guide(null),
  load: { loading: false, progress: null, error: null },
  epgState: { loading: false, error: null, url: null },
  update: { status: 'idle', latest: null, message: null },
  screens: [],
  section: 'live',
  sections: {},
  loadToken: 0,
  autoResumeDone: false,
};

/* ================================================================== Réglages */

App.defaults = function () {
  return { playlists: [], activeId: null, favorites: [], recents: [], aspect: 'fit', ua: 'VLC', resumeLast: false, lastChannel: null, remoteConfigUrl: '' };
};

App.save = function () { Store.set('settings', App.settings); };

App.activePlaylist = function () {
  var s = App.settings;
  return s.playlists.filter(function (p) { return p.id === s.activeId; })[0] || s.playlists[0] || null;
};

App.userAgent = function () {
  var ua = USER_AGENTS[App.settings.ua];
  return ua == null ? USER_AGENTS.VLC : ua;
};

/**
 * Clé stable d'une chaîne, d'un film, d'un épisode ou d'une série : basée sur le NOM (et pas
 * sur l'adresse du flux, qui contient serveur et identifiants). Favoris, chaînes récentes et
 * reprise de lecture survivent ainsi à un changement de fournisseur ou de mot de passe :
 * « FR| TF1 HD » et « TF1 » donnent la même clé.
 */
var LANG_TAGS = /[\s\-_.|(\[]*\b(vf|vff|vfq|vostfr|vost|vo|multi|truefrench|french|subfrench)\b[)\]]*\s*$/i;
function normName(n) {
  var raw = String(n || '');
  for (var i = 0; i < 3 && LANG_TAGS.test(raw); i++) raw = raw.replace(LANG_TAGS, '');
  return EPG.normalize(raw) || String(n || '').toLowerCase().trim();
}

/** Distance de Levenshtein, arrêtée dès qu'elle dépasse max (renvoie alors max + 1). */
function levenshtein(a, b, max) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  var prev = [], cur = [], i, j;
  for (j = 0; j <= b.length; j++) prev[j] = j;
  for (i = 1; i <= a.length; i++) {
    cur = [i];
    var rowMin = i;
    for (j = 1; j <= b.length; j++) {
      var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Écart toléré : aucun pour les noms courts (TF1, M6), puis 1, 2 ou 3 lettres selon la longueur. */
function fuzzyTolerance(len) { return len <= 4 ? 0 : len <= 8 ? 1 : len <= 15 ? 2 : 3; }
function digitsOf(s) { return (s.match(/\d+/g) || []).join(','); }
function mediaKey(it) {
  if (!it) return '';
  if (it.snap) return it.snap.k;
  if (it.episodes) return 'series:' + normName(it.name);
  if (it.type === 'series' && it.seriesName) return 'ep:' + normName(it.seriesName) + ':' + it.season + ':' + it.episode;
  return (it.type || 'live') + ':' + normName(it.name);
}

/* Favoris, récents et dernière chaîne : voir favorites.js */

/** Position de lecture des films / épisodes : { url: [ms, pourcentage] }. */
App.positions = {
  all: null,
  load: function () { if (!this.all) this.all = Store.get('positions', {}); return this.all; },
  entry: function (item) { var a = this.load(); return a[mediaKey(item)] || (item && a[item.url]) || null; },
  get: function (item) { var p = this.entry(item); return p ? p[0] : 0; },
  progress: function (item) { var p = this.entry(item); return p ? p[1] / 100 : 0; },
  save: function (item, pos, dur) {
    var all = this.load();
    if (dur <= 0) return;
    var key = mediaKey(item);
    if (item.url) delete all[item.url];
    if (pos < 30000 || pos > dur - 90000) delete all[key];
    else all[key] = [pos, Math.round(pos * 100 / dur)];
    var keys = Object.keys(all);
    if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(function (k) { delete all[k]; });
    Store.set('positions', all);
  },
};

/* ================================================================== Playlist et guide */

App.isPlaying = function () { var t = App.top(); return !!(t && t.isPlayer); };

/** Supprime tout ce qui est en cache pour une playlist (catalogue, guide, anciens formats). */
App.dropCaches = function (id) {
  DB.delPrefix('cat:' + id + ':');
  DB.delPrefix('epg:' + id + ':');
  DB.del('pl:' + id); DB.del('xt:' + id); DB.del('epg:' + id);
  Store.set('plmeta:' + id, {});
};

App.progressFn = function (token, silent) {
  return function (msg) {
    if (token !== App.loadToken || silent) return;
    App.load.progress = msg;
    App.renderStatus();
  };
};

App.loadActive = function () {
  var token = ++App.loadToken;
  var p = App.activePlaylist();
  if (App.catalog) App.catalog.close();
  App.catalog = null;
  App.guide = new EPG.Guide(null);
  App.shortEpg = {};
  App.epgDeferred = null;
  App.epgState = { loading: false, error: null, url: null };
  App.invalidate();
  if (!p) {
    App.load = { loading: false, progress: null, error: null };
    App.renderHome();
    return Promise.resolve();
  }
  App.load = { loading: true, progress: 'Ouverture de la playlist…', error: null };
  App.renderHome();
  var cat = new Catalog(p);
  return cat.open(App.progressFn(token)).then(function (r) {
    if (token !== App.loadToken) { cat.close(); return; }
    App.setCatalog(cat, p);
    if (r.stale) App.refreshPlaylist(true);
  }).catch(function (e) {
    if (token !== App.loadToken) return;
    App.load = { loading: false, progress: null, error: (e && e.message) || 'Téléchargement impossible' };
    App.renderHome();
    // Playlist inutilisable : on propose le flux suivant (s'il y en a un).
    if (App.offerFailover) App.offerFailover(App.load.error);
  });
};

App.setCatalog = function (cat, p) {
  App.catalog = cat;
  cat.onChange = function (what) {
    if (App.catalog !== cat) return;
    if (what === 'counts') {
      clearTimeout(App.countsTimer);
      App.countsTimer = setTimeout(App.refreshVisible, 600);
      if (!cat.liveDone && cat.fullyCached(['live'])) {
        // Toutes les chaînes sont en cache : guide TV et favoris des autres flux.
        cat.liveDone = true;
        if (App.epgDeferred) App.loadEpg(App.epgDeferred, false);
        App.reconcileSnaps();
      }
    } else if (what === 'complete') {
      App.reconcileSnaps();
      App.refreshVisible();
    }
  };
  App.load = { loading: false, progress: null, error: null };
  App.favSet = null;
  App.invalidate();
  App.renderHome();
  App.maybeResume();
  if (App.resumeAfterSwitch) App.resumeAfterSwitch();
  App.whenStarted(function () {
    if (App.catalog !== cat) return;
    setTimeout(function () { if (App.catalog === cat) App.loadEpg(p, false); }, 3000);
    App.reconcileSnaps();
    cat.prefetch(App.isPlaying);
  });
};

/** Actualise la playlist. silent === true : en arrière-plan (cache de plus de 24 h). */
App.refreshPlaylist = function (silent) {
  silent = silent === true;
  var p = App.activePlaylist(), cat = App.catalog;
  if (!p) return;
  if (!cat) { App.loadActive(); return; }
  if (App.load.loading) return;
  var token = App.loadToken;
  App.load = { loading: true, progress: 'Mise à jour…', error: null };
  App.renderStatus();
  cat.download(App.progressFn(token, silent), !silent).then(function () {
    if (token !== App.loadToken) return;
    App.load = { loading: false, progress: null, error: null };
    Store.set('plmeta:' + p.id, { updated: Date.now() });
    if (!silent) toast('Playlist à jour : ' + App.countsLabel());
    App.invalidate();
    App.renderHome();
    cat.prefetch(App.isPlaying);
    App.reconcileSnaps();
  }).catch(function (e) {
    if (token !== App.loadToken) return;
    App.load = { loading: false, progress: null, error: (e && e.message) || 'Téléchargement impossible' };
    if (!silent) toast(App.load.error);
    App.renderHome();
  });
};

/** « 1 234 chaînes · 18 000 films · … » (au moins N tant que tout n'est pas compté). */
App.countsLabel = function () {
  var c = App.catalog;
  if (!c || !c.index) return '';
  var parts = [];
  [['live', 'chaîne', 'chaînes'], ['movie', 'film', 'films'], ['series', 'série', 'séries']].forEach(function (d) {
    var t = c.total(d[0]);
    if (!t.categories) return;
    if (t.complete) parts.push(t.count + ' ' + (t.count > 1 ? d[2] : d[1]));
    else if (t.count) parts.push('au moins ' + t.count + ' ' + d[2]);
    else parts.push(t.categories + ' catégories de ' + d[2]);
  });
  return parts.join(' · ');
};

/** Télécharge le texte d'une URL (guide TV sur les anciennes TV). */
function fetchText(url) {
  return fetch(url, { cache: 'no-store' }).then(function (res) {
    if (!res.ok) throw new Error('Erreur du serveur (' + res.status + ')');
    return res.text();
  });
}

App.epgUrl = function (p) {
  return (p.epgUrl && p.epgUrl.trim()) || (App.catalog && App.catalog.index && App.catalog.index.headerEpg) || EPG.xtreamUrl(p.url);
};

App.epgGuide = function (pid, meta) {
  return new EPG.Guide(meta, function (b) { return DB.get('epg:' + pid + ':b' + b); }, function () {
    // Un seul rafraîchissement pour plusieurs paquets arrivés ensemble.
    if (App.epgTimer) return;
    App.epgTimer = setTimeout(function () { App.epgTimer = null; App.refreshVisible(); }, 300);
  });
};

/**
 * Travaux lourds en arrière-plan (guide TV, mise en cache, favoris) : seulement une fois la
 * vérification de mise à jour du démarrage terminée, pour qu'une correction puisse toujours
 * s'installer avant.
 */
App.whenStarted = function (fn) {
  if (App.startupSettled) { fn(); return; }
  (App.startupQueue = App.startupQueue || []).push(fn);
};
App.settleStartup = function () {
  if (App.startupSettled) return;
  App.startupSettled = true;
  var q = App.startupQueue || [];
  App.startupQueue = [];
  q.forEach(function (fn) { try { fn(); } catch (e) { console.error(e); } });
};

App.loadEpg = function (p, force) {
  var url = App.epgUrl(p);
  var cat = App.catalog;
  App.epgDeferred = null;
  App.epgState = { loading: false, error: null, url: url };
  if (!url || !cat) { App.guide = new EPG.Guide(null); return Promise.resolve(); }
  return DB.get('epg:' + p.id + ':meta').then(function (meta) {
    if (App.catalog !== cat) return;
    var valid = meta && meta.v === 2 && meta.url === url;
    if (valid) { App.guide = App.epgGuide(p.id, meta); App.refreshVisible(); }
    if (!force && valid && Date.now() - meta.updated < EPG_MAX_AGE) return;
    // Compte Xtream : on attend que la liste des chaînes soit en cache pour ne garder que leurs
    // programmes (le guide complet d'un fournisseur est énorme). En attendant, le programme
    // est demandé chaîne par chaîne à l'API.
    if (!force && cat.kind === 'xtream' && !cat.fullyCached(['live'])) { App.epgDeferred = p; return; }
    return App.downloadEpg(p, url, cat);
  });
};

/** Identifiants et noms des chaînes de la playlist (filtre du guide), si elles sont en cache. */
App.epgFilter = function (cat) {
  if (!cat.fullyCached(['live'])) return Promise.resolve(null);
  var set = new Set(), xt = cat.kind === 'xtream';
  return cat.scan(['live'], function (t, id, r) {
    var tid = xt ? r[4] : r[3];
    if (tid) set.add(String(tid).toLowerCase());
    var k = EPG.normalize(r[0]);
    if (k) set.add(k);
    if (!xt && r[7]) { k = EPG.normalize(r[7]); if (k) set.add(k); }
  }).then(function () { return set.size ? set : null; });
};

App.downloadEpg = function (p, url, cat) {
  App.epgState.loading = true;
  App.renderStatus();
  return App.epgFilter(cat).then(function (filter) {
    if (App.catalog !== cat) return null;
    if (typeof TextDecoderStream !== 'undefined' && typeof ReadableStream !== 'undefined') return EPG.download(url, filter);
    return fetchText(url).then(function (text) { var parser = new EPG.Parser(filter); parser.feed(text); return parser.finish(); });
  }).then(function (result) {
    if (!result || App.catalog !== cat) return;
    var parts = EPG.split(result);
    result = null;
    parts.meta.url = url;
    parts.meta.updated = Date.now();
    var writes = parts.buckets.map(function (b, i) { return ['epg:' + p.id + ':b' + i, b]; });
    writes.push(['epg:' + p.id + ':meta', parts.meta]);
    return DB.setMany(writes, 'epg:' + p.id + ':').then(function () {
      if (App.catalog !== cat) return;
      App.guide = App.epgGuide(p.id, parts.meta);
      App.epgState = { loading: false, error: null, url: url };
      Store.set('epgmeta:' + p.id, { updated: Date.now() });
      App.refreshVisible();
      App.renderStatus();
    });
  }).catch(function (e) {
    if (App.catalog !== cat) return;
    App.epgState = { loading: false, error: (e && e.message) || 'Guide TV indisponible', url: url };
    App.refreshVisible();
    App.renderStatus();
  });
};

App.isXtream = function () { return !!(App.catalog && App.catalog.kind === 'xtream'); };

/** Programmes d'une chaîne : guide XMLTV, sinon (compte Xtream) guide court demandé à l'API. */
App.programmes = function (ch, fetchIfMissing) {
  var list = App.guide.list(ch);
  if (list.length || !ch || !ch.xtId || !App.isXtream() || App.guide.loading(ch)) return list;
  var entry = App.shortEpg[ch.url];
  var fresh = entry && Date.now() - entry.time < 15 * 60000;
  if (fetchIfMissing && !fresh && !(entry && entry.pending)) {
    var cat = App.catalog;
    App.shortEpg[ch.url] = { time: entry ? entry.time : 0, list: entry ? entry.list : [], pending: true };
    Xtream.shortEpg(cat.acc, ch).then(function (l) {
      if (App.catalog !== cat) return;
      App.shortEpg[ch.url] = { time: Date.now(), list: l };
      clearTimeout(App.shortEpgTimer);
      App.shortEpgTimer = setTimeout(App.refreshVisible, 150);
    }).catch(function () {
      App.shortEpg[ch.url] = { time: Date.now(), list: [] };
    });
  }
  return entry ? entry.list : [];
};
App.progNow = function (ch, t, fetchIfMissing) {
  var l = App.programmes(ch, fetchIfMissing);
  for (var i = 0; i < l.length; i++) if (t >= l[i][0] && t < l[i][1]) return l[i];
  return null;
};
App.progNext = function (ch, t) {
  var l = App.programmes(ch, false);
  for (var i = 0; i < l.length; i++) if (l[i][0] >= t) return l[i];
  return null;
};
App.progUpcoming = function (ch, n, t, fetchIfMissing) {
  return App.programmes(ch, fetchIfMissing).filter(function (p) { return p[1] > t; }).slice(0, n);
};

App.maybeResume = function () {
  if (App.autoResumeDone) return;
  App.autoResumeDone = true;
  var s = App.settings;
  if (!s.resumeLast || !s.lastChannel || App.screens.length > 1) return;
  App.playSnap(s.lastChannel, null);
};

/** Lance un instantané (dernière chaîne, chaîne d'avant une bascule) avec sa catégorie pour zapper. */
App.playSnap = function (snap, notFoundMsg) {
  var cat = App.catalog;
  return App.resolveSnaps([snap], { network: true }).then(function (r) {
    var ch = r[0];
    if (App.catalog !== cat) return;
    if (!ch) { if (notFoundMsg) toast(notFoundMsg); return; }
    if (ch.type !== 'live' || ch.catId == null) { App.play([ch], 0); return; }
    return cat.items('live', ch.catId).catch(function () { return []; }).then(function (list) {
      if (App.catalog !== cat) return;
      var i = -1;
      for (var k = 0; k < list.length && i < 0; k++) if (list[k].url === ch.url) i = k;
      if (i < 0) { list = [ch]; i = 0; }
      App.play(list, i);
    });
  });
};

/** Chaîne de numéro n (saisie au clavier de la télécommande), avec sa catégorie. */
App.findByNumber = function (n) {
  var cat = App.catalog;
  if (!cat) return Promise.resolve(null);
  var hit = null, xt = cat.kind === 'xtream';
  return cat.scan(['live'], function (t, id, r) {
    if ((xt ? r[3] : r[4]) === n) { hit = id; return false; }
  }).then(function () {
    if (hit == null || App.catalog !== cat) return null;
    return cat.items('live', hit).then(function (list) {
      for (var i = 0; i < list.length; i++) if (list[i].number === n) return { list: list, index: i };
      return null;
    });
  });
};

/* ================================================================== Mises à jour : voir ota.js */

/* ================================================================== Navigation entre écrans */

App.top = function () { return App.screens[App.screens.length - 1]; };

App.push = function (screen) {
  var prev = App.top();
  if (prev) {
    var z = prev.zones[prev.zone];
    if (z) z.blur();
    prev.el.classList.add('hidden');
    if (prev.onHide) prev.onHide();
  }
  App.screens.push(screen);
  document.getElementById('screens').appendChild(screen.el);
  if (screen.onShow) screen.onShow();
  App.focusZone(screen, screen.zone, true);
};

App.pop = function () {
  var s = App.screens.pop();
  if (s) {
    if (s.destroy) s.destroy();
    s.el.remove();
  }
  var top = App.top();
  if (top) {
    top.el.classList.remove('hidden');
    if (top.onShow) top.onShow();
    App.focusZone(top, top.zone, true);
  }
};

App.focusZone = function (screen, name, force) {
  var target = screen.zones[name];
  if (!target || !target.canFocus()) return false;
  var old = screen.zones[screen.zone];
  if (old && old !== target) old.blur();
  if (old !== target || force) {
    screen.zone = name;
    target.focus();
  }
  return true;
};

App.back = function () {
  var top = App.top();
  if (top && top.back && top.back()) return;
  if (App.screens.length > 1) { App.pop(); return; }
  var home = App.screens[0];
  if (home.zone !== 'nav') { App.focusZone(home, 'nav'); return; }
  if (App.section !== 'live') { App.showSection('live'); return; }
  Modal.menu('Quitter IPTV ?', [
    { label: 'Quitter', action: exitApp },
    { label: 'Annuler', action: function () { } },
  ]);
};

App.play = function (items, index) {
  if (!items.length) return;
  var top = App.top();
  if (top && top.isPlayer) App.pop();
  App.push(new PlayerScreen(items, Math.max(0, Math.min(index, items.length - 1))));
};

/* ================================================================== Accueil : menu + rubriques */

App.buildHome = function () {
  var el = document.createElement('div');
  el.className = 'screen home';
  el.innerHTML =
    '<nav class="sidebar"><div class="brand">IPTV</div><div class="pl-name"></div><div class="nav-list"></div>' +
    '<div class="clock"></div><div class="version"></div><div class="status"></div></nav><main class="main"></main>';
  var home = { el: el, zones: {}, neighbors: {}, zone: 'nav' };
  home.zones.nav = new ListZone(el.querySelector('.nav-list'), {
    rowHeight: 76,
    scrollbar: false,
    render: function (s) {
      var badge = s.id === 'settings' && App.update.status === 'available' ? '<i class="dot"></i>' : '';
      return '<div class="nav-item"><span class="ico">' + s.icon + '</span><span>' + esc(s.label) + '</span>' + badge + '</div>';
    },
    isSelected: function (s) { return s.id === App.section; },
    onFocus: function (s) { App.showSection(s.id); },
    onEnter: function () { App.enterSection(); },
  });
  home.zones.nav.setItems(SECTIONS, 0);
  home.key = function (code) {
    // Depuis le menu, la flèche droite entre dans la rubrique.
    if (home.zone === 'nav' && code === Keys.RIGHT) { App.enterSection(); return true; }
    return false;
  };
  home.onShow = function () { App.refreshVisible(); };
  App.home = home;
  App.push(home);
  setInterval(function () { App.renderClock(); }, 15000);
  App.renderClock();
};

App.renderClock = function () {
  var c = App.home && App.home.el.querySelector('.clock');
  if (c) c.textContent = fmtTime(Date.now());
  var v = App.home && App.home.el.querySelector('.version');
  if (v) v.textContent = 'Version ' + (window.APP_VERSION ? APP_VERSION.name : 'dev');
};

App.renderNav = function () {
  if (!App.home) return;
  var p = App.activePlaylist();
  App.home.el.querySelector('.pl-name').textContent = p ? p.name : 'Aucune playlist';
  App.home.zones.nav.refresh();
};

App.renderStatus = function () {
  if (!App.home) return;
  var parts = [];
  if (App.load.loading && App.catalog) parts.push(App.load.progress || 'Mise à jour…');
  if (App.epgState.loading) parts.push('Guide TV…');
  App.home.el.querySelector('.status').textContent = parts.join(' · ');
  var msg = App.home.el.querySelector('.main .message p');
  if (msg && App.load.loading && !App.catalog) msg.textContent = App.load.progress || '';
};

/** Rubrique affichée dans la partie droite. */
App.showSection = function (id) {
  App.section = id;
  App.renderHome();
};

App.enterSection = function () {
  var home = App.home;
  var sec = App.sections[App.currentSectionKey()];
  if (sec && sec.entry && App.focusZone(home, sec.entry)) return;
  if (sec && sec.zones && sec.zones.cats) App.focusZone(home, 'cats'); // catégorie en cours de chargement
};

App.currentSectionKey = function () {
  if (App.section === 'settings') return 'settings';
  if (!App.activePlaylist()) return 'welcome';
  if (!App.catalog) return App.load.loading ? 'loading' : 'error';
  return App.section;
};

/** Oublie les rubriques construites (contenu changé) pour les reconstruire à l'affichage. */
App.invalidate = function (only) {
  Object.keys(App.sections).forEach(function (k) {
    if (only && only.indexOf(k) < 0) return;
    var s = App.sections[k];
    if (s.el) s.el.remove();
    delete App.sections[k];
  });
};

/** Reconstruit des rubriques ; celle affichée est redessinée tout de suite. */
App.rebuild = function (keys) {
  var visible = keys.indexOf(App.currentSectionKey()) >= 0 && App.top() === App.home;
  App.invalidate(keys);
  if (visible) App.renderHome();
  App.refreshVisible();
};

App.renderHome = function () {
  var home = App.home;
  if (!home) return;
  App.renderNav();
  App.renderStatus();
  var key = App.currentSectionKey();
  if (key === 'loading' || key === 'error' || key === 'welcome') App.invalidate([key]);
  var main = home.el.querySelector('.main');
  var sec = App.sections[key];
  if (!sec) {
    sec = App.sections[key] = Sections[key]();
    main.appendChild(sec.el);
  }
  // Une seule rubrique visible ; ses zones remplacent celles de la précédente.
  Object.keys(App.sections).forEach(function (k) { App.sections[k].el.classList.toggle('hidden', k !== key); });
  var focusedZone = home.zone;
  Object.keys(home.zones).forEach(function (z) { if (z !== 'nav') delete home.zones[z]; });
  home.neighbors = { nav: {} };
  Object.keys(sec.zones || {}).forEach(function (z) { home.zones[z] = sec.zones[z]; });
  Object.keys(sec.neighbors || {}).forEach(function (z) { home.neighbors[z] = sec.neighbors[z]; });
  if (sec.entry) home.neighbors.nav.right = sec.entry;
  if (focusedZone !== 'nav') {
    var z = home.zones[focusedZone];
    if (!z || !z.canFocus()) {
      home.zone = 'nav';
      home.zones.nav.focus();
    } else if (!z.active && App.top() === home) {
      z.focus(); // rubrique reconstruite : on redonne le focus à la nouvelle zone
    }
  }
  if (sec.onShow) sec.onShow();
};

/** Rafraîchit ce qui est à l'écran (favoris, programmes en cours, état de mise à jour). */
App.refreshVisible = function () {
  var top = App.top();
  if (!top) return;
  if (top === App.home) {
    var sec = App.sections[App.currentSectionKey()];
    if (sec && sec.refresh) sec.refresh();
    App.renderNav();
  } else if (top.refresh) top.refresh();
};

/* ================================================================== Rubriques */

function messageSection(title, text, buttons) {
  var el = document.createElement('div');
  el.className = 'section message-section';
  el.innerHTML = '<div class="message"><h1>' + esc(title) + '</h1>' + (text ? '<p>' + esc(text) + '</p>' : '') + '<div class="buttons"></div></div>';
  var sec = { el: el, zones: {}, neighbors: {} };
  if (buttons && buttons.length) {
    var list = el.querySelector('.buttons');
    list.style.height = buttons.length * 76 + 'px';
    var zone = new ListZone(list, {
      rowHeight: 76,
      scrollbar: false,
      render: function (b) { return '<div class="button">' + esc(b.label) + '</div>'; },
      onEnter: function (b) { b.action(); },
    });
    zone.setItems(buttons);
    sec.zones.buttons = zone;
    sec.neighbors.buttons = { left: 'nav' };
    sec.entry = 'buttons';
  }
  return sec;
}

function chips(text) { return '<em>' + esc(text) + '</em>'; }

function channelRow(c, now) {
  var p = App.progNow(c, now, false);
  return '<div class="ch">' +
    (c.number ? '<span class="num">' + c.number + '</span>' : '') +
    artwork(c.logo, c.name, 'logo') +
    '<div class="txt"><div class="t1">' + esc(c.name) + '</div>' +
    (p ? '<div class="t2">' + esc(p[2]) + '</div>' + progressBar(EPG.progress(p, now), 'mini') : '') +
    '</div>' + (App.isFav(c) ? '<span class="star">★</span>' : '') + '</div>';
}

function categoryRow(c) {
  var n = c.countOf ? c.countOf() : c.count;
  return '<div class="cat"><span>' + esc(c.label) + '</span>' + (n != null ? chips(n) : '') + '</div>';
}

function posterCell(title, image, fav, progress, caption) {
  return '<div class="poster">' + artwork(image, title, 'cover') +
    (fav ? '<span class="star">★</span>' : '') +
    (progress > 0 ? progressBar(progress, 'poster-bar') : '') + '</div>' +
    '<div class="ptitle">' + esc(title) + '</div>' + (caption ? '<div class="pcaption">' + esc(caption) + '</div>' : '');
}

function seasonsLabel(s) {
  if (s.stub || (s.lazy && !s.lazy.loaded)) return 'Série';
  var n = s.episodes.length;
  return (s.seasons.length > 1 ? s.seasons.length + ' saisons · ' : '') + n + ' épisode' + (n > 1 ? 's' : '');
}

/*
 * Catégories affichées à gauche des rubriques : { key, label, count | countOf(), peek(), load() }.
 * peek() renvoie les éléments s'ils sont déjà en mémoire, load() une promesse.
 */
/** Favoris / récentes : recalculés à chaque affichage (ils changent sans recharger la rubrique). */
function dynamicCat(key, label, fn) {
  return { key: key, label: label, dynamic: true, countOf: function () { return fn().length; }, peek: fn, load: function () { return Promise.resolve(fn()); } };
}

function itemsSignature(items) {
  return items.map(function (x) { return (x.stub ? '~' : '') + mediaKey(x); }).join('|');
}

/** Rafraîchit la catégorie affichée si c'est une liste de favoris qui a changé. */
function refreshDynamic(desc, view) {
  if (desc && desc.dynamic && itemsSignature(desc.peek()) !== itemsSignature(view.items)) view.show(desc);
}

function typeCats(type) {
  var cat = App.catalog;
  return cat.categories(type).map(function (c) {
    return {
      key: 'g:' + c.id, label: c.name,
      countOf: function () { return cat.count(type, c.id); },
      peek: function () { return cat.peek(type, c.id); },
      load: function () { return cat.items(type, c.id); },
    };
  });
}

/** « Toutes les chaînes / tous les films » : seulement pour les petits catalogues. */
function allCat(type, label) {
  var cat = App.catalog, t = cat.total(type);
  if (!t.complete || t.count > SMALL_CATALOG || t.categories < 2) return null;
  var ids = cat.categories(type).map(function (c) { return c.id; }), items = null;
  return {
    key: 'all', label: label, count: t.count,
    peek: function () { return items; },
    load: function () {
      return Promise.all(ids.map(function (id) { return cat.items(type, id); })).then(function (lists) {
        items = [].concat.apply([], lists);
        return items;
      });
    },
  };
}

function liveCategories() {
  var out = [];
  if (App.favItems('live').length) out.push(dynamicCat('fav', '★ Favoris', function () { return App.favItems('live'); }));
  if (App.settings.recents.length) out.push(dynamicCat('recent', 'Récentes', App.recentItems));
  var all = allCat('live', 'Toutes les chaînes');
  if (all) out.push(all);
  return out.concat(typeCats('live'));
}

/**
 * Affiche une catégorie dans une liste ou une grille : tout de suite si elle est en mémoire,
 * sinon « Chargement… » puis le contenu (cache de la TV ou serveur). Le chargement attend un
 * court instant, pour ne pas charger chaque catégorie survolée en descendant la liste.
 */
function CategoryView(zone, emptyText, onItems) {
  this.zone = zone;
  this.emptyText = emptyText;
  this.onItems = onItems;
  this.token = 0;
  this.timer = null;
  this.items = [];
}
CategoryView.prototype.show = function (desc) {
  var self = this, tok = ++this.token;
  clearTimeout(this.timer);
  var items = desc.peek();
  if (items) { this.set(items); return; }
  this.items = [];
  this.zone.o.empty = 'Chargement…';
  this.zone.setItems([], 0);
  this.onItems(null);
  this.timer = setTimeout(function () {
    desc.load().then(function (list) {
      if (tok === self.token) self.set(list);
    }).catch(function (e) {
      if (tok !== self.token) return;
      self.zone.o.empty = 'Impossible de charger cette catégorie : ' + esc((e && e.message) || 'erreur');
      self.zone.setItems([], 0);
      self.onItems([], e);
    });
  }, 180);
};
CategoryView.prototype.set = function (items) {
  this.items = items;
  this.zone.o.empty = this.emptyText;
  this.zone.setItems(items, 0);
  this.onItems(items);
};

function infoPanel(ch, now) {
  if (!ch) return '';
  var html = artwork(ch.logo, ch.name, 'big-logo') +
    '<h2>' + esc(ch.name) + '</h2><p class="sub">' + (ch.number ? 'N° ' + ch.number + ' · ' : '') + esc(ch.group) + '</p>';
  var up = App.progUpcoming(ch, 5, now, true);
  if (!up.length) {
    var why = App.epgState.loading ? 'Chargement du guide TV…' :
      App.guide.loading(ch) || (App.isXtream() && ch.xtId && App.shortEpg[ch.url] && App.shortEpg[ch.url].pending) ? 'Chargement du programme…' :
      App.epgState.error && !App.isXtream() ? App.epgState.error :
      !App.epgState.url ? 'Aucun guide TV pour cette playlist' : 'Pas de guide TV pour cette chaîne';
    return html + '<p class="faint">' + esc(why) + '</p>';
  }
  var first = up[0];
  var onNow = now >= first[0] && now < first[1];
  html += '<div class="label">' + (onNow ? 'EN CE MOMENT' : 'À SUIVRE') + '</div>' +
    '<div class="prog-title">' + esc(first[2]) + '</div>' +
    '<p class="sub">' + fmtTime(first[0]) + ' – ' + fmtTime(first[1]) + '</p>' +
    (onNow ? progressBar(EPG.progress(first, now)) : '') +
    (first[3] ? '<p class="desc">' + esc(first[3]) + '</p>' : '');
  if (up.length > 1) {
    html += '<div class="label">ENSUITE</div>' + up.slice(1).map(function (p) {
      return '<div class="next"><span>' + fmtTime(p[0]) + '</span>' + esc(p[2]) + '</div>';
    }).join('');
  }
  return html;
}

/** Catégories à gauche + grille d'affiches (films, séries). */
function posterSection(cfg) {
  var el = document.createElement('div');
  el.className = 'section browse';
  el.innerHTML = '<div class="col-cats"><div class="list cats"></div></div>' +
    '<div class="col-main"><div class="head"><h1></h1><p></p></div><div class="grid"></div></div>';
  var cats = cfg.categories();
  var selected = Math.max(0, cats.map(function (c) { return c.key; }).indexOf(App[cfg.memoryKey]));
  var grid = new GridZone(el.querySelector('.grid'), {
    cellWidth: 226, cellHeight: 400,
    render: cfg.renderCell,
    onEnter: function (it) { App.open([it], 0); },
    onLong: function (it) { App.toggleFav(it); },
    empty: 'Rien ici pour l\'instant',
  });
  var view = new CategoryView(grid, 'Rien ici pour l\'instant', function (items, err) {
    el.querySelector('.head p').textContent = items === null ? 'Chargement…' : err ? '' :
      items.length + ' ' + (items.length > 1 ? cfg.unit : cfg.unit1) + ' · OK : ouvrir · OK maintenu : favori';
  });
  function show(i) {
    selected = i;
    var c = cats[i];
    App[cfg.memoryKey] = c.key;
    el.querySelector('.head h1').textContent = c.label;
    view.show(c);
  }
  var catZone = new ListZone(el.querySelector('.cats'), {
    rowHeight: 60,
    render: categoryRow,
    isSelected: function (c, i) { return i === selected; },
    onFocus: function (c, i) { if (i !== selected) show(i); catZone.render(); },
    onEnter: function () { App.focusZone(App.home, 'grid'); },
  });
  catZone.setItems(cats, selected);
  show(selected);
  return {
    el: el,
    zones: { cats: catZone, grid: grid },
    neighbors: { cats: { left: 'nav', right: 'grid' }, grid: { left: 'cats' } },
    entry: 'grid',
    refresh: function () { refreshDynamic(cats[selected], view); grid.refresh(); catZone.refresh(); },
    onShow: function () { setTimeout(function () { grid.refresh(); catZone.refresh(); }, 0); },
  };
}

var Sections = {
  welcome: function () {
    return messageSection('Bienvenue !',
      'Ajoute ton compte IPTV : l\'adresse de ta playlist M3U (par exemple http://serveur:port/get.php?username=…&password=…&type=m3u_plus).',
      [{ label: 'Ajouter une playlist', action: function () { App.push(new EditorScreen(null)); } }]);
  },

  loading: function () {
    return messageSection('Chargement de la playlist', App.load.progress || 'Patiente un instant…');
  },

  error: function () {
    var p = App.activePlaylist();
    return messageSection('Impossible de charger la playlist', App.load.error, [
      { label: 'Réessayer', action: App.refreshPlaylist },
      { label: 'Modifier la playlist', action: function () { App.push(new EditorScreen(p && p.id)); } },
    ]);
  },

  live: function () {
    var catalog = App.catalog;
    if (catalog.isEmpty('live')) return messageSection('Aucune chaîne', 'Cette playlist ne contient que des films ou des séries.');
    var el = document.createElement('div');
    el.className = 'section live';
    el.innerHTML = '<div class="col-cats"><div class="list cats"></div></div>' +
      '<div class="col-main"><div class="head"><h1></h1><p></p></div><div class="list chans"></div></div>' +
      '<div class="col-info"></div>';
    var cats = liveCategories();
    var selected = Math.max(0, cats.map(function (x) { return x.key; }).indexOf(App.liveCat));
    var info = el.querySelector('.col-info');
    var now = Date.now();
    var chans = new ListZone(el.querySelector('.chans'), {
      rowHeight: 92,
      render: function (ch) { return channelRow(ch, now); },
      onFocus: function (ch) { info.innerHTML = infoPanel(ch, now); },
      onEnter: function (ch, i) { App.liveCat = cats[selected].key; App.open(view.items, i); },
      onLong: function (ch) { App.toggleFav(ch); },
      empty: 'Aucune chaîne',
    });
    var view = new CategoryView(chans, 'Aucune chaîne', function (items, err) {
      el.querySelector('.head p').textContent = items === null ? 'Chargement…' : err ? '' :
        items.length + ' chaîne' + (items.length > 1 ? 's' : '') + ' · OK : regarder · OK maintenu : favori';
      info.innerHTML = items && items.length ? infoPanel(items[0], now) : '';
    });
    function show(i) {
      selected = i;
      var cat = cats[i];
      App.liveCat = cat.key;
      el.querySelector('.head h1').textContent = cat.label;
      view.show(cat);
    }
    var catZone = new ListZone(el.querySelector('.cats'), {
      rowHeight: 60,
      render: categoryRow,
      isSelected: function (x, i) { return i === selected; },
      onFocus: function (x, i) { if (i !== selected) show(i); catZone.render(); },
      onEnter: function () { App.focusZone(App.home, 'chans'); },
    });
    catZone.setItems(cats, selected);
    show(selected);
    return {
      el: el,
      zones: { cats: catZone, chans: chans },
      neighbors: { cats: { left: 'nav', right: 'chans' }, chans: { left: 'cats' } },
      entry: 'chans',
      refresh: function () {
        now = Date.now();
        refreshDynamic(cats[selected], view);
        chans.refresh();
        catZone.refresh();
        if (view.items.length) info.innerHTML = infoPanel(chans.current(), now);
      },
      onShow: function () { setTimeout(function () { chans.refresh(); catZone.refresh(); }, 0); },
    };
  },

  movies: function () {
    if (App.catalog.isEmpty('movie')) return messageSection('Aucun film', 'Cette playlist ne contient pas de films (VOD).');
    return posterSection({
      memoryKey: 'movieCat',
      unit: 'films', unit1: 'film',
      categories: function () {
        var out = [];
        if (App.favItems('movie').length) out.push(dynamicCat('fav', '★ Favoris', function () { return App.favItems('movie'); }));
        var all = allCat('movie', 'Tous les films');
        if (all) out.push(all);
        return out.concat(typeCats('movie'));
      },
      renderCell: function (m) { return posterCell(m.name, m.logo, App.isFav(m), App.positions.progress(m)); },
    });
  },

  series: function () {
    if (App.catalog.isEmpty('series')) return messageSection('Aucune série', 'Cette playlist ne contient pas de séries.');
    return posterSection({
      memoryKey: 'seriesCat',
      unit: 'séries', unit1: 'série',
      categories: function () {
        var out = [];
        if (App.favItems('series').length) out.push(dynamicCat('fav', '★ Favoris', function () { return App.favItems('series'); }));
        var all = allCat('series', 'Toutes les séries');
        if (all) out.push(all);
        return out.concat(typeCats('series'));
      },
      renderCell: function (s) { return posterCell(s.name, s.poster, App.isFav(s), 0, seasonsLabel(s)); },
    });
  },

  favorites: function () {
    var el = document.createElement('div');
    el.className = 'section single';
    el.innerHTML = '<div class="head"><h1>Favoris</h1><p>OK maintenu : retirer des favoris</p></div><div class="list favs"></div>';
    var now = Date.now();
    function items() {
      var live = App.favItems('live');
      var movies = App.favItems('movie');
      var shows = App.favItems('series');
      var out = [];
      if (live.length) out.push({ header: 'Chaînes' });
      live.forEach(function (x, i) { out.push({ kind: 'live', ch: x, list: live, i: i }); });
      if (movies.length) out.push({ header: 'Films' });
      movies.forEach(function (x) { out.push({ kind: 'movie', ch: x }); });
      if (shows.length) out.push({ header: 'Séries' });
      shows.forEach(function (x) { out.push({ kind: 'series', s: x }); });
      return out;
    }
    var zone = new ListZone(el.querySelector('.favs'), {
      rowHeight: 92,
      skip: function (it) { return !!it.header; },
      empty: 'Aucun favori. Maintiens OK sur une chaîne, un film ou une série pour l\'ajouter ici.',
      render: function (it) {
        if (it.header) return '<div class="section-title">' + esc(it.header) + '</div>';
        if (it.kind === 'live') return channelRow(it.ch, now);
        if (it.kind === 'movie') return mediaRow(it.ch.name, it.ch.logo, 'Film' + (it.ch.group ? ' · ' + it.ch.group : ''));
        return mediaRow(it.s.name, it.s.poster, 'Série · ' + seasonsLabel(it.s));
      },
      onEnter: function (it) {
        if (it.kind === 'live') App.open(it.list, it.i);
        else if (it.kind === 'movie') App.open([it.ch], 0);
        else if (it.kind === 'series') App.open([it.s], 0);
      },
      onLong: function (it) {
        if (it.kind === 'series') App.toggleFav(it.s);
        else if (it.ch) App.toggleFav(it.ch);
      },
    });
    zone.setItems(items());
    return {
      el: el,
      zones: { favs: zone },
      neighbors: { favs: { left: 'nav' } },
      entry: 'favs',
      refresh: function () { now = Date.now(); zone.refresh(); },
    };
  },

  search: function () {
    var el = document.createElement('div');
    el.className = 'section single';
    el.innerHTML = '<div class="head"><h1>Rechercher</h1><p>Chaînes, films et séries</p></div><div class="list results"></div>';
    var head = el.querySelector('.head p');
    var query = App.searchQuery || '';
    var now = Date.now();
    var token = 0;
    var LIMIT = 150;
    var zone = new ListZone(el.querySelector('.results'), {
      rowHeight: 92,
      skip: function (it) { return !!it.header; },
      render: function (it) {
        if (it.field) return '<div class="search-field">🔍 ' + (query ? esc(query) : '<span class="faint">Chaîne, film ou série… (OK pour saisir)</span>') + '</div>';
        if (it.header) return '<div class="section-title">' + esc(it.header) + '</div>';
        if (it.kind === 'live') return channelRow(it.ch, now);
        if (it.kind === 'movie') return mediaRow(it.ch.name, it.ch.logo, 'Film · ' + it.ch.group);
        return mediaRow(it.s.name, it.s.poster, 'Série · ' + it.s.group);
      },
      onEnter: function (it) {
        if (it.field) {
          Modal.prompt('Rechercher', query, function (v) { query = App.searchQuery = v; run(); });
        } else if (it.kind === 'live') App.open(it.list, it.i);
        else if (it.kind === 'movie') App.open([it.ch], 0);
        else if (it.kind === 'series') App.open([it.s], 0);
      },
      onLong: function (it) {
        if (it.kind === 'series') App.toggleFav(it.s);
        else if (it.ch) App.toggleFav(it.ch);
      },
    });
    /*
     * La recherche parcourt les catégories une par une dans le cache de la TV (et demande au
     * serveur celles qui n'y sont pas encore) : seules les correspondances restent en mémoire.
     */
    function run() {
      var tok = ++token;
      var q = query.trim().toLowerCase();
      var cat = App.catalog;
      if (q.length < 2 || !cat) {
        head.textContent = 'Chaînes, films et séries';
        zone.setItems([{ field: true }], 0);
        return;
      }
      var res = {};
      CATALOG_TYPES.forEach(function (t) { res[t] = { pre: [], other: [] }; });
      function render(done) {
        var out = [{ field: true }], built = {}, any = false;
        CATALOG_TYPES.forEach(function (t) {
          var hits = res[t].pre.concat(res[t].other).slice(0, LIMIT);
          built[t] = hits.map(function (h) { return cat.build(t, h[1], [h[0]])[0]; });
          if (hits.length) any = true;
        });
        if (!any) out.push({ header: done ? 'Aucun résultat pour « ' + query + ' »' : 'Recherche…' });
        var live = built.live;
        if (live.length) out.push({ header: 'Chaînes (' + live.length + ')' });
        live.forEach(function (x, i) { out.push({ kind: 'live', ch: x, list: live, i: i }); });
        if (built.movie.length) out.push({ header: 'Films (' + built.movie.length + ')' });
        built.movie.forEach(function (x) { out.push({ kind: 'movie', ch: x }); });
        if (built.series.length) out.push({ header: 'Séries (' + built.series.length + ')' });
        built.series.forEach(function (x) { out.push({ kind: 'series', s: x }); });
        zone.setItems(out, Math.min(zone.index || 0, out.length - 1));
      }
      head.textContent = 'Recherche…';
      render(false);
      var lastRender = Date.now();
      cat.scan(CATALOG_TYPES, function (t, catId, row) {
        var p = String(row[0]).toLowerCase().indexOf(q);
        if (p < 0) return;
        var bucket = p === 0 ? res[t].pre : res[t].other;
        if (bucket.length < LIMIT) bucket.push([row, catId]);
      }, {
        network: true,
        cancelled: function () { return tok !== token || App.catalog !== cat; },
        onProgress: function (d, total) {
          if (tok !== token) return;
          head.textContent = 'Recherche… ' + d + '/' + total + ' catégories';
          if (Date.now() - lastRender > 1000) { lastRender = Date.now(); render(false); }
        },
      }).then(function () {
        if (tok !== token) return;
        head.textContent = 'Chaînes, films et séries';
        render(true);
      });
    }
    run();
    return {
      el: el,
      zones: { results: zone },
      neighbors: { results: { left: 'nav' } },
      entry: 'results',
      refresh: function () { now = Date.now(); zone.refresh(); },
      destroy: function () { token++; },
    };
  },

  settings: function () {
    var el = document.createElement('div');
    el.className = 'section single';
    el.innerHTML = '<div class="head"><h1>Paramètres</h1><p>OK pour changer · OK maintenu sur une playlist : plus d\'options</p></div><div class="list settings"></div>';
    var zone = new ListZone(el.querySelector('.settings'), {
      rowHeight: 84,
      skip: function (it) { return !!it.header; },
      render: function (it) {
        if (it.header) return '<div class="section-title">' + esc(it.header) + '</div>';
        return '<div class="setting' + (it.highlight ? ' highlight' : '') + '"><div class="txt"><div class="t1">' + esc(it.title) + '</div>' +
          (it.sub ? '<div class="t2">' + esc(it.sub) + '</div>' : '') + '</div>' +
          (it.value ? '<div class="value">' + esc(it.value) + '</div>' : '') + '</div>';
      },
      onEnter: function (it) { if (it.action) it.action(); },
      onLong: function (it) { if (it.long) it.long(); },
    });
    function entries() {
      var s = App.settings, p = App.activePlaylist(), c = App.catalog && App.catalog.index ? App.catalog : null;
      var out = [{ header: 'Playlists' }];
      s.playlists.forEach(function (pl) {
        var active = p && pl.id === p.id;
        out.push({
          title: pl.name, sub: (pl.kind === 'xtream' ? 'Xtream · ' + hostOf(pl.host) : hostOf(pl.url)) + (active ? ' · OK : modifier' : ' · OK : utiliser cette playlist'),
          value: active ? '✓ Active' : '', highlight: active,
          action: function () { if (active) App.push(new EditorScreen(pl.id)); else App.setActive(pl.id); },
          long: function () {
            Modal.menu(pl.name, [
              { label: 'Utiliser cette playlist', action: function () { App.setActive(pl.id); } },
              { label: 'Modifier', action: function () { App.push(new EditorScreen(pl.id)); } },
              { label: 'Supprimer', action: function () { App.confirmDelete(pl); } },
            ], pl.kind === 'xtream' ? hostOf(pl.host) : hostOf(pl.url));
          },
        });
      });
      out.push({ title: 'Ajouter une playlist', sub: 'Compte Xtream (serveur, identifiant, mot de passe) ou lien M3U', value: '›', action: function () { App.push(new EditorScreen(null)); } });
      if (p) {
        out.push({ header: 'Contenu' });
        out.push({
          title: App.load.loading ? (App.load.progress || 'Mise à jour…') : 'Actualiser la playlist',
          sub: (c ? 'Mise à jour ' + ago(c.index.updated) + ' · ' + App.countsLabel() : 'Pas encore chargée') +
            (App.load.error ? ' · ⚠ ' + App.load.error : ''),
          action: App.refreshPlaylist,
        });
        if (c && c.index.account) {
          var a = c.index.account;
          out.push({
            title: 'Abonnement Xtream',
            sub: (a.expires ? 'Expire le ' + new Date(a.expires).toLocaleDateString('fr-FR') : 'Sans date d\'expiration') +
              (a.maxConnections ? ' · ' + (a.activeConnections || 0) + '/' + a.maxConnections + ' connexion(s)' : ''),
          });
        }
        var em = Store.get('epgmeta:' + p.id, {});
        out.push({
          title: App.epgState.loading ? 'Guide TV : chargement…' : 'Actualiser le guide TV',
          sub: App.epgDeferred ? 'En attente de la liste des chaînes (programme demandé chaîne par chaîne en attendant)' :
            !App.epgState.url ? 'Aucun guide trouvé : ajoute une adresse XMLTV dans la playlist' :
            App.epgState.error ? (App.isXtream() ? 'Guide complet indisponible : programme demandé chaîne par chaîne' : '⚠ ' + App.epgState.error) : 'Mis à jour ' + ago(em.updated) + ' · ' + App.guide.count + ' chaînes avec programme',
          action: function () { if (App.catalog) App.loadEpg(p, true); zone.refresh(); },
        });
      }
      out.push({ header: 'Lecture' });
      out.push({ title: 'Format de l\'image', value: ASPECTS[s.aspect], action: function () {
        var keys = Object.keys(ASPECTS);
        s.aspect = keys[(keys.indexOf(s.aspect) + 1) % keys.length];
        App.save(); Player.setAspect(s.aspect); rebuild();
      } });
      out.push({ title: 'Identifiant du lecteur (User-Agent)', sub: 'À changer si des chaînes refusent de se lancer', value: s.ua, action: function () {
        var keys = Object.keys(USER_AGENTS);
        s.ua = keys[(keys.indexOf(s.ua) + 1) % keys.length];
        App.save(); rebuild();
      } });
      out.push({ title: 'Au démarrage, reprendre la dernière chaîne', value: s.resumeLast ? 'Oui' : 'Non', action: function () {
        s.resumeLast = !s.resumeLast; App.save(); rebuild();
      } });
      out.push({ title: 'En cas de panne, proposer le flux suivant', sub: 'Avec plusieurs playlists : bascule automatique au bout de 10 s si personne ne répond',
        value: s.failover === false ? 'Non' : 'Oui', action: function () { s.failover = s.failover === false; App.save(); rebuild(); } });
      out.push({ title: 'Effacer les chaînes récentes', action: function () {
        s.recents = []; s.lastChannel = null; App.save(); App.invalidate(['live']); toast('Historique effacé');
      } });
      out.push({ header: 'Mise à jour' });
      var u = App.update, av = window.APP_VERSION || { name: 'dev' }, v = av.name;
      var pkg = window.PACKAGE_VERSION ? PACKAGE_VERSION.name : 'dev';
      var origin = av.ota ? 'mise à jour à distance' + (av.installed ? ' du ' + new Date(av.installed).toLocaleDateString('fr-FR') : '') : 'version installée';
      var upd = { title: 'Rechercher une mise à jour', sub: 'Version ' + v + ' (' + origin + ')', action: function () { App.checkUpdate(false, true); } };
      if (u.status === 'checking') upd = { title: 'Recherche d\'une mise à jour…', sub: 'Version ' + v };
      else if (u.status === 'installing') upd = { title: 'Installation de la version ' + u.latest.name + '…', sub: 'L\'appli va redémarrer', highlight: true };
      else if (u.status === 'uptodate') upd.sub = 'Tu as la dernière version (' + v + ', ' + origin + ')';
      else if (u.status === 'error') upd.sub = u.message;
      else if (u.status === 'available') upd = {
        title: 'Installer la version ' + u.latest.name, highlight: true,
        sub: 'Version actuelle : ' + v + ' · l\'appli redémarre, tes réglages sont conservés',
        action: function () { App.installUpdate(u.latest); },
      };
      out.splice(out.length, 0, { title: 'Version de l\'application', value: v, sub: av.ota ? 'Mise à jour à distance · paquet installé : ' + pkg : 'Paquet installé' });
      out.push(upd);
      if (av.ota) {
        out.push({ title: 'Revenir à la version installée (' + pkg + ')', sub: 'Si une mise à jour pose problème', action: function () {
          Modal.menu('Revenir à la version ' + pkg + ' ?', [
            { label: 'Revenir à la version installée', action: App.resetToPackage },
            { label: 'Annuler', action: function () { } },
          ]);
        } });
      }
      out.push({ header: 'Configuration à distance' });
      var rc = App.remoteConfig, rcUrl = App.remoteConfigUrl();
      out.push({
        title: 'Fichier de configuration', value: rcUrl ? hostOf(rcUrl).replace('/…', '') : 'Non configuré',
        sub: rcUrl ? 'Lien et identifiants IPTV modifiables à distance' : 'Adresse d\'un fichier JSON (Gist secret, ton serveur…) — voir README',
        action: function () {
          Modal.prompt('Adresse du fichier de configuration', s.remoteConfigUrl || window.REMOTE_CONFIG_URL || '', function (val) {
            s.remoteConfigUrl = val; App.save(); rebuild();
            if (val) App.checkRemoteConfig(true, true);
          }, 'Laisse vide pour utiliser celle donnée à l\'installation.');
        },
      });
      if (rcUrl) {
        out.push({
          title: rc.status === 'checking' ? 'Vérification…' : rc.status === 'available' ? 'Appliquer la nouvelle configuration' : 'Vérifier la configuration maintenant',
          highlight: rc.status === 'available',
          sub: rc.status === 'error' ? '⚠ ' + rc.message :
            rc.status === 'uptodate' ? 'À jour (vérifié ' + ago(rc.checked) + ')' :
            rc.status === 'available' ? 'Changements : ' + (rc.changes || []).join(' · ') : 'Vérifiée à chaque démarrage',
          action: function () { App.checkRemoteConfig(true, true); },
        });
      }
      out.push({ header: 'À propos' });
      out.push({ title: 'IPTV pour TV Samsung', sub: 'github.com/' + GITHUB_REPO, value: v + (Player.isNative() ? '' : ' · navigateur') });
      return out;
    }
    function rebuild() { var i = zone.index; zone.setItems(entries(), i); if (zone.active) zone.render(); }
    zone.setItems(entries());
    return {
      el: el,
      zones: { settings: zone },
      neighbors: { settings: { left: 'nav' } },
      entry: 'settings',
      refresh: rebuild,
      onShow: function () { rebuild(); },
    };
  },
};

function mediaRow(title, image, sub) {
  return '<div class="ch media">' + artwork(image, title, 'thumb') +
    '<div class="txt"><div class="t1">' + esc(title) + '</div><div class="t2">' + esc(sub) + '</div></div></div>';
}

App.setActive = function (id) {
  App.settings.activeId = id;
  App.save();
  App.autoResumeDone = true;
  App.loadActive();
};

App.confirmDelete = function (pl) {
  Modal.menu('Supprimer « ' + pl.name + ' » ?', [
    { label: 'Annuler', action: function () { } },
    { label: 'Supprimer', action: function () { App.deletePlaylist(pl.id); } },
  ], 'La playlist et son guide TV seront retirés de la TV.');
};

App.deletePlaylist = function (id) {
  var s = App.settings;
  s.playlists = s.playlists.filter(function (p) { return p.id !== id; });
  if (s.activeId === id) s.activeId = s.playlists.length ? s.playlists[0].id : null;
  App.save();
  App.dropCaches(id);
  App.loadActive();
};

App.savePlaylist = function (id, data) {
  var s = App.settings;
  var existing = s.playlists.filter(function (p) { return p.id === id; })[0];
  var p = {
    id: id || uid(),
    name: data.name || 'Ma playlist',
    kind: data.kind === 'xtream' ? 'xtream' : 'm3u',
    url: (data.url || '').trim(),
    host: (data.host || '').trim(),
    username: (data.username || '').trim(),
    password: (data.password || '').trim(),
    epgUrl: (data.epg || '').trim(),
  };
  if (existing) {
    var changed = ['kind', 'url', 'host', 'username', 'password'].some(function (k) { return (existing[k] || '') !== p[k]; });
    if (changed) App.dropCaches(p.id);
    else if ((existing.epgUrl || '') !== p.epgUrl) DB.delPrefix('epg:' + p.id + ':');
    s.playlists = s.playlists.map(function (x) { return x.id === p.id ? p : x; });
  } else {
    s.playlists.push(p);
  }
  s.activeId = p.id;
  App.save();
  App.autoResumeDone = true;
  App.section = 'live';
  App.loadActive();
};

/* ================================================================== Écran : édition de playlist */

function EditorScreen(id) {
  var existing = App.settings.playlists.filter(function (p) { return p.id === id; })[0] || {};
  var data = {
    name: existing.name || '', kind: existing.kind || 'xtream', url: existing.url || '',
    host: existing.host || '', username: existing.username || '', password: existing.password || '', epg: existing.epgUrl || '',
  };
  if (!existing.id) data.kind = 'xtream';
  else if (!existing.kind) {
    // Ancienne playlist (lien) : si c'est un lien get.php, on affiche le compte Xtream correspondant.
    var acc = Xtream.fromPlaylist(existing);
    if (acc) { data.kind = 'xtream'; data.host = acc.host; data.username = acc.user; data.password = acc.pass; }
    else data.kind = 'm3u';
  }
  var el = document.createElement('div');
  el.className = 'screen editor';
  el.innerHTML = '<h1>' + (existing.id ? 'Modifier la playlist' : 'Nouvelle playlist') + '</h1>' +
    '<p class="sub">Astuce : avec l\'appli SmartThings sur ton téléphone (télécommande → clavier), tu peux taper ou coller le texte.</p>' +
    '<div class="list fields"></div>';
  this.el = el;
  function valid() {
    return data.kind === 'xtream' ? !!(data.host && data.username && data.password) : /^https?:\/\//i.test(data.url);
  }
  function ask(title, key, hint) {
    Modal.prompt(title, data[key], function (v) { data[key] = v; zone.setItems(rows(), zone.index); zone.render(); }, hint);
  }
  function rows() {
    var out = [
      { title: 'Nom', value: data.name || 'Ma playlist', action: function () { ask('Nom de la playlist', 'name'); } },
      { title: 'Type', value: data.kind === 'xtream' ? 'Compte Xtream' : 'Lien M3U',
        sub: data.kind === 'xtream' ? 'Serveur + identifiant + mot de passe (le plus fiable)' : 'Adresse d\'un fichier M3U',
        action: function () { data.kind = data.kind === 'xtream' ? 'm3u' : 'xtream'; zone.setItems(rows(), zone.index); zone.render(); } },
    ];
    if (data.kind === 'xtream') {
      out.push({ title: 'Serveur', sub: data.host || 'http://serveur.com:8080', highlight: !data.host,
        action: function () { ask('Adresse du serveur', 'host', 'Avec http:// et le port s\'il y en a un, ex. http://serveur.com:8080'); } });
      out.push({ title: 'Identifiant', value: data.username || '—', highlight: !data.username, action: function () { ask('Identifiant', 'username'); } });
      out.push({ title: 'Mot de passe', value: data.password ? '•'.repeat(Math.min(12, data.password.length)) : '—', highlight: !data.password,
        action: function () { ask('Mot de passe', 'password'); } });
    } else {
      out.push({ title: 'Adresse de la playlist M3U', sub: data.url || 'http://serveur:port/get.php?username=…&password=…&type=m3u_plus', highlight: !valid(),
        action: function () { ask('Adresse de la playlist M3U', 'url', 'Un lien get.php est automatiquement utilisé comme compte Xtream.'); } });
    }
    out.push({ title: 'Guide TV (XMLTV) — facultatif', sub: data.epg || 'Automatique', action: function () { ask('Adresse du guide TV (XMLTV)', 'epg', 'Laisse vide pour le guide automatique.'); } });
    out.push({ title: '✓ Enregistrer', button: true, action: function () {
      if (!valid()) {
        toast(data.kind === 'xtream' ? 'Renseigne le serveur, l\'identifiant et le mot de passe' : 'L\'adresse doit commencer par http:// ou https://');
        return;
      }
      if (data.kind === 'xtream' && !/^https?:\/\//i.test(data.host)) data.host = 'http://' + data.host;
      App.pop();
      App.savePlaylist(existing.id || null, data);
    } });
    if (existing.id) out.push({ title: 'Supprimer cette playlist', button: true, action: function () { App.pop(); App.confirmDelete(existing); } });
    out.push({ title: 'Annuler', button: true, action: function () { App.pop(); } });
    return out;
  }
  var zone = new ListZone(el.querySelector('.fields'), {
    rowHeight: 88,
    render: function (it) {
      return '<div class="setting' + (it.highlight ? ' highlight' : '') + (it.button ? ' as-button' : '') + '"><div class="txt"><div class="t1">' + esc(it.title) + '</div>' +
        (it.sub ? '<div class="t2">' + esc(it.sub) + '</div>' : '') + '</div>' + (it.value ? '<div class="value">' + esc(it.value) + '</div>' : '') + '</div>';
    },
    onEnter: function (it) { it.action(); },
  });
  zone.setItems(rows(), existing.id ? 0 : 2);
  this.zones = { fields: zone };
  this.neighbors = {};
  this.zone = 'fields';
  this.refresh = function () { zone.refresh(); };
}

/* ================================================================== Écran : détail d'une série */

function SeriesScreen(series) {
  var self = this;
  var el = document.createElement('div');
  el.className = 'screen series';
  el.innerHTML = '<div class="left">' + artwork(series.poster, series.name, 'series-cover') +
    '<h1>' + esc(series.name) + '</h1><p class="sub info"></p><p class="sub">' + esc(series.group) + '</p>' +
    '<div class="fav-row"></div><p class="plot"></p></div>' +
    '<div class="right"><div class="seasons"></div><div class="list eps"></div></div>';
  this.el = el;
  var season = 1;
  var eps = [];
  var fav = new RowZone(el.querySelector('.fav-row'), {
    render: function () { return App.isFav(series) ? '★ Retirer des favoris' : '☆ Ajouter aux favoris'; },
    onEnter: function () { App.toggleFav(series); fav.render(); },
  });
  fav.setItems([1]);
  var seasons = new RowZone(el.querySelector('.seasons'), {
    render: function (s) { return 'Saison ' + s; },
    isSelected: function (s) { return s === season; },
    onFocus: function (s) { if (s !== season) { season = s; showSeason(); } },
  });
  var list = new ListZone(el.querySelector('.eps'), {
    rowHeight: 84,
    empty: 'Chargement des épisodes…',
    render: function (e) {
      var title = e.name.replace(series.name, '')
        .replace(/^[\s._\-:|]*(S\d{1,2}[\s._\-]*E\d{1,4}|Saison\s*\d+[\s._\-,]*[ÉE]pisode\s*\d+)[\s._\-:|]*/i, '') || ('Épisode ' + e.episode);
      var p = App.positions.progress(e);
      return '<div class="episode"><span class="epnum">E' + pad2(e.episode) + '</span><div class="txt"><div class="t1">' + esc(title) + '</div>' +
        (p > 0 ? progressBar(p, 'mini') : '') + '</div>' + (p > 0 ? '<span class="pct">' + Math.round(p * 100) + ' %</span>' : '') + '</div>';
    },
    onEnter: function (e, i) { App.play(eps, i); },
  });
  function showSeason() {
    eps = series.episodes.filter(function (e) { return e.season === season; });
    list.setItems(eps, 0);
  }
  function init() {
    season = series.seasons[0] || 1;
    el.querySelector('.info').textContent = seasonsLabel(series);
    el.querySelector('.plot').textContent = series.plot || '';
    seasons.setItems(series.seasons.length > 1 ? series.seasons : [], 0);
    showSeason();
  }
  init();
  if (series.lazy && !series.lazy.loaded) {
    list.setItems([]);
    Xtream.loadEpisodes(App.catalog.acc, series).then(function () {
      init();
      if (!series.episodes.length) { list.o.empty = 'Aucun épisode disponible'; list.refresh(); }
      if (App.top() === self) App.focusZone(self, 'eps', true);
    }).catch(function (e) {
      list.o.empty = 'Impossible de charger les épisodes : ' + esc(e.message || '');
      list.refresh();
      App.focusZone(self, 'fav', true);
    });
  }
  this.zones = { fav: fav, seasons: seasons, eps: list };
  this.neighbors = {
    fav: { right: 'eps' },
    seasons: { down: 'eps', left: 'fav' },
    eps: { up: 'seasons', left: 'fav' },
  };
  this.zone = series.lazy && !series.lazy.loaded ? 'fav' : 'eps';
  this.refresh = function () { list.refresh(); fav.render(); };
  this.onShow = this.refresh;
}

/* ================================================================== Démarrage */

App.handleKey = (function () {
  var longTimer = null;
  var enterDown = false;
  function zoneOf(screen) { return screen.zones[screen.zone]; }

  return {
    down: function (e) {
      var code = e.keyCode;
      if (App.blocking) { e.preventDefault(); return; } // mise à jour en cours
      if (Modal.isOpen()) { e.preventDefault(); if (code !== Keys.ENTER || !e.repeat) Modal.key(code); return; }
      var screen = App.top();
      if (!screen) return;
      if (code === Keys.ENTER) {
        e.preventDefault();
        if (e.repeat || enterDown) return;
        enterDown = true;
        clearTimeout(longTimer);
        longTimer = setTimeout(function () {
          longTimer = null;
          if (screen.long) screen.long(); else { var z = zoneOf(screen); if (z) z.long(); }
        }, 650);
        return;
      }
      e.preventDefault();
      if (screen.key && screen.key(code)) return;
      if (Keys.isBack(code) || code === Keys.EXIT) { App.back(); return; }
      var zone = zoneOf(screen);
      if (!zone) return;
      var r = zone.key(code);
      if (typeof r === 'string') {
        var nb = screen.neighbors[screen.zone] && screen.neighbors[screen.zone][r];
        if (nb) App.focusZone(screen, nb);
      }
    },
    up: function (e) {
      if (App.blocking || e.keyCode !== Keys.ENTER) return;
      enterDown = false;
      if (!longTimer) return; // appui long déjà traité
      clearTimeout(longTimer);
      longTimer = null;
      if (Modal.isOpen()) return;
      var screen = App.top();
      if (!screen) return;
      if (screen.enter) screen.enter(); else { var z = zoneOf(screen); if (z) z.enter(); }
    },
  };
})();

App.start = function () {
  registerKeys();
  if (Player.isNative()) {
    // Sur la TV : le lecteur <video> de secours ne sert à rien et masquerait la vidéo AVPlay.
    document.documentElement.classList.add('native');
    var v = document.getElementById('html5-video');
    if (v) v.remove();
  }
  App.settings = Object.assign(App.defaults(), Store.get('settings', {}));
  // Playlist fournie par le script d'installation : utilisée tant qu'aucune n'est configurée.
  var d = window.DEFAULT_PLAYLIST;
  if (d && d.url && !App.settings.playlists.length) {
    App.settings.playlists.push({ id: 'default', name: d.name || 'Mon IPTV', kind: 'm3u', url: d.url, host: '', username: '', password: '', epgUrl: d.epg || '' });
    App.settings.activeId = 'default';
    App.save();
  }
  App.migrateSnaps();
  // Anciens caches (catalogue complet en un seul bloc) : libérés.
  App.settings.playlists.forEach(function (p) { DB.del('pl:' + p.id); DB.del('xt:' + p.id); DB.del('epg:' + p.id); });
  document.addEventListener('keydown', App.handleKey.down);
  document.addEventListener('keyup', App.handleKey.up);
  App.buildHome();
  App.loadActive();
  // Programmes en cours : rafraîchis chaque minute.
  setInterval(App.refreshVisible, 60000);
  // Démarrage réussi : le lanceur garde cette version.
  setTimeout(function () { if (window.TVIPTV_LOADER) TVIPTV_LOADER.markOk(); }, 3000);
  // Configuration à distance et mise à jour de l'appli, proposées au démarrage.
  setTimeout(function () { if (App.startupChecks) App.startupChecks(); else App.settleStartup(); }, 300);
  setTimeout(App.settleStartup, 20000); // au cas où la vérification ne répondrait jamais
};

// Sans le lanceur (anciens paquets, tests), l'appli démarre d'elle-même.
if (!window.TVIPTV_LOADER) window.addEventListener('load', App.start);
