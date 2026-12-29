/*
 * Bascule vers le flux suivant quand le flux actuel ne fonctionne plus.
 *
 * Panne détectée quand :
 *  - la playlist ne se charge pas (serveur injoignable, identifiants refusés, abonnement expiré) ;
 *  - une chaîne échoue (après les reconnexions) et la vérification du compte Xtream échoue ;
 *  - 2 chaînes différentes échouent en moins de 5 minutes.
 * L'appli propose alors de passer au flux suivant, et bascule toute seule au bout de 10 s si
 * personne ne répond. La chaîne regardée est relancée sur le nouveau flux.
 */
'use strict';

App.failover = { tried: [], prompting: false, failures: [] };

App.failoverEnabled = function () {
  return App.settings.failover !== false && App.settings.playlists.length > 1;
};

/** Playlist suivante (dans l'ordre des paramètres) pas encore essayée pendant cette panne. */
App.nextPlaylist = function () {
  var list = App.settings.playlists, cur = App.activePlaylist();
  if (!cur) return null;
  var i = list.indexOf(cur);
  for (var k = 1; k < list.length; k++) {
    var p = list[(i + k) % list.length];
    if (App.failover.tried.indexOf(p.id) < 0) return p;
  }
  return null;
};

App.offerFailover = function (reason, resumeKey) {
  if (!App.failoverEnabled() || App.failover.prompting) return;
  var cur = App.activePlaylist();
  if (!cur) return;
  // Les flux essayés sont oubliés après 30 min (ou dès qu'une chaîne se lance).
  if (Date.now() - (App.failover.triedAt || 0) > 30 * 60000) App.failover.tried = [];
  App.failover.triedAt = Date.now();
  if (App.failover.tried.indexOf(cur.id) < 0) App.failover.tried.push(cur.id);
  var next = App.nextPlaylist();
  if (!next) {
    toast('Le flux « ' + cur.name + ' » ne fonctionne pas, et les autres flux ont déjà été essayés');
    return;
  }
  App.failover.prompting = true;
  whenNoModal(function () {
    var seconds = 10, decided = false, timer = null;
    function subtitle() {
      return (reason ? reason + '. ' : '') + 'Bascule automatique vers « ' + next.name + ' » dans ' + seconds + ' s.';
    }
    function finish(action) {
      if (decided) return;
      decided = true;
      clearInterval(timer);
      App.failover.prompting = false;
      action();
    }
    Modal.menu('Le flux « ' + cur.name + ' » ne fonctionne pas', [
      { label: 'Passer à « ' + next.name + ' »', action: function () { finish(function () { App.switchToPlaylist(next, resumeKey); }); } },
      { label: 'Réessayer « ' + cur.name + ' »', action: function () { finish(function () { App.failover.tried = []; App.retryCurrent(); }); } },
      { label: 'Rester sur « ' + cur.name + ' »', action: function () { finish(function () { App.failover.tried = []; }); } },
    ], subtitle());
    var dialog = document.querySelector('#modal .dialog:last-child');
    timer = setInterval(function () {
      // Fenêtre fermée avec Retour : on reste sur le flux actuel.
      if (!dialog || !dialog.isConnected) { finish(function () { App.failover.tried = []; }); return; }
      seconds--;
      var p = dialog.querySelector('p');
      if (p) p.textContent = subtitle();
      if (seconds <= 0) finish(function () { Modal.close(); App.switchToPlaylist(next, resumeKey); });
    }, 1000);
  });
};

App.switchToPlaylist = function (p, resumeKey) {
  var top = App.top();
  if (top && top.isPlayer) App.pop();
  App.failover.failures = [];
  App.pendingResumeKey = resumeKey || null;
  toast('Passage au flux « ' + p.name + ' »…');
  App.setActive(p.id);
};

App.retryCurrent = function () {
  App.failover.failures = [];
  var top = App.top();
  if (top && top.isPlayer) { top.retries = 0; top.start(); }
  else App.refreshPlaylist();
};

/** Après une bascule : relance la chaîne (ou le film) qu'on regardait, si le nouveau flux l'a. */
App.resumeAfterSwitch = function () {
  var key = App.pendingResumeKey;
  if (!key) return;
  App.pendingResumeKey = null;
  var ch = App.lookup(key);
  if (!ch) { toast('Cette chaîne n\'existe pas sur le flux « ' + App.activePlaylist().name + ' »'); return; }
  if (ch.type === 'live') {
    var cat = App.content.live.filter(function (c) { return c.name === ch.group; })[0];
    var list = cat ? cat.items : [ch];
    App.play(list, Math.max(0, list.indexOf(ch)));
  } else {
    App.play([ch], 0);
  }
};

/** Une chaîne ne se lance pas (après les reconnexions automatiques du lecteur). */
App.reportPlaybackFailure = function (channel, message) {
  if (!App.failoverEnabled() || App.failover.prompting) return;
  var now = Date.now(), key = mediaKey(channel), f = App.failover;
  f.failures = f.failures.filter(function (x) { return now - x.time < 5 * 60000 && x.key !== key; });
  f.failures.push({ key: key, time: now });
  var twoChannels = f.failures.length >= 2;
  var xt = App.content && App.content.xtream;
  if (!xt) {
    if (twoChannels) App.offerFailover('Plusieurs chaînes ne se lancent pas', key);
    return;
  }
  Xtream.checkAccount({ host: xt.host, user: xt.user, pass: xt.pass })
    .then(function () { if (twoChannels) App.offerFailover('Plusieurs chaînes ne se lancent pas', key); })
    .catch(function (e) { App.offerFailover('Compte IPTV : ' + (e.message || 'injoignable'), key); });
};

/** Lecture réussie : le flux fonctionne. */
App.reportPlaybackOk = function () {
  App.failover.failures = [];
  App.failover.tried = [];
};
