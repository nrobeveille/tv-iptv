// Fichiers de l'appli, dans l'ordre de chargement. Lu par le lanceur (loader.js) et par le
// build GitHub Actions qui en fait le paquet de mise à jour à distance (tv-iptv-bundle.json).
window.TVIPTV_FILES = {
  css: ['css/app.css'],
  js: [
    'js/util.js',
    'js/m3u.js',
    'js/xtream.js',
    'js/epg.js', 'js/catalog.js',
    'js/player.js',
    'js/ui.js',
    'js/player-screen.js',
    'js/app.js', 'js/favorites.js',
    'js/ota.js',
    'js/failover.js',
  ],
};
