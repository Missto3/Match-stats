# Nasadenie doma na Proxmox

Návod krok za krokom, ako spustiť aplikáciu Michal vs Marek na domácom serveri a sprístupniť ju cez Cloudflare tak, aby sa k nej dostal len Michal a Marek.

Celkovo to zaberie asi 45 minút. Robí sa to raz. Neskoršie aktualizácie sú dva príkazy (pozri koniec).

**Čo budeš potrebovať:**
- prístup do webového rozhrania Proxmoxu (`https://<ip-proxmoxu>:8006`),
- Gemini API kľúč z aistudio.google.com (ten, ktorý už máš),
- prihlásenie do GitHubu (účet Missto3),
- Cloudflare účet s doménou, ktorú tam už máš.

---

## 1. Kontajner v Proxmoxe

Aplikácia pobeží v Dockeri. Ak už máš v Proxmoxe kontajner alebo VM, kde beží Docker (napríklad s inými kontajnermi), použi ten a prejdi rovno na **krok 2**.

Inak vytvor nový LXC kontajner:

1. V Proxmoxe vľavo klikni na svoj server → **local** (úložisko) → **CT Templates** → **Templates**. Stiahni **debian-12-standard**.
2. Vpravo hore klikni **Create CT** a vyplň:
   - **General:** Hostname `stats`, nastav heslo pre roota. Nechaj zaškrtnuté **Unprivileged container**.
   - **Template:** debian-12-standard.
   - **Disks:** 8 GB.
   - **CPU:** 1 jadro.
   - **Memory:** 1024 MB, Swap 512 MB.
   - **Network:** IPv4 **DHCP**, alebo radšej **Static** (napríklad `192.168.1.50/24` a gateway tvojho routera), aby sa adresa nemenila.
   - Potvrď **Finish**.
3. Pred spustením vyber kontajner → **Options** → **Features** → **Edit** a zaškrtni **keyctl** aj **nesting**. Docker v LXC bez nich nefunguje.
4. Kontajner spusti (**Start**) a otvor **Console**. Prihlás sa ako `root`.
5. Zisti jeho IP adresu, budeš ju potrebovať:
   ```sh
   hostname -I
   ```

## 2. Docker

V konzole kontajnera (alebo cez SSH):

```sh
apt update && apt install -y curl git
curl -fsSL https://get.docker.com | sh
docker --version && docker compose version
```

Obe verzie sa majú vypísať. Ak Docker už máš, len over, či máš `git` (`git --version`).

## 3. Stiahnutie kódu z GitHubu

Repozitár je súkromný, takže server sa musí prihlásiť. Najjednoduchšie je token len na čítanie:

1. Na github.com (prihlásený ako Missto3) klikni na avatar vpravo hore → **Settings** → úplne dole **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Vyplň:
   - **Token name:** `stats-server`
   - **Expiration:** napríklad 1 rok
   - **Repository access:** *Only select repositories* → **Match-stats**
   - **Permissions** → **Repository permissions** → **Contents:** *Read-only*
3. **Generate token** a token si skopíruj. Začína sa na `github_pat_` a GitHub ti ho ukáže len raz.

Na serveri:

```sh
cd /opt
git clone https://Missto3@github.com/Missto3/Match-stats.git
```

Keď sa opýta na **Password**, vlož **token**, nie heslo k GitHubu. Aby si ho nemusel zadávať pri každej aktualizácii:

```sh
git config --global credential.helper store
```

(Pri ďalšom `git pull` ho zadáš ešte raz a potom si ho server zapamätá v `~/.git-credentials`.)

## 4. Nastavenie a prvé spustenie

```sh
cd /opt/Match-stats/app
cp .env.example .env
nano .env
```

V `nano` doplň za `GEMINI_API_KEY=` svoj kľúč (`AIza…`) a do `PLAYER_EMAILS=` e-maily, ktorými sa hráči prihlasujú cez Cloudflare (`michal:…@gmail.com,marek:…@gmail.com,pali:…,mato:…`). Vďaka tomu appka pri zápase píše „added by Mišo“ namiesto e-mailu. Ostatné nechaj tak. Ulož cez **Ctrl+O**, **Enter** a zavri cez **Ctrl+X**.

```sh
mkdir -p data && chown 1000:1000 data
docker compose up -d --build
docker compose logs -f
```

Prvý build trvá pár minút. V logoch má byť riadok `Uvicorn running on http://0.0.0.0:8000`. Logy zavrieš cez **Ctrl+C**, aplikácia beží ďalej.

**Test z domácej siete:** na počítači alebo mobile pripojenom na domácu Wi-Fi otvor `http://<ip-kontajnera>:8000`. Má sa ukázať stránka s prázdnymi zoznamami.

## 5. Nahratie doterajších zápasov

Raz, kým je databáza prázdna:

```sh
docker compose exec stats python -m app.cli import-csv import/matches.csv import/pingpong.csv
```

Má vypísať `NHL games imported: 1` a `Ping-pong matches imported: 2`. Obnov stránku a zápasy tam budú.

## 6. Cloudflare Tunnel (prístup z internetu)

Tunel spojí tvoju doménu s aplikáciou bez otvárania portov na routeri.

Otvor **one.dash.cloudflare.com** (Zero Trust) → **Networks** → **Tunnels**.

**A) Tunel už máš** (napríklad pre iné domáce služby):
1. Pri tuneli klikni **Configure** → **Public Hostname** → **Add a public hostname**.
2. **Subdomain:** `stats` (alebo čokoľvek), **Domain:** tvoja doména.
3. **Service:** Type **HTTP**, URL `<ip-kontajnera>:8000`.
4. **Save**.

**B) Tunel ešte nemáš:**
1. **Create a tunnel** → **Cloudflared** → názov `home` → **Save**.
2. Ako prostredie vyber **Docker**. Cloudflare ukáže príkaz s dlhým tokenom. Skopíruj si len token (text za `--token`).
3. Na serveri spusti:
   ```sh
   docker run -d --name cloudflared --restart unless-stopped cloudflare/cloudflared:latest tunnel --no-autoupdate run --token <TOKEN>
   ```
4. V Cloudflare sa tunel prepne na **Healthy**. Pokračuj **Next** a pridaj public hostname ako v časti A.

**Ešte nič neotváraj z internetu.** Najprv urob krok 7, inak by stránku mohol meniť ktokoľvek.

## 7. Cloudflare Access (prihlásenie len na zapisovanie)

Pozerať výsledky a fotky môže ktokoľvek s linkom. Pridávať, meniť, mazať, čítať fotky cez Gemini a vidieť históriu zmien sa dá len po prihlásení. Všetko to beží pod cestou `/edit`, takže Access chráni len túto cestu.

1. V Zero Trust → **Access** → **Applications** → **Add an application** → **Self-hosted**.
2. **Application name:** `Match stats edit`. **Session Duration:** napríklad *1 month*, aby ste sa nemuseli prihlasovať často.
3. **Application domain:** subdoména a doména z kroku 6 (napríklad `stats.tvojadomena.sk`) a do **Path** napíš `edit`.
4. **Next** → policy:
   - **Policy name:** `Zapisovatelia`
   - **Action:** Allow
   - **Include** → **Emails** → e-maily ľudí, ktorí môžu zapisovať
5. **Next** → pri **Identity providers** stačí **One-time PIN** (kód príde e-mailom), prípadne pridaj **Google**. **Save**.

Ak už máš Access aplikáciu na celú doménu (bez Path), zmaž ju, inak bude login pýtať aj na čítanie.

**Test** v anonymnom okne alebo na mobile s vypnutou Wi-Fi:
- `https://stats.tvojadomena.sk` sa otvorí bez prihlásenia vľavo hore je ikona panáčika (prihlásenie) a vpravo sivé **+**.
- `https://stats.tvojadomena.sk/edit/api/me` musí ukázať prihlásenie Cloudflare. Ak namiesto toho ukáže `Log in to change anything.`, Access na ceste `/edit` nie je nastavený.
- Po prihlásení sa vrátiš na stránku, panáčik je vyplnený a **+** zafarbené; pri zápasoch pribudne Edit a Delete. Ťuknutím na panáčika sa odhlásiš.

**Na plochu telefónu:** v Chrome menu ⋮ → **Pridať na plochu**, na iPhone v Safari **Zdieľať** → **Pridať na plochu**.

## 8. Hotovo, upratovanie

- Napíš Claudovi (alebo inému AI), že aplikácia beží. Starý Artifact na claude.ai sa potom môže zmazať.
- Port 8000 na routeri **neotváraj**. Prístup zvonka ide len cez tunel a Access.

---

## Aktualizácia, keď sa zmení kód

```sh
cd /opt/Match-stats/app
git pull
docker compose up -d --build
```

Dáta (databáza a fotky) sú v `app/data` a aktualizácia ich nezmaže.

## Záloha

Všetko dôležité je v `/opt/Match-stats/app/data`. Databáza je `stats.db`, fotky sú v `photos/`. Stačí kopírovať tento priečinok, napríklad cez zálohu celého kontajnera v Proxmoxe (**Backup** → **Backup now**, alebo naplánované zálohy v **Datacenter → Backup**).

## Keď niečo nejde

| Problém | Čo skúsiť |
|---|---|
| `docker compose up` skončí chybou pri builde | Pošli AI výpis z príkazu. |
| Stránka sa nenačíta na `http://<ip>:8000` | `docker compose ps` (beží?) a `docker compose logs --tail 50`. |
| Chyba „permission denied“ pri `data` | `chown -R 1000:1000 /opt/Match-stats/app/data` a `docker compose restart`. |
| Fotka sa neprečíta: „free limit is used up“ | Bezplatný limit Gemini. Počkaj a skús neskôr, alebo vyplň formulár ručne. |
| Fotka sa neprečíta: „no model called …“ | Google model premenoval. Zmeň `GEMINI_MODEL` v `.env` a spusti `docker compose up -d`. |
| Cloudflare hlási chybu 502 | Tunel nevidí aplikáciu. Skontroluj IP a port v public hostname a či aplikácia beží. |
| Docker v LXC vôbec nejde | V Proxmoxe zapni pri kontajneri **Features → keyctl a nesting** a reštartuj ho. |
