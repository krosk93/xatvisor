# XatVisor — visor interactiu de xats de WhatsApp

[![Build i publicació de la imatge Docker](https://github.com/krosk93/xatvisor/actions/workflows/docker.yml/badge.svg)](https://github.com/krosk93/xatvisor/actions/workflows/docker.yml)

Aplicació web autoallotjada per explorar exportacions de xats de WhatsApp. Puja un ZIP, tria entre diversos xats i navega pels missatges amb mitjans integrats (fotos, vídeos, GIF, adhesius, àudios i documents). Tot es guarda en un volum persistent i l'accés es protegeix amb una única contrasenya definida per variable d'entorn.

- Repositori: <https://github.com/krosk93/xatvisor>
- Imatge Docker: `ghcr.io/krosk93/xatvisor:latest` ([paquet a GHCR](https://github.com/krosk93/xatvisor/pkgs/container/xatvisor))
- Workflow de CI: [`.github/workflows/docker.yml`](.github/workflows/docker.yml)

## Funcionalitats

- **Pujada de ZIP** amb arrossament o selector de fitxers, títol opcional i barra de progrés. El ZIP pot contenir una carpeta arrel (per exemple `WhatsApp Chat - Exemple/`) o els fitxers a l'arrel.
- **Diversos xats**: cada ZIP es converteix en un xat independent; la llista lateral mostra títol, vista prèvia, data i recompte. Es poden **reanomenar** i **eliminar**.
- **Visor interactiu**:
  - bombolles agrupades per remitent, colors per participant i separadors de dia;
  - cerca per text (insensible a majúscules i accents), filtre per participant i filtre de només multimèdia;
  - salt directe a una data;
  - càrrega incremental per finestres (àgil fins i tot amb desenes de milers de missatges);
  - imatges i adhesius amb **visor ampliat (lightbox)** i descàrrega; vídeos, GIF animats i reproductor d'àudio; targetes per a documents;
  - format de WhatsApp (`*negreta*`, `_cursiva_`, `~ratllat~`, ```` ```codi``` ````, enllaços clicables);
  - missatges editats, suprimits, sistema, adjunts que falten i mitjans omesos;
  - mode clar i fosc, disseny responsive amb calaix lateral al mòbil.
- **Accés amb contrasenya (sense usuari)** definida amb `CHAT_PASSWORD`.
- **Persistència en volum nomenat**: els xats es desen a `/data` (`xatvisor-data`).
- **Secret de sessió generat automàticament** pel contenidor `tasca` de Docker Compose (`xatvisor-secret`).
- **Imatge precompilada a GHCR** mitjançant GitHub Actions; el `docker-compose.yml` no construeix res.
- **Docker** amb imatge basada en `node:22-alpine`, healthcheck i entrada que ajusta permisos del volum i baixa a l'usuari `node`.

## Inici ràpid amb Docker Compose

Requisits: Docker i Docker Compose v2. No cal tenir el codi font ni Node.js: n'hi ha prou amb el `docker-compose.yml` i un `.env`.

```bash
git clone https://github.com/krosk93/xatvisor.git
cd xatvisor
cp .env.example .env
# Edita .env: com a mínim defineix CHAT_PASSWORD
docker compose pull
docker compose up -d
```

Obre `http://localhost:3000` (o el port indicat a `HOST_PORT`), entra amb la contrasenya i puja un ZIP.

Què fa `docker compose up -d`:

1. Executa el contenidor **`tasca`** (`alpine:3.21`), que genera 32 bytes aleatoris en hexadecimal dins del volum `xatvisor-secret` (`/run/xatvisor/session_secret`). Si el secret ja existeix, no el sobreescriu.
2. Arrenca **`xatvisor`** amb la imatge `ghcr.io/krosk93/xatvisor:latest`, un cop `tasca` ha acabat correctament. L'aplicació llegeix el secret amb `SESSION_SECRET_FILE`.
3. Crea i munta els volums nomenats **`xatvisor-data`** (a `/data`) i **`xatvisor-secret`** (a `/run/xatvisor`, només lectura a l'aplicació).

No hi ha cap `build:` al `docker-compose.yml`: la imatge sempre es baixa de GHCR. Si el paquet de GHCR encara no existeix, executa abans el workflow de GitHub Actions (es dispara amb el primer `push` a `main`) o publica una etiqueta `v*`.

Si el paquet de GHCR és privat (per exemple, si el repositori és privat), autentica't abans de fer `pull`:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u krosk93 --password-stdin
```

Per aturar-ho: `docker compose down`. Els xats i el secret es conserven als volums nomenats. **No facis servir `docker compose down -v`** si vols conservar els xats: esborraria `xatvisor-data` i `xatvisor-secret`.

## Com actualitzar

```bash
docker compose pull
docker compose up -d
```

El volum `xatvisor-data` i el secret es mantenen. Si vols una etiqueta concreta en lloc de `latest`, canvia la imatge al `docker-compose.yml` per `ghcr.io/krosk93/xatvisor:1.0.0` (o una altra etiqueta publicada pel workflow).

## Docker sense Compose

```bash
docker pull ghcr.io/krosk93/xatvisor:latest

docker run -d \
  --name xatvisor \
  -p 3000:3000 \
  -e CHAT_PASSWORD="una-contrasenya-llarga" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -v xatvisor-data:/data \
  --restart unless-stopped \
  ghcr.io/krosk93/xatvisor:latest
```

Amb `docker run` no hi ha el contenidor `tasca`, per tant el secret s'ha de passar amb `SESSION_SECRET` (o l'aplicació en genera un d'efímer a cada inici, cosa que tanca les sessions en reiniciar). El volum pot ser un volum nomenat (`xatvisor-data:/data`) o un bind mount (`./data:/data`). L'entrypoint fa `chown` recursiu de `/data` a l'usuari `node` abans d'arrencar; si el volum és de només lectura, el contenidor no podrà escriure-hi.

## GitHub Actions i GHCR

El workflow [`.github/workflows/docker.yml`](.github/workflows/docker.yml) es dispara amb:

- `push` a `main`: executa els tests, construeix la imatge i la publica a GHCR amb les etiquetes `main`, `latest` i `sha-<commit>`.
- `push` d'etiquetes `v*` (per exemple `v1.0.0`): publica `1.0.0`, `1.0`, `1`, `sha-<commit>` i l'etiqueta de release.
- `pull_request` cap a `main`: executa els tests i construeix la imatge, sense fer push.
- `workflow_dispatch`: execució manual des de la pestanya **Actions**.

La imatge es publica a `ghcr.io/krosk93/xatvisor` amb el `GITHUB_TOKEN` del workflow (`permissions: packages: write`). Els tests (`npm ci && npm test`) s'executen abans del build; si fallen, no es publica res.

Per publicar una versió:

```bash
git tag v1.0.0
git push origin v1.0.0
```

Si el paquet de GHCR apareix com a privat, canvia'n la visibilitat a **Public** a GitHub → el teu perfil → **Packages** → `xatvisor` → **Package settings**, o fes `docker login ghcr.io -u krosk93` al servidor que hagi de fer `docker compose pull`.

## Variables d'entorn

| Variable | Per defecte | Descripció |
| --- | --- | --- |
| `CHAT_PASSWORD` | *(obligatòria)* | Contrasenya d'accés. Sense usuari. Si falta, el servidor no arrenca. |
| `SESSION_SECRET` | buit | Secret HMAC per signar la cookie de sessió. Si s'informa, té prioritat sobre `SESSION_SECRET_FILE`. Canviar la contrasenya invalida les sessions existents. |
| `SESSION_SECRET_FILE` | buit | Fitxer del qual llegir el secret de sessió. Docker Compose hi apunta `/run/xatvisor/session_secret`, generat per `tasca`. Si el fitxer no existeix o és buit, el servidor no arrenca. |
| `SESSION_TTL_DAYS` | `30` | Durada màxima de la sessió (1–3650 dies). |
| `DATA_DIR` | `./data` (local) / `/data` (Docker) | Directori on es guarden els xats i els fitxers temporals. |
| `PORT` | `3000` | Port d'escolta dins del contenidor. |
| `HOST` | `0.0.0.0` | Interfície d'escolta. |
| `COOKIE_SECURE` | `auto` | `auto` marca la cookie `Secure` si la petició arriba per HTTPS; `true`/`false` ho forcen. |
| `TRUST_PROXY` | `0` | `1` si hi ha un reverse proxy de confiança al davant (per `X-Forwarded-*` i `req.secure`). |
| `MAX_UPLOAD_MB` | `2048` | Mida màxima del ZIP pujat. |
| `MAX_EXTRACT_MB` | `4096` | Mida màxima total del contingut descomprimit. |
| `MAX_FILES` | `10000` | Nombre màxim de fitxers dins del ZIP. |
| `MAX_CHAT_TXT_MB` | `100` | Mida màxima del fitxer de text del xat. |

Amb Docker Compose, `HOST_PORT` (per defecte `3000`) és el port publicat al host; el contenidor sempre escolta al `3000` interior. Si no s'informa `SESSION_SECRET` ni `SESSION_SECRET_FILE`, l'aplicació genera un secret aleatori efímer i avisa per registre que les sessions es tancaran en reiniciar.

## Format del ZIP

El ZIP ha de contenir un fitxer de xat anomenat `_chat.txt` (si no existeix, es prova de detectar un altre `.txt` amb format de xat) i els fitxers adjunts amb el mateix nom que referencia el text. Format principal suportat (exportació catalana de WhatsApp):

```text
[1/2/25 09:30:00] ~ Anna: Hola!
[1/2/25 09:31:10] ~ Bernat: text d'exemple ‎<adjunt: 00000001-PHOTO-2025-01-01-10-30-00.jpg>
```

També s'accepten variants habituals amb coma, guionet, segons opcionals, any de 4 xifres i AM/PM. Es reconeixen:

- missatges multilínia i remitents amb `:` al nom;
- fitxers adjunts `‎<adjunt: nom>` (també `attached`/`attachment`), incloent documents amb metadades generades (`nom.pdf • ‎3 pàgines ‎`);
- marques `‎<Aquest missatge s'ha editat>`, missatges suprimits, avisos de sistema i mitjans omesos (`Imatge omesa`, `vídeo omès`, etc.);
- caràcters bidi invisibles i el prefix `~ ` dels contactes.

Un ZIP = un xat. Els fitxers que no es refereixen als missatges (llevat dels ocults del sistema com `.DS_Store` o `__MACOSX`) s'ignoren. Els noms de fitxer es comparen sense distingir majúscules i normalitzant Unicode, de manera que també funciona si el ZIP ve d'un macOS amb noms descompostos o sense el flag UTF-8.

## Volums i estructura de dades

Docker Compose crea dos volums nomenats (no són bind mounts):

| Volum | Contingut |
| --- | --- |
| `xatvisor-data` | Xats i mitjans pujats. Muntat a `/data` del contenidor `xatvisor`. |
| `xatvisor-secret` | Fitxer `session_secret` generat per `tasca`. Muntat a `/run/xatvisor` (només lectura a `xatvisor`). |

```text
/data
├── chats/
│   └── <id>/
│       ├── meta.json       # títol, estadístiques, participants, índex de mitjans
│       ├── messages.json   # missatges normalitzats
│       ├── chat.txt        # text original (còpia de seguretat)
│       └── media/          # fitxers adjunts referenciats (m0001.jpg, m0002.webp, …)
└── tmp/                    # pujades en curs; es neteja en arrencar
```

La importació es fa en un directori temporal dins de `chats/` i es renombra al nom final quan tot ha acabat; si alguna cosa falla, no deixa cap xat a mitges. Els noms originals es conserven a `meta.json` per mostrar-los i per a les descàrregues.

Operacions útils:

```bash
docker volume ls | grep xatvisor
docker volume inspect xatvisor-data
# còpia de seguretat del volum de dades
docker run --rm -v xatvisor-data:/origen:ro -v "$PWD":/desti alpine:3.21 \
  tar czf /desti/xatvisor-data.tgz -C /origen .
# esborrar-ho tot (xats i secret; les sessions i els xats es perden)
docker compose down -v
```

## Contrasenya i seguretat

- Login només amb contrasenya; la comparació és en temps constant i el límit d'intents és de 5 fallades per IP cada 10 minuts (bloqueig de 5 minuts).
- Cookie de sessió `HttpOnly`, `SameSite=Lax`, signada amb HMAC-SHA256 i amb caducitat; el payload inclou una empremta de la contrasenya per invalidar sessions si es canvia.
- Totes les rutes de dades (xats, mitjans, pujada, esborrat) requereixen sessió. Les peticions que modifiquen dades exigeixen la capçalera `X-Requested-With: xatvisor` (protecció CSRF; no es permet CORS).
- CSP restrictiva, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` i `Referrer-Policy: no-referrer`.
- El text dels missatges s'escapa sempre; el format de WhatsApp es converteix en HTML segur i no s'executa cap HTML/script provinent del xat.
- Només es serveixen en línia tipus d'imatge/àudio/vídeo i PDF; la resta (HTML, SVG, JS, ZIP, etc.) es lliuren com a descàrrega adjunta.
- Extracció de ZIP amb protecció contra *zip-slip* (rutes absolutes, `..`, enllaços simbòlics), límit de nombre de fitxers i de mida descomprimida, i rebuig de ZIP xifrats.
- Els fitxers es guarden amb noms generats (`m0001.ext`) i el servidor només serveix els que figuren a l'índex del xat.
- El secret de sessió generat per `tasca` té 32 bytes d'entropia (64 caràcters hexadecimals), permisos `600` i propietari l'UID `1000` (`node`). Es crea una sola vegada; per rotar-lo, esborra el volum `xatvisor-secret` i torna a aixecar el compose (les sessions existents s'invaliden).

Per exposar-ho a Internet, posa un reverse proxy amb HTTPS al davant (Nginx, Caddy, Traefik…), activa `TRUST_PROXY=1` i `COOKIE_SECURE=true`, i recorda apujar els límits de cos de petició i timeouts del proxy si penses pujar ZIP molt grans (diversos GB). Els ZIP es reben en streaming a disc, però la durada de la petició pot ser llarga.

## Desenvolupament local

Requisits: Node.js 20 o superior (provat amb Node 22).

```bash
git clone https://github.com/krosk93/xatvisor.git
cd xatvisor
npm install
CHAT_PASSWORD=contrasenya-de-prova SESSION_SECRET=secret-de-prova npm start
# o per desenvolupar amb recàrrega:
CHAT_PASSWORD=contrasenya-de-prova SESSION_SECRET=secret-de-prova npm run dev
```

Obre `http://localhost:3000`. Les dades locals es guarden a `./data` (o a `DATA_DIR`).

### Tests

```bash
npm test
```

Inclou tests del parser, de la configuració, de l'autenticació, de ZIP (incloent noms UTF-8 de macOS, *zip-slip* i límits) i de l'API (pujada, límits, mitjans, rangs, persistència, reanomenat i esborrat) amb xats sintètics. El workflow de GitHub Actions executa aquests tests abans de construir la imatge.

## Estructura del projecte

```text
.github/workflows/docker.yml   # tests, build i publicació de la imatge a GHCR
src/
  server.js       # arrencada HTTP i tancament ordenat
  app.js          # rutes Express, middleware de seguretat, login, API i mitjans
  config.js       # lectura i validació de variables d'entorn (inclòs SESSION_SECRET_FILE)
  auth.js         # contrasenya, sessions HMAC, cookies i límit d'intents
  parser.js       # parser d'exportacions de WhatsApp i classificació de mitjans
  zip.js          # extracció segura de ZIP amb límits
  importer.js     # importació atòmica, títol automàtic, indexació de mitjans
  store.js        # lectura/escriptura de xats al directori de dades
public/
  index.html, app.js, styles.css, favicon.svg
  login.html, login.js
test/             # tests amb node:test (fixtures sintètiques)
Dockerfile, docker-entrypoint.sh, docker-compose.yml, .env.example
```

## Notes i límits

- Els timestamps dels xats no porten zona horària; es tracten com a hora de rellotge local de l'exportació i es mostren tal qual, sense desplaçaments pel fus horari del navegador.
- Els xats amb més de 100 MB de text o més de 10.000 fitxers poden requerir apujar `MAX_CHAT_TXT_MB`, `MAX_FILES` o `MAX_EXTRACT_MB` (i `MAX_UPLOAD_MB`).
- El visor no envia res a serveis externs: tot el CSS, el JavaScript i les icones són locals.
- Els àudios `.opus` i els vídeos `.mp4` es reprodueixen amb els còdecs suportats pel navegador; alguns còdecs minoritaris (per exemple `.was` o còdecs de vídeo no suportats) es mostren com a fitxer descarregable.
- El `docker-compose.yml` està pensat per a una sola instància de l'aplicació sobre els volums `xatvisor-data` i `xatvisor-secret`.
