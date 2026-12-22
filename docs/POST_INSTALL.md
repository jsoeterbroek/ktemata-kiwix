# Kiwix install

This repository installs the library, its admin and the optional AI on a Ktemata device. The
hardware, OS, display, power path, hotspot and desktop are installed by the
[Ktemata device installer](https://github.com/jsoeterbroek/ktemata); run that first.

```bash
sudo ./scripts/install_kiwix.sh                  # Kiwix on :8080, admin on :8081
sudo ./scripts/install_kiwix.sh --sample         # + one small ZIM
sudo ./scripts/install_kiwix.sh --ai             # + Ollama and KiwixRAG
./scripts/install_kiwix.sh --dry-run             # print the steps
```

Options: `--zim-dir`, `--port`, `--admin-port`, `--admin-bind`, `--admin-user`, `--admin-pass`,
`--no-admin`, `--custom-index FILE`, `--no-custom-index`, `--sample`, `--ai`, `-y`, `-n`.

The installer is idempotent. It keeps the ZIM directory, the admin credentials and the AI
configuration on re-runs.

## What it installs

| Item | Path |
|---|---|
| ZIM library | `/srv/kiwix/zim` |
| Kiwix state, `library.xml` | `/var/lib/kiwix` |
| `kiwix-library` index helper | `/usr/local/bin/kiwix-library` |
| `kiwix.service` | `/etc/systemd/system/kiwix.service` |
| Welcome page | `/usr/local/share/ktemata/kiwix-index.html` |
| Admin | `/usr/local/bin/ktemata-admin` + `/usr/local/share/ktemata/admin` |
| Admin service | `/etc/systemd/system/ktemata-admin.service` |
| Credentials | `/etc/ktemata/admin.conf` (0600, root) |
| AI (optional) | `/etc/ktemata/ai.conf`, `/usr/local/bin/ktemata-ai` |

Ports: **8080** library, **8081** admin. The admin binds `0.0.0.0` by default so the hotspot can
reach it; use `--admin-bind 127.0.0.1` for a single-user device.

## Admin

Open `http://<device>:8081/` and sign in with the credentials from
`/etc/ktemata/admin.conf`. Basic auth protects every route, and the password file is root-only.

The page shows storage, archives, power/UPS, case temperature and display brightness, plus two
information boxes:

- **Categories**: titles per category, counted from the `_category:` tags in `library.xml`, so
  the numbers match what the reader shows after the last rebuild. `kiwix-library` files
  Wikibooks, Wikisource and Wikiversity under Wikipedia (`CATEGORY_MERGE`);
- **System**: the host name and hardware release, the device's date, weekday, time, timezone,
  uptime, clock sync (NTP or RTC), OS and load. The time is the device's, not the browser's. The
  release is one line, e.g. `R7`, in `/etc/ktemata/release`; without the file only the host
  name shows.

It can:

- **upload** archives in resumable 8 MiB chunks (`.zim.part`, header check, free-space check);
- **discard** an interrupted upload;
- **turn the display off or on** under the brightness slider (backlight `bl_power`; the level is
  kept). The touchscreen still takes touches while dark, and a reboot turns it back on;
- **start / stop / restart** `kiwix.service`;
- **rebuild the index** (`kiwix-library` + restart) and flag a stale `library.xml`.

The page no longer lists or deletes archives. Remove one over SSH (`sudo rm /srv/kiwix/zim/NAME.zim`)
and press **Rebuild index & restart**.

Uploading does not publish by itself: kiwix-serve reads `library.xml` at start, so press
**Rebuild index & restart**.

## AI (optional)

`--ai` runs [`scripts/install_ai.sh`](../scripts/install_ai.sh), which installs Ollama, a small
generation model and an embedding model, KiwixRAG, the `ktemata-ai` CLI and an ingest timer. Ollama
stays on localhost. Models are about 2 GB; the first pull needs internet. See
[`OFFLINE_AI.md`](OFFLINE_AI.md).

## ZIMs

Download from <https://download.kiwix.org/zim/> or upload through the admin. The full library is
833 GiB; choose a set that fits the two 512 GB drives. `scripts/zim.py` prints a table of the
library and can verify checksums; it expects `libzim` (`pip install libzim`).

## Verify and troubleshoot

```bash
systemctl status kiwix.service ktemata-admin.service
curl -I http://127.0.0.1:8080/
curl -u "$(sed -n 's/^KTEMATA_ADMIN_USER=//p' /etc/ktemata/admin.conf)":\
"$(sed -n 's/^KTEMATA_ADMIN_PASSWORD=//p' /etc/ktemata/admin.conf)" \
     http://127.0.0.1:8081/healthz
journalctl -u kiwix.service -u ktemata-admin.service -n 50 --no-pager
```

- **Library empty:** `library.xml` is absent; upload a ZIM and rebuild.
- **Admin 401:** re-read `/etc/ktemata/admin.conf`; the password is generated once.
- **Admin cannot write:** check `/srv/kiwix/zim` and `/var/lib/kiwix` ownership, and the unit's
  `ReadWritePaths`.
- **Re-run:** `sudo ./scripts/install_kiwix.sh` is safe; it does not reset credentials.

## Licence

Software MIT; prose and the admin UI CC BY-SA 4.0. Kiwix, ZIM archives, Ollama and KiwixRAG keep
their own licences.
