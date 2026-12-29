/*
 * Comptes Xtream Codes (serveur + identifiant + mot de passe) via player_api.php.
 * Beaucoup de fournisseurs ont fermé le téléchargement du M3U (get.php renvoie une erreur,
 * par exemple 884) mais l'API reste ouverte : c'est ce qu'utilisent les applis IPTV.
 */
'use strict';

var Xtream = (function () {

  function trimSlash(s) { return String(s || '').trim().replace(/\/+$/, ''); }

  /** Compte Xtream d'une playlist : saisi explicitement, ou déduit d'un lien get.php. */
  function fromPlaylist(p) {
    if (!p) return null;
    if (p.kind === 'xtream' && p.host && p.username) {
      var host = trimSlash(p.host);
      if (!/^https?:\/\//i.test(host)) host = 'http://' + host;
      return { host: host, user: p.username.trim(), pass: (p.password || '').trim(), explicit: true };
    }
    var m = /^(https?:\/\/[^\/?#]+)\/get\.php\?(.*)$/i.exec(String(p.url || '').trim());
    if (!m) return null;
    var params = {};
    m[2].split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) { try { params[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); } catch (e) { params[kv.slice(0, i)] = kv.slice(i + 1); } }
    });
    if (!params.username || !params.password) return null;
    return { host: m[1], user: params.username, pass: params.password, explicit: false };
  }

  function api(acc, action, extra) {
    var url = acc.host + '/player_api.php?username=' + encodeURIComponent(acc.user) + '&password=' + encodeURIComponent(acc.pass) +
      (action ? '&action=' + action : '') + (extra || '');
    return fetch(url, { cache: 'no-store' }).catch(function () {
      throw new Error('Serveur injoignable (' + acc.host + ')');
    }).then(function (res) {
      if (res.status === 401 || res.status === 403) throw new Error('Identifiant ou mot de passe refusé (' + res.status + ')');
      if (!res.ok) throw new Error('Le serveur refuse l\'accès (code ' + res.status + ')');
      return res.text();
    }).then(function (text) {
      try { return JSON.parse(text); } catch (e) { throw new Error('Réponse inattendue du serveur Xtream'); }
    });
  }

  /** Vérifie que le compte répond et qu'il est actif (sans rien télécharger d'autre). */
  function checkAccount(acc) {
    return api(acc, null).then(function (info) {
      var u = info && info.user_info;
      if (!u || String(u.auth) !== '1') throw new Error('identifiants refusés');
      if (u.status && u.status !== 'Active') throw new Error('abonnement ' + ({ Expired: 'expiré', Banned: 'banni', Disabled: 'désactivé' }[u.status] || u.status));
      return u;
    });
  }

  var ACTIONS = {
    live: ['get_live_categories', 'get_live_streams'],
    movie: ['get_vod_categories', 'get_vod_streams'],
    series: ['get_series_categories', 'get_series'],
  };

  /**
   * Compte + listes des catégories (quelques Ko) : c'est tout ce qui est chargé au démarrage.
   * Le contenu de chaque catégorie est demandé plus tard, à l'ouverture (voir category).
   */
  function index(acc, onProgress) {
    if (onProgress) onProgress('Connexion au compte…');
    return api(acc, null).then(function (info) {
      var u = info && info.user_info;
      if (!u || String(u.auth) !== '1') throw new Error('Identifiant ou mot de passe refusé');
      if (u.status && u.status !== 'Active') throw new Error('Abonnement ' + ({ Expired: 'expiré', Banned: 'banni', Disabled: 'désactivé' }[u.status] || u.status));
      var out = {
        account: {
          expires: u.exp_date ? +u.exp_date * 1000 : null,
          maxConnections: u.max_connections,
          activeConnections: u.active_cons,
          formats: u.allowed_output_formats || [],
        },
        cats: { live: [], movie: [], series: [] },
      };
      var types = ['live', 'movie', 'series'];
      return types.reduce(function (chain, type, i) {
        return chain.then(function () {
          if (onProgress) onProgress('Catégories… (' + (i + 1) + '/3)');
          return api(acc, ACTIONS[type][0]).then(function (list) {
            out.cats[type] = (Array.isArray(list) ? list : []).map(function (c) {
              return [String(c.category_id), String(c.category_name || 'Sans nom')];
            });
          }).catch(function (e) { if (type === 'live') throw e; });
        });
      }, Promise.resolve()).then(function () { return out; });
    });
  }

  /** Ligne compacte (tableau) d'un élément renvoyé par l'API. */
  function compact(type, s) {
    if (type === 'live') return [s.name || ('Chaîne ' + s.stream_id), s.stream_icon || null, s.stream_id, +s.num || 0, s.epg_channel_id || null];
    if (type === 'movie') return [s.name || ('Film ' + s.stream_id), s.stream_icon || null, s.stream_id, s.container_extension || 'mp4'];
    return [s.name || ('Série ' + s.series_id), s.cover || null, s.series_id, s.plot ? String(s.plot).slice(0, 400) : null];
  }

  /**
   * Contenu d'une catégorie : { idCatégorie: lignes }. Certains serveurs ignorent
   * category_id et renvoient tout le catalogue : chaque élément est alors rangé dans sa
   * catégorie, et le catalogue met tout en cache d'un coup (une seule fois).
   */
  function category(acc, type, catId) {
    return api(acc, ACTIONS[type][1], catId == null ? '' : '&category_id=' + encodeURIComponent(catId)).then(function (list) {
      var groups = {};
      if (catId != null) groups[catId] = [];
      (Array.isArray(list) ? list : []).forEach(function (s) {
        var id = s.category_id != null ? String(s.category_id) : String(catId);
        (groups[id] = groups[id] || []).push(compact(type, s));
      });
      return groups;
    });
  }

  /** Adresses des flux, calculées à la demande (les identifiants ne sont pas recopiés partout). */
  function liveUrl(acc, id) { return acc.host + '/live/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.pass) + '/' + id + '.' + (acc.liveExt || 'ts'); }
  function movieUrl(acc, id, ext) { return acc.host + '/movie/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.pass) + '/' + id + '.' + (ext || 'mp4'); }
  function epgUrl(acc) { return acc.host + '/xmltv.php?username=' + encodeURIComponent(acc.user) + '&password=' + encodeURIComponent(acc.pass); }

  /** Charge les saisons et épisodes d'une série (une seule fois). */
  function loadEpisodes(acc, series) {
    if (!series.lazy || series.lazy.loaded) return Promise.resolve(series);
    return api(acc, 'get_series_info', '&series_id=' + encodeURIComponent(series.lazy.seriesId)).then(function (data) {
      var episodes = [];
      var eps = (data && data.episodes) || {};
      Object.keys(eps).forEach(function (seasonKey) {
        (eps[seasonKey] || []).forEach(function (e, i) {
          var info = e.info || {};
          episodes.push({
            name: e.title || ('Épisode ' + (e.episode_num || i + 1)),
            url: acc.host + '/series/' + encodeURIComponent(acc.user) + '/' + encodeURIComponent(acc.pass) + '/' + e.id + '.' + (e.container_extension || 'mp4'),
            logo: info.movie_image || series.poster, group: series.group, type: 'series',
            seriesName: series.name, season: +(e.season || seasonKey) || 1, episode: +e.episode_num || i + 1, number: 0,
          });
        });
      });
      episodes.sort(function (a, b) { return a.season - b.season || a.episode - b.episode; });
      var seasons = [];
      episodes.forEach(function (e) { if (seasons.indexOf(e.season) < 0) seasons.push(e.season); });
      seasons.sort(function (a, b) { return a - b; });
      series.episodes = episodes;
      series.seasons = seasons;
      if (data && data.info && data.info.plot) series.plot = data.info.plot;
      series.lazy.loaded = true;
      return series;
    });
  }

  function b64(s) {
    if (!s) return '';
    try { return decodeURIComponent(escape(atob(s))); } catch (e) { try { return atob(s); } catch (e2) { return s; } }
  }

  /** Programmes d'une chaîne via l'API (quand le guide XMLTV est indisponible). */
  function shortEpg(acc, channel) {
    return api(acc, 'get_short_epg', '&stream_id=' + encodeURIComponent(channel.xtId) + '&limit=6').then(function (data) {
      return ((data && data.epg_listings) || []).map(function (p) {
        var start = p.start_timestamp ? +p.start_timestamp * 1000 : Date.parse(String(p.start).replace(' ', 'T'));
        var stop = p.stop_timestamp ? +p.stop_timestamp * 1000 : Date.parse(String(p.end).replace(' ', 'T'));
        return [start, stop, b64(p.title) || 'Sans titre', b64(p.description) || null];
      }).filter(function (p) { return p[0] && p[1]; }).sort(function (a, b) { return a[0] - b[0]; });
    });
  }

  return {
    fromPlaylist: fromPlaylist, checkAccount: checkAccount, index: index, category: category,
    liveUrl: liveUrl, movieUrl: movieUrl, epgUrl: epgUrl, loadEpisodes: loadEpisodes, shortEpg: shortEpg,
  };
})();

if (typeof module !== 'undefined') module.exports = Xtream;
