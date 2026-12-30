/*
 * Guide TV (XMLTV). Le fichier peut peser des dizaines de Mo : on le lit au fil de l'eau
 * (sans construire de DOM), on décompresse le gzip, et on ne garde que la fenêtre de -1 h à
 * +12 h. Le résultat est rangé par identifiant de chaîne du guide, découpé en paquets
 * enregistrés dans le cache de la TV : seuls les paquets des chaînes affichées sont lus.
 */
'use strict';

var EPG = (function () {
  var HOUR = 3600000;

  function normalize(name) {
    var s = String(name || '').toLowerCase();
    try { s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) { }
    return s.replace(/^[a-z]{2,3}\s*[:|\-]\s*/, '')
      .replace(/[^a-z0-9]/g, '')
      .replace(/(fhd|uhd|hd|sd|4k|hevc|h265|backup)+$/, '');
  }

  /** Format XMLTV : 20261109203000 +0100 */
  function parseTime(v) {
    if (!v) return null;
    var t = v.trim();
    if (t.length < 12) return null;
    var y = +t.slice(0, 4), mo = +t.slice(4, 6), d = +t.slice(6, 8), h = +t.slice(8, 10), mi = +t.slice(10, 12);
    var hasSec = /^\d\d$/.test(t.slice(12, 14));
    var s = hasSec ? +t.slice(12, 14) : 0;
    var rest = t.slice(hasSec ? 14 : 12).trim();
    var offset = 0;
    if (/^[+-]\d{4}/.test(rest)) {
      offset = (rest[0] === '-' ? -1 : 1) * (+rest.slice(1, 3) * 3600 + +rest.slice(3, 5) * 60);
    }
    var ms = Date.UTC(y, mo - 1, d, h, mi, s) - offset * 1000;
    return isNaN(ms) ? null : ms;
  }

  function decode(s) {
    return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); })
      .replace(/&#x([0-9a-f]+);/gi, function (_, n) { return String.fromCharCode(parseInt(n, 16)); })
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&').trim();
  }

  function attr(tag, name) {
    var m = new RegExp('\\b' + name + '\\s*=\\s*"([^"]*)"').exec(tag) || new RegExp('\\b' + name + "\\s*=\\s*'([^']*)'").exec(tag);
    return m ? decode(m[1]) : null;
  }

  function firstText(block, name) {
    var m = new RegExp('<' + name + '\\b[^>]*>([\\s\\S]*?)</' + name + '>').exec(block);
    return m ? decode(m[1]) : null;
  }

  /**
   * Analyseur incrémental : on lui donne le texte morceau par morceau.
   * filter (facultatif) : Set des identifiants (en minuscules) et noms normalisés des chaînes
   * de la playlist ; sans lui, toutes les chaînes du guide sont gardées.
   */
  function Parser(filter, now) {
    now = now || Date.now();
    this.windowStart = now - HOUR;
    this.windowEnd = now + 12 * HOUR;
    this.buf = '';
    this.filter = filter || null;
    this.progs = {}; // id (minuscules) → [[début, fin, titre, description], …]
    this.names = {}; // nom normalisé → id
    this.wanted = {}; // id → true si la chaîne est gardée
  }

  Parser.prototype.link = function (id, names) {
    var lid = id.toLowerCase(), keep = !this.filter || this.filter.has(lid), self = this;
    names.forEach(function (n) {
      var k = normalize(n);
      if (!k) return;
      if (self.filter && self.filter.has(k)) keep = true;
      if (!(k in self.names)) self.names[k] = lid;
    });
    this.wanted[lid] = keep || this.wanted[lid] === true;
  };

  Parser.prototype.feed = function (chunk) {
    this.buf += chunk;
    var buf = this.buf;
    var pos = 0;
    while (true) {
      var lt = buf.indexOf('<', pos);
      if (lt < 0) { pos = buf.length; break; }
      var isProg = buf.startsWith('<programme', lt);
      var isChan = !isProg && buf.startsWith('<channel', lt);
      if (!isProg && !isChan) {
        // Balise sans intérêt (<tv>, <?xml…>) : on la saute si elle est complète.
        var gt = buf.indexOf('>', lt);
        if (gt < 0) { pos = lt; break; }
        pos = gt + 1;
        continue;
      }
      var endTag = isProg ? '</programme>' : '</channel>';
      var headEnd = buf.indexOf('>', lt);
      if (headEnd < 0) { pos = lt; break; }
      var selfClosing = buf.charCodeAt(headEnd - 1) === 47;
      var end = selfClosing ? headEnd + 1 : buf.indexOf(endTag, headEnd);
      if (end < 0) { pos = lt; break; }
      var blockEnd = selfClosing ? end : end + endTag.length;
      var head = buf.slice(lt, headEnd + 1);
      if (isChan) {
        var id = attr(head, 'id');
        if (id) {
          var names = [];
          var re = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/g, m;
          var block = buf.slice(headEnd, blockEnd);
          while ((m = re.exec(block))) names.push(decode(m[1]));
          this.link(id, names);
        }
      } else {
        var ch = attr(head, 'channel');
        var lid = ch && ch.toLowerCase();
        if (lid && (this.wanted[lid] === true || (!(lid in this.wanted) && (!this.filter || this.filter.has(lid))))) {
          var s = parseTime(attr(head, 'start')), e = parseTime(attr(head, 'stop'));
          if (s != null && e != null && e > this.windowStart && s < this.windowEnd) {
            var body = buf.slice(headEnd, blockEnd);
            var title = firstText(body, 'title') || 'Sans titre';
            var desc = firstText(body, 'desc');
            (this.progs[lid] = this.progs[lid] || []).push([s, e, title, desc ? desc.slice(0, 220) : null]);
          }
        }
      }
      pos = blockEnd;
    }
    this.buf = buf.slice(pos);
  };

  /** Fin : { names, progs } (seuls les noms des chaînes qui ont des programmes). */
  Parser.prototype.finish = function () {
    var progs = this.progs, names = {};
    Object.keys(progs).forEach(function (k) { progs[k].sort(function (a, b) { return a[0] - b[0]; }); });
    var n = this.names;
    Object.keys(n).forEach(function (k) { if (progs[n[k]]) names[k] = n[k]; });
    return { names: names, progs: progs };
  };

  /** Télécharge et analyse le guide. onProgress(octets) pendant le téléchargement. */
  function download(url, filter, onProgress) {
    return fetch(url, { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('Guide TV : erreur du serveur (' + res.status + ')');
      var reader = res.body.getReader();
      var parser = new Parser(filter);
      var total = 0;
      return reader.read().then(function (first) {
        if (first.done) throw new Error('Guide TV vide');
        var bytes = first.value;
        var gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
        var source = new ReadableStream({
          start: function (c) { c.enqueue(bytes); },
          pull: function (c) {
            return reader.read().then(function (r) {
              if (r.done) c.close();
              else {
                total += r.value.length;
                if (onProgress) onProgress(total);
                c.enqueue(r.value);
              }
            });
          },
        });
        if (gz) {
          if (typeof DecompressionStream === 'undefined') throw new Error('Guide TV compressé (.gz) non pris en charge par cette TV');
          source = source.pipeThrough(new DecompressionStream('gzip'));
        }
        var textReader = source.pipeThrough(new TextDecoderStream()).getReader();
        function pump() {
          return textReader.read().then(function (r) {
            if (r.done) return parser.finish();
            parser.feed(r.value);
            return pump();
          });
        }
        return pump();
      });
    });
  }

  function xtreamUrl(playlistUrl) {
    var m = /^(https?:\/\/[^\/]+)\/get\.php\?(.*)$/i.exec(String(playlistUrl || '').trim());
    if (!m) return null;
    var params = {};
    m[2].split('&').forEach(function (p) { var i = p.indexOf('='); if (i > 0) params[p.slice(0, i)] = p.slice(i + 1); });
    if (!params.username || !params.password) return null;
    return m[1] + '/xmltv.php?username=' + params.username + '&password=' + params.password;
  }

  var BUCKETS = 32;
  function bucketOf(id) {
    var h = 0;
    for (var i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
    return Math.abs(h) % BUCKETS;
  }

  /** Découpe le résultat d'une analyse en paquets à enregistrer : { meta, buckets[] }. */
  function split(result) {
    var buckets = [], ids = Object.keys(result.progs);
    for (var i = 0; i < BUCKETS; i++) buckets.push({});
    ids.forEach(function (id) { buckets[bucketOf(id)][id] = result.progs[id]; });
    return { meta: { v: 2, names: result.names, ids: ids, count: ids.length }, buckets: buckets };
  }

  /**
   * Guide chargé. meta : { names, ids, count } ; loadBucket(n) → promesse du paquet n ;
   * onLoad() est appelé quand un paquet demandé arrive (pour rafraîchir l'écran).
   */
  function Guide(meta, loadBucket, onLoad) {
    meta = meta || {};
    this.names = meta.names || {};
    this.ids = new Set(meta.ids || []);
    this.count = meta.count || 0;
    this.loadBucket = loadBucket;
    this.onLoad = onLoad;
    this.buckets = new Map();
    this.pending = {};
  }
  Guide.prototype.idOf = function (ch) {
    if (!ch || !this.count) return null;
    if (ch.tvgId) { var t = String(ch.tvgId).toLowerCase(); if (this.ids.has(t)) return t; }
    var k = ch.tvgName && normalize(ch.tvgName);
    if (k && this.names[k]) return this.names[k];
    k = normalize(ch.name);
    return (k && this.names[k]) || null;
  };
  Guide.prototype.list = function (ch) {
    var id = this.idOf(ch);
    if (!id) return [];
    var b = bucketOf(id), data = this.buckets.get(b);
    if (data) { data.used = Date.now(); return data.progs[id] || []; }
    if (!this.pending[b] && this.loadBucket) {
      var self = this;
      this.pending[b] = true;
      this.loadBucket(b).then(function (d) {
        delete self.pending[b];
        self.buckets.set(b, { progs: d || {}, used: Date.now() });
        self.trim();
        if (self.onLoad) self.onLoad();
      }).catch(function () { delete self.pending[b]; });
    }
    return [];
  };
  /**
   * Libère les paquets les moins utilisés au-delà de 16, mais jamais ceux utilisés dans les
   * 5 dernières secondes : sinon, avec beaucoup de chaînes à l'écran, l'appli libérerait un
   * paquet affiché pour en lire un autre, puis le relirait, sans fin (la TV se figeait).
   */
  Guide.prototype.trim = function () {
    if (this.buckets.size <= 16) return;
    var now = Date.now(), list = [];
    this.buckets.forEach(function (v, k) { list.push([k, v.used]); });
    list.sort(function (a, b) { return a[1] - b[1]; });
    for (var i = 0; i < list.length && this.buckets.size > 16; i++) {
      if (now - list[i][1] < 5000) break;
      this.buckets.delete(list[i][0]);
    }
  };
  Guide.prototype.loading = function (ch) {
    var id = this.idOf(ch);
    return !!(id && this.pending[bucketOf(id)]);
  };

  function progress(p, t) {
    t = t || Date.now();
    return p[1] <= p[0] ? 0 : Math.max(0, Math.min(1, (t - p[0]) / (p[1] - p[0])));
  }

  return { Parser: Parser, Guide: Guide, split: split, BUCKETS: BUCKETS, download: download, xtreamUrl: xtreamUrl, parseTime: parseTime, normalize: normalize, progress: progress };
})();

if (typeof module !== 'undefined') module.exports = EPG;
