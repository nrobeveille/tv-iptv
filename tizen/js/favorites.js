/*
 * Favoris, chaînes récentes et dernière chaîne.
 *
 * Chacun est un « instantané » : clé stable basée sur le nom (voir mediaKey), nom, logo,
 * catégorie, et de quoi relancer le flux (identifiant Xtream ou adresse M3U). Ils s'affichent
 * et se lancent donc sans charger tout le catalogue.
 *
 * Sur un autre flux (changement de fournisseur, bascule de secours), l'instantané est
 * recherché par son nom : d'abord dans la catégorie du même nom, puis dans tout le catalogue ;
 * si le nom exact n'existe pas, la chaîne au nom le plus proche est retenue (Levenshtein, avec
 * les mêmes garde-fous qu'avant : mêmes numéros, un seul candidat le plus proche).
 */
'use strict';

App.snapLabel = function (s) { return s.n || String(s.k || '').replace(/^(live|movie|series):/, ''); };

/** Instantané d'une chaîne, d'un film ou d'une série. */
App.snapshot = function (it) {
  if (it.snap) return it.snap;
  var isSeries = !!it.episodes;
  var s = {
    k: mediaKey(it), t: isSeries ? 'series' : (it.type || 'live'), n: it.name,
    l: (isSeries ? it.poster : it.logo) || null, g: it.group || '', p: it.pid || (App.catalog && App.catalog.pid) || null,
  };
  if (it.catId != null) s.c = it.catId;
  if (it.number) s.num = it.number;
  if (it.tvgId) s.ti = it.tvgId;
  if (isSeries) { if (it.lazy) s.x = it.lazy.seriesId; }
  else if (it.xtId != null) { s.x = it.xtId; if (it.ext) s.e = it.ext; }
  else if (it.url) s.u = it.url;
  if (it.ua) s.ua = it.ua;
  if (it.ref) s.ref = it.ref;
  return s;
};

/**
 * Élément jouable à partir d'un instantané du flux actuel ; sinon un « brouillon » (stub)
 * affichable, résolu au moment de l'ouvrir.
 */
App.itemFromSnap = function (s) {
  var cat = App.catalog;
  if (cat && cat.index && s.p === cat.pid && s.n) {
    if (s.t === 'live' || s.t === 'movie') {
      var url = s.x != null && cat.kind === 'xtream'
        ? (s.t === 'live' ? Xtream.liveUrl(cat.acc, s.x) : Xtream.movieUrl(cat.acc, s.x, s.e))
        : s.u;
      if (url) {
        return { type: s.t, name: s.n, logo: s.l, url: url, xtId: s.x, ext: s.e, number: s.num || 0, tvgId: s.ti, tvgName: s.n,
          ua: s.ua, ref: s.ref, group: s.g, catId: s.c, pid: s.p };
      }
    } else if (s.t === 'series' && s.x != null && cat.kind === 'xtream') {
      return { key: 'xseries:' + s.x, name: s.n, poster: s.l, group: s.g, catId: s.c, pid: s.p, episodes: [], seasons: [], lazy: { seriesId: s.x } };
    }
  }
  var stub = { stub: true, snap: s, name: App.snapLabel(s), logo: s.l, poster: s.l, group: s.g, number: s.num || 0, tvgId: s.ti };
  if (s.t === 'series') { stub.episodes = []; stub.seasons = []; } else stub.type = s.t;
  return stub;
};

/** Anciens réglages (clés seules) → instantanés. */
App.migrateSnaps = function () {
  var s = App.settings, changed = false;
  function conv(v) {
    if (!v || typeof v === 'object') return v;
    changed = true;
    var m = /^(live|movie|series):(.*)$/.exec(v);
    if (!m) return null; // très anciennes clés (adresses) : abandonnées
    var name = m[2];
    if (name.indexOf(':') >= 0) name = normName(name.slice(name.lastIndexOf(':') + 1));
    return { k: m[1] + ':' + name, t: m[1], n: null, l: null, g: '', p: null };
  }
  s.favorites = (s.favorites || []).map(conv).filter(Boolean);
  s.recents = (s.recents || []).map(conv).filter(function (x) { return x && x.t === 'live'; });
  s.lastChannel = conv(s.lastChannel) || null;
  if (changed) { App.dedupeSnaps(); App.save(); }
};

App.dedupeSnaps = function () {
  var s = App.settings;
  function uniq(list) {
    var seen = {};
    return list.filter(function (x) { if (seen[x.k]) return false; seen[x.k] = true; return true; });
  }
  s.favorites = uniq(s.favorites);
  s.recents = uniq(s.recents).slice(0, 30);
  App.favSet = null;
};

App.isFav = function (item) {
  if (!App.favSet) App.favSet = new Set(App.settings.favorites.map(function (f) { return f.k; }));
  return App.favSet.has(mediaKey(item));
};

App.toggleFav = function (item) {
  var key = mediaKey(item), label = item.name;
  var s = App.settings;
  if (App.isFav(item)) {
    s.favorites = s.favorites.filter(function (f) { return f.k !== key; });
    toast('« ' + label + ' » retiré des favoris');
  } else {
    s.favorites.push(App.snapshot(item));
    toast('« ' + label + ' » ajouté aux favoris');
  }
  App.favSet = null;
  App.save();
  App.rebuild(['favorites']);
};

App.addRecent = function (ch) {
  if (ch.type !== 'live') return;
  var snap = App.snapshot(ch);
  App.settings.recents = [snap].concat(App.settings.recents.filter(function (r) { return r.k !== snap.k; })).slice(0, 30);
  App.settings.lastChannel = snap;
  App.save();
};

/** Favoris d'un type, prêts à afficher (éléments jouables ou brouillons). */
App.favItems = function (type) {
  return App.settings.favorites.filter(function (f) { return f.t === type; }).map(App.itemFromSnap);
};
App.recentItems = function () { return App.settings.recents.map(App.itemFromSnap); };

/**
 * Retrouve des instantanés dans le catalogue actuel. Renvoie une promesse de la liste des
 * éléments (null pour ceux introuvables) ; les instantanés trouvés sont mis à jour pour que la
 * prochaine fois soit immédiate. opts : { network, announce, cancelled }.
 */
App.resolveSnaps = function (snaps, opts) {
  opts = opts || {};
  var cat = App.catalog;
  var out = snaps.map(function (s) { var it = App.itemFromSnap(s); return it.stub ? null : it; });
  if (!cat || !cat.index) return Promise.resolve(out);
  var todo = [];
  snaps.forEach(function (s, i) { if (!out[i]) todo.push(i); });
  if (!todo.length) return Promise.resolve(out);

  var wanted = {}, first = {};
  todo.forEach(function (i) {
    var s = snaps[i], t = s.t;
    var name = normName(App.snapLabel(s));
    var w = wanted[t] = wanted[t] || new Map();
    if (!w.has(name)) w.set(name, { name: name, max: fuzzyTolerance(name.length), digits: digitsOf(name), idx: [], exact: null, cand: null, best: null, tie: false });
    w.get(name).idx.push(i);
    var cid = s.g ? cat.findCategory(t, s.g) : null;
    first[t] = first[t] || [];
    if (cid != null && first[t].indexOf(cid) < 0) first[t].push(cid);
  });
  var missing = todo.length;
  var lists = {};
  Object.keys(wanted).forEach(function (t) { lists[t] = []; wanted[t].forEach(function (e) { lists[t].push(e); }); });

  return cat.scan(Object.keys(wanted), function (type, catId, row) {
    var n = normName(row[0]);
    var e = wanted[type].get(n);
    if (e) {
      if (!e.exact) { e.exact = { type: type, catId: catId, row: row }; missing -= e.idx.length; }
      return missing > 0;
    }
    var digits = null, list = lists[type];
    for (var j = 0; j < list.length; j++) {
      var w = list[j];
      if (w.exact || !w.max || Math.abs(n.length - w.name.length) > w.max) continue;
      if (digits === null) digits = digitsOf(n);
      if (digits !== w.digits) continue;
      var d = levenshtein(w.name, n, w.best == null ? w.max : Math.min(w.max, w.best));
      if (d > w.max) continue;
      if (w.best == null || d < w.best) { w.best = d; w.cand = { type: type, catId: catId, row: row, n: n }; w.tie = false; }
      else if (d === w.best && n !== w.cand.n) w.tie = true;
    }
  }, { network: !!opts.network, first: first, cancelled: opts.cancelled }).then(function () {
    var fuzzy = 0, changed = false;
    Object.keys(lists).forEach(function (t) {
      lists[t].forEach(function (w) {
        var hit = w.exact || (w.cand && !w.tie ? w.cand : null);
        if (!hit) return;
        if (!w.exact) fuzzy += w.idx.length;
        var item = cat.build(hit.type, hit.catId, [hit.row])[0];
        var fresh = App.snapshot(item);
        w.idx.forEach(function (i) {
          var s = snaps[i];
          Object.keys(s).forEach(function (k) { delete s[k]; });
          Object.keys(fresh).forEach(function (k) { s[k] = fresh[k]; });
          out[i] = item;
          changed = true;
        });
      });
    });
    if (changed) { App.dedupeSnaps(); App.save(); }
    if (fuzzy && opts.announce) toast(fuzzy + ' favori' + (fuzzy > 1 ? 's associés' : ' associé') + ' aux nouveaux noms de la playlist');
    return out;
  });
};

/** En arrière-plan : rattache au flux actuel les favoris et récents enregistrés sur un autre. */
App.reconcileSnaps = function () {
  var cat = App.catalog;
  if (!cat || !cat.index || App.reconciling) return Promise.resolve();
  var s = App.settings;
  var all = s.favorites.concat(s.recents, s.lastChannel ? [s.lastChannel] : []);
  var todo = all.filter(function (x) { return App.itemFromSnap(x).stub; });
  if (!todo.length) return Promise.resolve();
  App.reconciling = true;
  return App.resolveSnaps(todo, { network: false, announce: true, cancelled: function () { return App.catalog !== cat; } }).then(function (res) {
    App.reconciling = false;
    if (res.some(Boolean)) App.rebuild(['favorites']);
  }, function () { App.reconciling = false; });
};

/**
 * Ouvre l'élément index d'une liste (chaîne, film ou série), en retrouvant d'abord sur ce flux
 * ceux qui viennent d'un autre (brouillons).
 */
App.open = function (list, index) {
  var it = list[index];
  if (!it) return;
  var series = !!it.episodes;
  var targets = series ? [it] : list;
  var at = series ? 0 : index;
  function go(items) {
    var target = items[at];
    if (!target || target.stub) {
      var p = App.activePlaylist();
      toast('« ' + it.name + ' » est introuvable sur le flux « ' + (p ? p.name : '') + ' »');
      return;
    }
    if (series) { App.push(new SeriesScreen(target)); return; }
    var playable = items.filter(function (x) { return !x.stub; });
    App.play(playable, playable.indexOf(target));
  }
  var idx = [];
  targets.forEach(function (x, i) { if (x.stub) idx.push(i); });
  if (!idx.length) { go(targets); return; }
  var snaps = idx.map(function (i) { return targets[i].snap; });
  function apply(res) {
    var items = targets.slice();
    idx.forEach(function (i, k) { if (res[k]) items[i] = res[k]; });
    return items;
  }
  App.resolveSnaps(snaps, { network: false, announce: true }).then(function (res) {
    var items = apply(res);
    if (!items[at].stub || !App.catalog || App.catalog.fullyCached()) return go(items);
    // Pas trouvé dans le cache : on cherche aussi dans les catégories pas encore chargées.
    toast('Recherche de « ' + it.name + ' » sur ce flux…');
    return App.resolveSnaps([targets[at].snap], { network: true, announce: true }).then(function (r2) {
      if (r2[0]) items[at] = r2[0];
      go(items);
    });
  });
};
