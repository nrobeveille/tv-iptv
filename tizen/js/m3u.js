/*
 * Lecture d'une playlist M3U « étendue » (format IPTV), au fil du téléchargement : le texte n'est
 * jamais gardé en entier en mémoire. Les entrées sont rangées par catégorie sous une forme
 * compacte (tableaux), puis enregistrées dans le cache de la TV par le catalogue.
 *
 * Les comptes Xtream exportés en M3U mélangent chaînes, films (/movie/) et épisodes (/series/) :
 * ils sont répartis automatiquement, et les épisodes regroupés par série et par saison.
 *
 * Lignes compactes :
 *   chaîne  : [nom, url, logo, tvgId, numéro, userAgent, referer, tvgName]
 *   film    : [nom, url, logo]
 *   série   : [nom, affiche, [[titre, url, image, saison, épisode], …]]
 */
'use strict';

var M3U = (function () {
  var ATTR = /([A-Za-z0-9_-]+)="([^"]*)"/g;
  var EP_SXXEXX = /^(.*?)[\s._\-:|]*\bS(\d{1,2})[\s._\-]*E(\d{1,4})\b/i;
  var EP_FR = /^(.*?)[\s._\-:|]*\bSaison\s*(\d{1,2})[\s._\-,]*[ÉE]pisode\s*(\d{1,4})/i;
  var VIDEO_EXT = { mp4: 1, mkv: 1, avi: 1, mov: 1, wmv: 1, flv: 1, m4v: 1, webm: 1, mpg: 1, mpeg: 1 };
  var NO_GROUP = 'Sans catégorie';

  function titleStart(line) {
    var inQuotes = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charCodeAt(i);
      if (c === 34) inQuotes = !inQuotes;
      else if (c === 44 && !inQuotes) return i;
    }
    return -1;
  }

  function attributes(line) {
    var start = titleStart(line);
    var head = start >= 0 ? line.slice(0, start) : line;
    var map = {};
    var m;
    ATTR.lastIndex = 0;
    while ((m = ATTR.exec(head))) map[m[1].toLowerCase()] = m[2];
    return map;
  }

  function typeOf(url, title) {
    var path = url.split('?')[0].toLowerCase();
    if (path.indexOf('/movie/') >= 0 || path.indexOf('/movies/') >= 0) return 'movie';
    if (path.indexOf('/series/') >= 0) return 'series';
    var file = path.slice(path.lastIndexOf('/') + 1);
    var dot = file.lastIndexOf('.');
    var ext = dot >= 0 ? file.slice(dot + 1) : '';
    if (VIDEO_EXT[ext]) return EP_SXXEXX.test(title) || EP_FR.test(title) ? 'series' : 'movie';
    return 'live';
  }

  function nonEmpty(v) { return v && v.trim() ? v.trim() : null; }

  /** Analyseur incrémental : feed(texte) autant de fois que nécessaire, puis finish(). */
  function Parser() {
    this.rest = '';
    this.first = true;
    this.headerEpg = null;
    this.live = new Map();
    this.movies = new Map();
    this.series = new Map(); // catégorie → (série → épisodes)
    this.info = null;
    this.group = null;
    this.ua = null;
    this.ref = null;
    this.liveNumber = 0;
    this.count = 0;
  }

  Parser.prototype.feed = function (chunk) {
    var text = this.rest + chunk;
    var start = 0;
    while (true) {
      var nl = text.indexOf('\n', start);
      if (nl < 0) break;
      this.line(text.slice(start, nl));
      start = nl + 1;
    }
    this.rest = text.slice(start);
  };

  Parser.prototype.line = function (raw) {
    var line = raw.trim();
    if (this.first) {
      if (line.charCodeAt(0) === 0xfeff) line = line.slice(1);
      this.first = false;
    }
    if (!line) return;
    if (line.charCodeAt(0) === 35) { // '#'
      var upper = line.slice(0, 12).toUpperCase();
      if (upper.indexOf('#EXTM3U') === 0) {
        var a = attributes(line);
        var e = a['url-tvg'] || a['x-tvg-url'] || a['tvg-url'];
        if (e) this.headerEpg = e.split(',')[0].trim() || null;
      } else if (upper.indexOf('#EXTINF') === 0) {
        this.info = line;
      } else if (upper.indexOf('#EXTGRP:') === 0) {
        this.group = line.slice(8).trim();
      } else if (upper.indexOf('#EXTVLCOPT:') === 0) {
        var opt = line.slice(11);
        var k = opt.split('=')[0].trim().toLowerCase();
        var v = opt.slice(opt.indexOf('=') + 1).trim();
        if (k === 'http-user-agent') this.ua = v;
        else if (k === 'http-referrer' || k === 'http-referer') this.ref = v;
      }
      return;
    }

    var url = line, info = this.info;
    var attrs = info ? attributes(info) : {};
    var ts = info ? titleStart(info) : -1;
    var path = url.split('?')[0];
    var title = (ts >= 0 ? info.slice(ts + 1).trim() : '') || nonEmpty(attrs['tvg-name']) || path.slice(path.lastIndexOf('/') + 1);
    var g = nonEmpty(attrs['group-title']) || nonEmpty(this.group) || NO_GROUP;
    var logo = nonEmpty(attrs['tvg-logo']);
    var type = typeOf(url, title);
    this.count++;
    if (type === 'live') {
      if (!this.live.has(g)) this.live.set(g, []);
      this.live.get(g).push([title, url, logo, nonEmpty(attrs['tvg-id']), ++this.liveNumber,
        this.ua || nonEmpty(attrs['user-agent']), this.ref || nonEmpty(attrs['referrer']), nonEmpty(attrs['tvg-name'])]);
    } else if (type === 'movie') {
      if (!this.movies.has(g)) this.movies.set(g, []);
      this.movies.get(g).push([title, url, logo]);
    } else {
      var m = EP_SXXEXX.exec(title) || EP_FR.exec(title);
      var show = title, season = 1, episode = 0;
      if (m) {
        show = m[1].trim().replace(/[\-_.:| ]+$/, '') || title;
        season = parseInt(m[2], 10) || 1;
        episode = parseInt(m[3], 10) || 0;
      }
      if (!this.series.has(g)) this.series.set(g, new Map());
      var shows = this.series.get(g);
      if (!shows.has(show)) shows.set(show, []);
      shows.get(show).push([title, url, logo, season, episode]);
    }
    this.info = null; this.group = null; this.ua = null; this.ref = null;
  };

  /** Fin du texte : catégories { live, movie, series } → [ [nom, lignes], … ]. */
  Parser.prototype.finish = function () {
    if (this.rest) { this.line(this.rest); this.rest = ''; }
    var out = { headerEpg: this.headerEpg, live: [], movie: [], series: [], count: this.count };
    this.live.forEach(function (rows, name) { out.live.push([name, rows]); });
    this.movies.forEach(function (rows, name) { out.movie.push([name, rows]); });
    this.series.forEach(function (shows, name) {
      var rows = [];
      shows.forEach(function (eps, show) {
        var counter = 0;
        eps.forEach(function (e) { if (!e[4]) e[4] = ++counter; });
        eps.sort(function (a, b) { return a[3] - b[3] || a[4] - b[4]; });
        var poster = null;
        for (var i = 0; i < eps.length && !poster; i++) poster = eps[i][2];
        rows.push([show, poster, eps]);
      });
      out.series.push([name, rows]);
    });
    return out;
  };

  /** Tout le texte d'un coup (tests). */
  function parseText(text) {
    var p = new Parser();
    p.feed(text);
    return p.finish();
  }

  return { Parser: Parser, parseText: parseText, NO_GROUP: NO_GROUP };
})();

if (typeof module !== 'undefined') module.exports = M3U;
