# IPTV pour TV Samsung (Tizen)

Version « appli web » de l'appli IPTV, pour les TV Samsung (Tizen 4 et plus, pensée pour une
Crystal UHD CU7100 de 2023 sous Tizen 7). Même fonctionnement que la version Android TV :

- **TV en direct** : catégories (★ Favoris, Récentes, Toutes, groupes de la playlist), chaînes
  avec le programme en cours, détail du programme à droite.
- **Films / Séries** : grilles d'affiches, saisons et épisodes, reprise de lecture, épisode
  suivant automatique.
- **Favoris**, **Rechercher**, **Guide TV** (XMLTV de la playlist, d'un compte Xtream ou saisi).
- Lecture par **AVPlay**, le lecteur matériel de Samsung (HLS, MPEG-TS, MP4, MKV…).

## Touches de la télécommande

| Dans les listes | |
|---|---|
| Flèches | se déplacer (le menu de gauche change de rubrique) |
| OK | ouvrir / regarder |
| OK **maintenu** | ajouter / retirer des favoris (plus d'options sur une playlist) |
| CH ▲▼ | page précédente / suivante |
| Retour | revenir en arrière |

| Lecteur — direct | |
|---|---|
| ▲ / CH+ · ▼ / CH− | chaîne suivante / précédente |
| OK ou ◀ | liste des chaînes |
| ▶ | bandeau du programme |
| OK maintenu (ou touche de couleur) | options : format d'image, audio, sous-titres, favori |
| Chiffres (touche 123) | aller à la chaîne n° … |

| Lecteur — films / séries | |
|---|---|
| OK / Lecture-Pause | pause / reprise |
| ◀ / ▶ | −10 s / +30 s |
| ▼ ou OK maintenu | options (audio, sous-titres, format) |

## Installer l'appli sur la TV (étape par étape)

Samsung n'autorise que les applis du store… sauf en **mode développeur** : on installe alors
l'appli depuis un PC, signée avec **ton propre certificat Samsung** (gratuit). C'est à faire une
fois ; les mises à jour se font ensuite en une commande.

### 1. Créer un compte Samsung

Si tu n'en as pas : <https://account.samsung.com>. Il sert à générer le certificat.

### 2. Installer Tizen Studio sur le PC

1. Télécharge **Tizen Studio** (version « with IDE installer ») :
   <https://developer.tizen.org/development/tizen-studio/download>.
   Installe-le dans `C:\tizen-studio` (le chemin par défaut).
2. À la fin, le **Package Manager** s'ouvre (sinon : `C:\tizen-studio\package-manager\package-manager.exe`).
3. Onglet **Main SDK** : installe **Tizen SDK tools**.
4. Onglet **Extension SDK** : installe **TV Extensions-7.0** (ta TV est en Tizen 7) et
   **Samsung Certificate Extension**.

### 3. Repérer les adresses IP

- **PC** : `ipconfig` dans un terminal → « Adresse IPv4 » (ex. `192.168.1.20`).
- **TV** : *Paramètres → Général → Réseau → État du réseau → Paramètres IP* (ex. `192.168.1.50`).

La TV et le PC doivent être sur le même réseau (même box).

### 4. Passer la TV en mode développeur

1. Sur la TV, ouvre **Applis** (Accueil → Applis).
2. Tape **1 2 3 4 5** avec la télécommande (touche **123** pour le pavé numérique).
3. Mets **Mode développeur** sur **Activé**, saisis l'**IP du PC**, valide.
4. **Redémarre la TV** : maintiens le bouton d'alimentation de la télécommande jusqu'à voir le
   logo Samsung (un simple veille/réveil ne suffit pas).
5. En rouvrant **Applis**, « Develop Mode » est affiché en haut : c'est bon.

### 5. Connecter la TV à Tizen Studio

1. Lance **Tizen Studio**, puis **Tools → Device Manager**.
2. **Remote Device Manager** → **+** → nom : `TV salon`, IP : celle de la TV, port `26101` → **Add**.
3. Active l'interrupteur **Connection** : la TV apparaît dans la liste de gauche.

(En ligne de commande : `C:\tizen-studio\tools\sdb connect IP_DE_LA_TV:26101`.)

### 6. Créer ton certificat Samsung

La TV doit être connectée (étape 5) : son identifiant (DUID) est alors ajouté tout seul au
certificat.

1. Dans Tizen Studio : **Tools → Certificate Manager** → **+**.
2. Choisis **Samsung** (pas « Tizen »), puis **TV**.
3. Nom du profil : **`tviptv`** (le script utilise ce nom par défaut).
4. **Create a new author certificate** : un nom (ex. `Nathan`) et un mot de passe →
   connecte-toi avec ton **compte Samsung** quand c'est demandé.
5. Certificat distributeur : laisse **Public**, vérifie que le **DUID de ta TV** est dans la
   liste (ajoute-le avec le bouton s'il n'y est pas) → **Finish**.
6. Retourne dans **Tools → Device Manager**, fais un **clic droit sur la TV** →
   **Permit to install applications** : ça envoie ton certificat à la TV (sans ça,
   l'installation échoue avec « Check certificate error »). À refaire si tu recrées le certificat.
7. **Sauvegarde le dossier** `C:\tizen-studio-data\keystore` : les mises à jour doivent être
   signées avec le même certificat auteur.

### 7. Installer l'appli

Télécharge `install-tizen.ps1` depuis la
[dernière release Tizen](https://github.com/nrobeveille/tv-iptv/releases) (ou prends-le dans
`tizen/scripts/`), puis dans PowerShell, dans le dossier du fichier :

```powershell
powershell -ExecutionPolicy Bypass -File .\install-tizen.ps1 -TvIp 192.168.1.50
```

Le script télécharge la dernière version sur GitHub, se connecte à la TV, signe l'appli avec
ton profil `tviptv`, l'installe et la lance. « IPTV » apparaît ensuite dans les applis de la
TV (tu peux l'épingler sur l'accueil).

Pour que l'appli démarre directement sur ton abonnement, ajoute `-Playlist "lien M3U ou get.php"`
(mémorisé dans `tviptv-playlist.txt` à côté du script pour les mises à jour suivantes ; il
reste sur ton PC, jamais sur GitHub).

Options : `-CertProfile autreNom`, `-Source C:\...\tv-iptv\tizen` (version locale, pour
développer), `-Wgt chemin\tv-iptv.wgt`, `-TizenStudio D:\tizen-studio`.

Sur macOS / Linux : `./install-tizen.sh 192.168.1.50`.

### 8. Ajouter ta playlist

Au premier lancement : **Ajouter une playlist** → type **Compte Xtream** (serveur, identifiant,
mot de passe : le plus fiable) ou **Lien M3U**. Un lien `get.php?username=…&password=…` est
automatiquement utilisé comme compte Xtream : beaucoup de fournisseurs bloquent désormais le
téléchargement du M3U (erreur 884) mais laissent l'API Xtream ouverte. Le guide TV vient alors
de `xmltv.php`, ou chaîne par chaîne via l'API s'il est bloqué ; les épisodes d'une série sont
chargés à son ouverture. Pour
éviter de la taper à la télécommande, utilise l'appli **SmartThings** sur ton téléphone
(télécommande → clavier) : tu peux y coller l'adresse.

## Mises à jour (automatiques à partir de la version avec lanceur)

Chaque push sur `main` qui touche `tizen/` est compilé par GitHub Actions et publié comme
release `tizen-v1.0.N`, avec le `.wgt`, les scripts et **`tv-iptv-bundle.json`** (tout le code
de l'appli dans un fichier).

**Au démarrage**, l'appli regarde sur GitHub s'il y a une version plus récente et, si oui,
**l'installe d'office** : écran « Mise à jour en cours » (logo de chargement + explication),
téléchargement du nouveau code (≈ 150 Ko), redémarrage automatique. Pas besoin de PC ; les
playlists, favoris et réglages sont conservés. Si le téléchargement échoue, l'appli continue
avec sa version actuelle et réessaiera au prochain démarrage. Le numéro de version est affiché
sur l'accueil (sous l'heure) et dans **Paramètres → Mise à jour**.

Comment ça marche : le paquet installé contient un **lanceur** (`js/loader.js`) qui lance soit
le code livré dans le paquet, soit la dernière version téléchargée si elle est plus récente.
Le code reste en local sur la TV (IndexedDB) : même vitesse, et ça démarre hors ligne.

Garde-fous :
- une version téléchargée qui plante au démarrage est écartée automatiquement : le lancement
  suivant repart sur la version du paquet ;
- **Paramètres → Revenir à la version installée** efface la version téléchargée.

Ce qui demande encore le script d'installation : la toute première installation du lanceur, et
les changements du paquet lui-même (`config.xml` : nom, icône, permissions).

## Favoris, historique et reprise de lecture

Ils sont retenus par le **nom** (pas par l'adresse du flux, qui contient serveur et identifiants) :
ils survivent à un changement de fournisseur, d'identifiants ou de playlist. Les noms sont
comparés sans préfixe pays ni qualité ni langue (« FR| TF1 HD » = « TF1 », « Dune (2024) VOSTFR » =
« Dune (2024) »).

Si un nom a légèrement changé, l'appli retrouve le plus proche (distance de Levenshtein), avec
des garde-fous : mêmes numéros obligatoires (France 2 ≠ France 3), tolérance de 0 lettre pour les
noms de 4 caractères ou moins, 1 jusqu'à 8, 2 jusqu'à 15, 3 au-delà, et rien si deux candidats
sont aussi proches. L'association est faite une fois (dès que les chaînes du nouveau flux sont
en cache, ou quand tu ouvres le favori) puis enregistrée.

Chaque favori garde aussi son nom, son logo et de quoi relancer le flux : la liste s'affiche et
se lance tout de suite, sans charger tout le catalogue.

## Gros catalogues (des dizaines de milliers de chaînes)

L'appli ne charge plus tout le catalogue en mémoire :

- au démarrage, seule la **liste des catégories** est chargée (quelques Ko) ;
- une catégorie est chargée **quand tu l'ouvres** : depuis le cache de la TV, sinon depuis le
  serveur (compte Xtream : une requête par catégorie) ;
- seules les dernières catégories ouvertes restent en mémoire (environ 20 000 éléments) ;
- en arrière-plan, le reste du catalogue est mis en cache petit à petit (plus lentement pendant
  la lecture) ; un lien M3U est mis en cache en entier dès le téléchargement ;
- la **recherche** parcourt les catégories une par une dans le cache (et demande au serveur
  celles qui manquent) : elle couvre tout le catalogue sans tout garder en mémoire ;
- « Toutes les chaînes / tous les films » n'apparaît que pour les catalogues de 5 000 éléments
  ou moins ;
- le guide TV ne garde que la fenêtre de -1 h à +12 h, rangée par paquets lus à la demande ;
  avec un compte Xtream, il est téléchargé une fois toutes les chaînes en cache (en attendant,
  le programme est demandé chaîne par chaîne).

Test sur PC avec un faux serveur à 47 000 chaînes, 30 000 films et 8 000 séries : mémoire
JavaScript de 22 Mo à 3 Mo, accueil prêt en 0,2 s au lieu de 3,7 s.

## Configuration à distance (lien et identifiants IPTV)

Pour changer le lien M3U ou les identifiants Xtream **sans être devant la TV** : l'appli relit à
chaque démarrage un petit fichier JSON hébergé où tu veux, et propose le changement
(*Appliquer* · *Plus tard* · *Ignorer ce changement*). S'il n'y a encore aucune playlist, la
configuration est appliquée directement.

Contenu du fichier — **un seul flux** :

```json
{ "name": "Mon IPTV", "host": "http://serveur.com:8080", "username": "identifiant", "password": "motdepasse" }
```

ou un lien M3U : `{ "name": "Mon IPTV", "url": "http://serveur.com/get.php?username=…&password=…&type=m3u_plus" }`

**Plusieurs flux** (le flux actif est choisi par `active`) :

```json
{
  "active": "Principal",
  "playlists": [
    { "name": "Principal", "host": "http://serveur1.com", "username": "…", "password": "…" },
    { "name": "Secours", "url": "http://serveur2.com/get.php?username=…&password=…&type=m3u_plus" }
  ]
}
```

Chaque flux devient une playlist de l'appli, reconnue par son `name` : modifier les identifiants
de « Secours » ne touche qu'elle ; un flux retiré du fichier est retiré de l'appli ; les playlists
ajoutées à la main sur la TV ne sont jamais touchées. La proposition au démarrage résume les
changements (« Principal : identifiants modifiés · Secours ajouté »). Rien n'est proposé tant
que le fichier ne change pas. (`"epg": "https://…"` possible sur chaque flux.)

### Bascule vers le flux suivant en cas de panne

Avec plusieurs flux (fichier ou ajoutés à la main), si le flux actif ne marche plus — la
playlist ne se charge pas (serveur injoignable, identifiants refusés, abonnement expiré), une
chaîne échoue et le compte Xtream ne répond plus, ou 2 chaînes différentes échouent en moins
de 5 min — l'appli propose *Passer à « Secours »* · *Réessayer* · *Rester*, et **bascule toute
seule au bout de 10 s** si personne ne répond. La chaîne regardée est relancée sur le nouveau
flux. Désactivable dans **Paramètres → Lecture**.

**Où l'héberger :**
- **Gist secret** (le plus simple) : <https://gist.github.com> → *Create secret gist* avec un
  fichier `config.json` → bouton **Raw** → copie l'adresse **en retirant la partie après
  `/raw/`** qui contient l'identifiant de version, pour toujours lire la dernière :
  `https://gist.githubusercontent.com/<toi>/<id>/raw/config.json`. Tu le modifies ensuite depuis
  l'appli GitHub sur ton téléphone (le changement peut mettre jusqu'à 5 min à arriver).
  « Secret » = non répertorié : quiconque a l'adresse peut le lire, ne la partage pas.
- **Ton propre serveur** : n'importe quelle adresse qui renvoie ce JSON (idéalement en HTTPS,
  avec un nom de fichier long et aléatoire).

**Brancher l'appli sur le fichier** (une fois, lors d'une installation) :

```powershell
powershell -ExecutionPolicy Bypass -File .\install-tizen.ps1 -TvIp 192.168.1.50 -CertProfile monProfil -ConfigUrl "https://gist.githubusercontent.com/…/raw/config.json"
```

L'adresse est mémorisée dans `tviptv-config-url.txt` à côté du script, et n'est jamais envoyée
sur GitHub. Elle est aussi modifiable dans **Paramètres → Configuration à distance**.

## Si ça coince

- **« TV non connectée »** : mode développeur activé avec la bonne IP du PC, TV *redémarrée*
  (bouton d'alimentation maintenu), pare-feu Windows qui bloque `sdb` (port 26101).
- **« Check certificate error » (118, -12)** à l'installation : d'abord, Device Manager → clic
  droit sur la TV → **Permit to install applications**, puis relance le script. Sinon :
  certificat « Tizen » au lieu de « Samsung », ou DUID de la TV absent du certificat
  distributeur → recrée le profil (étape 6) avec la TV connectée.
- **L'appli disparaît après une mise à jour de la TV** : relance le script (étape 7).
- **La playlist ne charge pas** : vérifie l'adresse dans un navigateur sur le PC. Certains
  fournisseurs bloquent les TV Samsung ; essaie l'adresse `get.php?…&type=m3u_plus&output=ts`.
- **Une chaîne ne se lance pas** : Paramètres → *Identifiant du lecteur (User-Agent)* →
  essaie « VLC », « IPTV Smarters » ou « Par défaut (TV) ».

## Développer / tester sur PC

L'interface fonctionne dans Chrome (la vidéo passe alors par la balise `<video>`, donc pas de
HLS ni de `.ts`) :

```
cd tizen && python3 -m http.server 8080   # puis http://localhost:8080 (flèches, Entrée, Échap)
```

La playlist doit alors être servie avec les en-têtes CORS ; sur la TV, l'appli empaquetée
n'a pas cette restriction (`<access origin="*">` dans `config.xml`).

## Structure

```
tizen/
├── config.xml          identité de l'appli, permissions, accès réseau
├── index.html          page unique (+ plan vidéo AVPlay), charge le lanceur
├── css/app.css         interface 1920×1080
├── js/
│   ├── loader.js       lanceur : version du paquet ou mise à jour téléchargée
│   ├── files.js        liste des fichiers de l'appli (lanceur + build du paquet de mise à jour)
│   ├── ota.js          mise à jour à distance et configuration à distance au démarrage
│   ├── util.js         touches de la télécommande, stockage, formatage
│   ├── m3u.js          lecture de la playlist M3U au fil du téléchargement, rangée par catégorie
│   ├── xtream.js       API Xtream (catégories, contenu d'une catégorie, épisodes, guide court)
│   ├── epg.js          guide TV XMLTV lu au fil de l'eau (gzip compris), rangé par paquets
│   ├── catalog.js      catalogue chargé catégorie par catégorie (cache IndexedDB + mémoire limitée)
│   ├── player.js       lecteur AVPlay (ou <video> sur PC)
│   ├── ui.js           listes et grilles virtuelles, navigation, fenêtres
│   ├── player-screen.js écran de lecture
│   ├── app.js          état, chargement, rubriques, paramètres
│   ├── favorites.js    favoris, récentes, rapprochement par nom (Levenshtein)
│   └── failover.js     bascule vers le flux suivant en cas de panne
└── scripts/            installation sur la TV (Windows / macOS / Linux)
```
