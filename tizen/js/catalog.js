/*
 * Catalogue d'une playlist, chargé catégorie par catégorie.
 *
 * Avec des dizaines de milliers de chaînes, films et séries, tout garder en mémoire fait ramer
 * puis planter la TV. Ici :
 *  - au démarrage, seule la LISTE des catégories est chargée (quelques Ko) ;
 *  - le contenu d'une catégorie est lu à son ouverture : dans le cache de la TV (IndexedDB),
 *    sinon demandé au serveur (Xtream : &category_id=…) ;
 *  - seules les dernières catégories ouvertes restent en mémoire (environ 20 000 éléments) ;
 *  - en arrière-plan, quand rien n'est en lecture, le reste du catalogue est mis en cache petit
 *    à petit (pour la recherche et les favoris d'un autre flux).
 *
 * Dans le cache, chaque catégorie est une liste de lignes compactes (tableaux, voir xtream.js
 * et m3u.js) ; les objets complets (nom, adresse du flux…) ne sont créés qu'à l'affichage.
 */
'use strict';

var CATALOG_MEMORY_LIMIT = 20000;
var CATALOG_MAX_AGE = 24 * 3600000;
var CATALOG_TYPES = ['live', 'movie', 'series'];

function Catalog(p) {
  this.p = p;
  this.pid = p.id;
  this.acc = Xtream.fromPlaylist(p);
  this.kind = null; // 'xtream' ou 'm3u'
  this.index = null;
  this.names = null; // type → (id → nom)
  this.mem = new Map(); // 'type|id' → éléments (ordre = ancienneté)
  this.memCount = 0;
  this.pending = new Map();
  this.cached = new Set(); // 'type|id' présents dans le cache
  this.closed = false;
  this.onChange = null;
  this.prefetching = null;
}

/** Identité de la source : si le lien ou les identifiants changent, le cache est ignoré. */
Catalog.prototype.source = function () {
  var p = this.p;
  return [p.kind || '', p.url || '', p.host || '', p.username || '', p.password || ''].join('\n');
};

Catalog.prototype.prefix = function () { return 'cat:' + this.pid + ':'; };
Catalog.prototype.dbKey = function (type, id) { return this.prefix() + type + ':' + id; };
Catalog.prototype.close = function () { this.closed = true; this.mem.clear(); this.memCount = 0; };
Catalog.prototype.emit = function (what, a, b) { if (this.onChange && !this.closed) this.onChange(what, a, b); };

Catalog.prototype.setIndex = function (idx) {
  this.index = idx;
  this.kind = idx.kind;
  this.names = {};
  this.entries = {};
  var self = this;
  CATALOG_TYPES.forEach(function (t) {
    var m = self.names[t] = new Map(), e = self.entries[t] = new Map();
    (idx.cats[t] || []).forEach(function (c) { m.set(c[0], c[1]); e.set(c[0], c); });
  });
  if (this.acc) {
    var f = (idx.account && idx.account.formats) || [];
    this.acc.liveExt = !f.length || f.indexOf('ts') >= 0 ? 'ts' : 'm3u8';
  }
};

Catalog.prototype.saveIndex = function () {
  var self = this;
  clearTimeout(this.saveTimer);
  this.saveTimer = setTimeout(function () {
    if (!self.closed && self.index) DB.set(self.prefix() + 'index', self.index).catch(function () { });
  }, 1500);
};

/**
 * Ouverture : le cache s'il existe (instantané), sinon téléchargement de la liste des catégories
 * (Xtream) ou de la playlist M3U. Renvoie { cached, stale }.
 */
Catalog.prototype.open = function (onProgress) {
  var self = this;
  return DB.get(this.prefix() + 'index').then(function (idx) {
    if (idx && idx.v === 2 && idx.src === self.source()) {
      self.setIndex(idx);
      return DB.keys(self.prefix()).then(function (keys) {
        var pre = self.prefix().length;
        keys.forEach(function (k) {
          var rest = k.slice(pre), i = rest.indexOf(':');
          if (i > 0 && rest !== 'index') self.cached.add(rest.slice(0, i) + '|' + rest.slice(i + 1));
        });
        return { cached: true, stale: Date.now() - (idx.updated || 0) > CATALOG_MAX_AGE };
      });
    }
    return self.download(onProgress, true).then(function () { return { cached: false, stale: false }; });
  });
};

/** Téléchargement (ou actualisation). Avec fresh, le contenu déjà en cache est oublié. */
Catalog.prototype.download = function (onProgress, fresh) {
  var self = this, acc = this.acc;
  var job;
  if (acc) {
    job = this.downloadXtream(onProgress, fresh).catch(function (e) {
      // Lien get.php : si l'API refuse, on tente le fichier M3U.
      if (acc.explicit || !self.p.url) throw e;
      return self.downloadM3u(onProgress).catch(function () { throw e; });
    });
  } else {
    job = this.downloadM3u(onProgress);
  }
  return job.then(function () { self.emit('index'); });
};

Catalog.prototype.downloadXtream = function (onProgress, fresh) {
  var self = this, old = this.index && this.index.kind === 'xtream' ? this.index : null;
  return Xtream.index(this.acc, onProgress).then(function (r) {
    if (self.closed) return;
    var cats = {};
    var keep = new Set();
    CATALOG_TYPES.forEach(function (t) {
      var known = new Map();
      if (old && !fresh) (old.cats[t] || []).forEach(function (c) { known.set(c[0], c[2]); });
      cats[t] = r.cats[t].map(function (c) {
        var count = known.has(c[0]) ? known.get(c[0]) : null;
        if (count != null) keep.add(t + '|' + c[0]);
        return [c[0], c[1], count];
      });
    });
    if (!cats.live.length && !cats.movie.length && !cats.series.length) throw new Error('La playlist est vide');
    var idx = {
      v: 2, kind: 'xtream', src: self.source(), cats: cats, account: r.account, updated: Date.now(),
      headerEpg: Xtream.epgUrl(self.acc),
    };
    // Catégories disparues (ou actualisation forcée) : retirées du cache.
    var drop = [];
    self.cached.forEach(function (k) { if (!keep.has(k)) drop.push(k); });
    drop.forEach(function (k) { self.cached.delete(k); });
    self.mem.clear(); self.memCount = 0;
    self.setIndex(idx);
    var writes = [[self.prefix() + 'index', idx]];
    if (fresh || !old) return DB.setMany(writes, self.prefix());
    return Promise.all(drop.map(function (k) { var i = k.indexOf('|'); return DB.del(self.dbKey(k.slice(0, i), k.slice(i + 1))); }))
      .then(function () { return DB.setMany(writes); });
  });
};

Catalog.prototype.downloadM3u = function (onProgress) {
  var self = this, url = this.p.url;
  var parser = new M3U.Parser();
  var bytes = 0, last = 0;
  if (onProgress) onProgress('Téléchargement…');
  return fetch(url, { cache: 'no-store' }).catch(function () {
    throw new Error('Serveur injoignable (adresse, connexion ou accès refusé)');
  }).then(function (res) {
    if (res.status === 401 || res.status === 403) throw new Error('Accès refusé (' + res.status + ') : identifiants ou abonnement à vérifier');
    if (res.status === 404) throw new Error('Introuvable (404) : vérifie l\'adresse');
    if (!res.ok) throw new Error('Erreur du serveur (' + res.status + ')');
    var head = '';
    function feed(text) {
      if (head.length < 200) head += text.slice(0, 200);
      parser.feed(text);
    }
    if (!res.body || !res.body.getReader) return res.text().then(function (t) { feed(t); return head; });
    var reader = res.body.getReader();
    var decoder = new TextDecoder('utf-8');
    function pump() {
      return reader.read().then(function (r) {
        if (self.closed) { try { reader.cancel(); } catch (e) { } return head; }
        if (r.done) { feed(decoder.decode()); return head; }
        bytes += r.value.length;
        feed(decoder.decode(r.value, { stream: true }));
        if (onProgress && Date.now() - last > 400) { last = Date.now(); onProgress('Téléchargement… ' + formatSize(bytes)); }
        return pump();
      });
    }
    return pump();
  }).then(function (head) {
    if (self.closed) return;
    if (onProgress) onProgress('Préparation…');
    var r = parser.finish();
    parser = null;
    if (!r.count) {
      throw new Error(head.indexOf('#EXTM3U') >= 0 ? 'La playlist est vide' :
        'Ce n\'est pas une playlist M3U (vérifie l\'adresse et l\'abonnement)');
    }
    var now = Date.now(), cats = {}, writes = [];
    self.cached.clear();
    CATALOG_TYPES.forEach(function (t) {
      cats[t] = r[t].map(function (g, i) {
        var id = String(i);
        writes.push([self.dbKey(t, id), { t: now, rows: g[1] }]);
        self.cached.add(t + '|' + id);
        return [id, g[0], g[1].length];
      });
    });
    var idx = { v: 2, kind: 'm3u', src: self.source(), cats: cats, account: null, updated: now, headerEpg: r.headerEpg };
    writes.push([self.prefix() + 'index', idx]);
    self.mem.clear(); self.memCount = 0;
    self.setIndex(idx);
    return DB.setMany(writes, self.prefix());
  });
};

/* ------------------------------------------------------------------ Lecture des catégories */

Catalog.prototype.categories = function (type) {
  return ((this.index && this.index.cats[type]) || []).map(function (c) { return { id: c[0], name: c[1], count: c[2] }; });
};

/** Nombre d'éléments d'une catégorie (null tant qu'elle n'a pas été chargée). */
Catalog.prototype.count = function (type, id) {
  var c = this.entries && this.entries[type].get(id);
  return c ? c[2] : null;
};

Catalog.prototype.catName = function (type, id) { return (this.names && this.names[type].get(id)) || M3U.NO_GROUP; };

Catalog.prototype.findCategory = function (type, name) {
  var cats = (this.index && this.index.cats[type]) || [];
  for (var i = 0; i < cats.length; i++) if (cats[i][1] === name) return cats[i][0];
  return null;
};

/** Nombre d'éléments connus et catalogue entièrement compté ou non. */
Catalog.prototype.total = function (type) {
  var cats = (this.index && this.index.cats[type]) || [], n = 0, complete = true;
  cats.forEach(function (c) { if (c[2] == null) complete = false; else n += c[2]; });
  return { count: n, complete: complete, categories: cats.length };
};

Catalog.prototype.isEmpty = function (type) { return !this.index || !(this.index.cats[type] || []).length; };

/** Éléments d'une catégorie s'ils sont déjà en mémoire (sinon null). */
Catalog.prototype.peek = function (type, id) {
  var k = type + '|' + id;
  var items = this.mem.get(k);
  if (!items) return null;
  this.mem.delete(k); this.mem.set(k, items); // récemment utilisée
  return items;
};

/** Éléments d'une catégorie (promesse) : mémoire, puis cache de la TV, puis serveur. */
Catalog.prototype.items = function (type, id) {
  var k = type + '|' + id, self = this;
  var hit = this.peek(type, id);
  if (hit) return Promise.resolve(hit);
  if (this.pending.has(k)) return this.pending.get(k);
  var job = this.rows(type, id, true).then(function (rows) {
    var items = self.build(type, id, rows);
    self.remember(k, items);
    return items;
  });
  this.pending.set(k, job);
  var done = function () { self.pending.delete(k); };
  job.then(done, done);
  return job;
};

/**
 * Lignes compactes d'une catégorie. network : autorise la demande au serveur si elle n'est
 * pas en cache (Xtream). Une catégorie en cache depuis plus de 24 h est actualisée en
 * arrière-plan.
 */
Catalog.prototype.rows = function (type, id, network) {
  var self = this;
  return DB.get(this.dbKey(type, id)).then(function (entry) {
    if (entry && entry.rows) {
      if (self.kind === 'xtream' && network && Date.now() - (entry.t || 0) > CATALOG_MAX_AGE) {
        self.fetchCategory(type, id).then(function () {
          var k = type + '|' + id;
          if (self.mem.has(k)) { self.memCount -= self.mem.get(k).length; self.mem.delete(k); self.emit('category', type, id); }
        }).catch(function () { });
      }
      return entry.rows;
    }
    if (self.kind !== 'xtream' || !network) return [];
    return self.fetchCategory(type, id);
  });
};

/** Demande une catégorie au serveur Xtream et la met en cache (avec les autres renvoyées). */
Catalog.prototype.fetchCategory = function (type, id) {
  var self = this;
  return Xtream.category(this.acc, type, id).then(function (groups) {
    if (self.closed) return groups[id] || [];
    var now = Date.now(), writes = [], cats = self.index.cats[type], changed = false;
    var pos = new Map();
    cats.forEach(function (c, i) { pos.set(c[0], i); });
    Object.keys(groups).forEach(function (gid) {
      if (!pos.has(gid) && gid !== id) return;
      writes.push([self.dbKey(type, gid), { t: now, rows: groups[gid] }]);
      self.cached.add(type + '|' + gid);
      if (pos.has(gid)) {
        var c = cats[pos.get(gid)];
        if (c[2] !== groups[gid].length) { c[2] = groups[gid].length; changed = true; }
      }
    });
    if (changed) { self.saveIndex(); self.emit('counts'); }
    return DB.setMany(writes).catch(function (e) { console.warn('cache catégorie', e); }).then(function () { return groups[id] || []; });
  });
};

Catalog.prototype.remember = function (k, items) {
  if (this.closed) return;
  if (this.mem.has(k)) { this.memCount -= this.mem.get(k).length; this.mem.delete(k); }
  this.mem.set(k, items);
  this.memCount += items.length;
  // On libère les catégories les plus anciennes au-delà de la limite.
  var it = this.mem.keys();
  while (this.memCount > CATALOG_MEMORY_LIMIT && this.mem.size > 1) {
    var oldest = it.next().value;
    this.memCount -= this.mem.get(oldest).length;
    this.mem.delete(oldest);
  }
};

/** Lignes compactes → objets affichables et jouables. */
Catalog.prototype.build = function (type, id, rows) {
  var group = this.catName(type, id), acc = this.acc, pid = this.pid, xt = this.kind === 'xtream';
  if (type === 'live') {
    return rows.map(function (r) {
      return xt ? {
        type: 'live', name: r[0], logo: r[1], url: Xtream.liveUrl(acc, r[2]), xtId: r[2], number: r[3] || 0,
        tvgId: r[4], tvgName: r[0], group: group, catId: id, pid: pid,
      } : {
        type: 'live', name: r[0], url: r[1], logo: r[2], tvgId: r[3], number: r[4] || 0, ua: r[5], ref: r[6],
        tvgName: r[7] || r[0], group: group, catId: id, pid: pid,
      };
    });
  }
  if (type === 'movie') {
    return rows.map(function (r) {
      return xt ? { type: 'movie', name: r[0], logo: r[1], url: Xtream.movieUrl(acc, r[2], r[3]), xtId: r[2], ext: r[3], number: 0, group: group, catId: id, pid: pid }
        : { type: 'movie', name: r[0], url: r[1], logo: r[2], number: 0, group: group, catId: id, pid: pid };
    });
  }
  return rows.map(function (r) {
    if (xt) {
      return { key: 'xseries:' + r[2], name: r[0], poster: r[1], plot: r[3], group: group, catId: id, pid: pid,
        episodes: [], seasons: [], lazy: { seriesId: r[2] } };
    }
    var seasons = [];
    var episodes = r[2].map(function (e) {
      if (seasons.indexOf(e[3]) < 0) seasons.push(e[3]);
      return { name: e[0], url: e[1], logo: e[2] || r[1], group: group, type: 'series', seriesName: r[0], season: e[3], episode: e[4], number: 0 };
    });
    seasons.sort(function (a, b) { return a - b; });
    return { key: 'series:' + group + ':' + r[0], name: r[0], poster: r[1], group: group, catId: id, pid: pid, episodes: episodes, seasons: seasons };
  });
};

/* ------------------------------------------------------------------ Parcours complet */

/**
 * Parcourt les lignes de toutes les catégories des types demandés, une catégorie à la fois
 * (la mémoire reste faible). visit(type, idCatégorie, ligne) ; renvoyer false arrête tout.
 * opts : { network (catégories absentes du cache demandées au serveur), cancelled(),
 * onProgress(faites, total), first: { type: [ids à parcourir en premier] } }.
 */
Catalog.prototype.scan = function (types, visit, opts) {
  opts = opts || {};
  var self = this, jobs = [];
  types.forEach(function (t) {
    var ids = self.categories(t).map(function (c) { return c.id; });
    var first = (opts.first && opts.first[t]) || [];
    first.forEach(function (id) { if (ids.indexOf(id) >= 0) jobs.push([t, id, true]); });
    ids.forEach(function (id) { if (first.indexOf(id) < 0) jobs.push([t, id]); });
  });
  var i = 0, stopped = false;
  function step() {
    if (stopped || i >= jobs.length || self.closed || (opts.cancelled && opts.cancelled())) return Promise.resolve(!stopped);
    var j = jobs[i++];
    if (opts.onProgress && (i % 10 === 0 || i === jobs.length)) opts.onProgress(i, jobs.length);
    // Les catégories « en premier » (même nom que celle recherchée) peuvent toujours être
    // demandées au serveur ; les autres seulement avec opts.network.
    var net = !!opts.network || !!j[2];
    if (!net && !self.cached.has(j[0] + '|' + j[1])) return step();
    return self.rows(j[0], j[1], net).catch(function () { return []; }).then(function (rows) {
      for (var r = 0; r < rows.length; r++) {
        if (visit(j[0], j[1], rows[r]) === false) { stopped = true; break; }
      }
      // On rend la main régulièrement pour garder l'interface fluide.
      return i % 20 === 0 ? new Promise(function (res) { setTimeout(res, 0); }).then(step) : step();
    });
  }
  return step();
};

/** Toutes les catégories sont-elles dans le cache de la TV ? */
Catalog.prototype.fullyCached = function (types) {
  var self = this;
  return (types || CATALOG_TYPES).every(function (t) {
    return self.categories(t).every(function (c) { return self.cached.has(t + '|' + c.id); });
  });
};

/**
 * Met en cache, en arrière-plan, les catégories qui n'y sont pas encore (Xtream), une par une,
 * en ralentissant tant que busy() renvoie vrai (lecture en cours).
 */
Catalog.prototype.prefetch = function (busy) {
  if (this.prefetching) return this.prefetching;
  var self = this, jobs = [];
  if (this.kind === 'xtream') {
    CATALOG_TYPES.forEach(function (t) {
      self.categories(t).forEach(function (c) { jobs.push([t, c.id]); });
    });
  }
  var i = 0;
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function step() {
    if (self.closed) return Promise.resolve(false);
    if (i >= jobs.length) return Promise.resolve(true);
    var j = jobs[i++];
    if (self.cached.has(j[0] + '|' + j[1])) return step();
    // Pendant la lecture, on ralentit (une catégorie toutes les 0,6 s) pour ne pas gêner la vidéo.
    return self.fetchCategory(j[0], j[1]).catch(function () { }).then(function () { return wait(busy && busy() ? 600 : 150); }).then(step);
  }
  this.prefetching = wait(4000).then(step).then(function (ok) {
    self.prefetching = null;
    if (ok) self.emit('complete');
    return ok;
  });
  return this.prefetching;
};

if (typeof module !== 'undefined') module.exports = Catalog;
