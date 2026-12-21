# ktemata-kiwix

The Kiwix library stack for [Ktemata](https://ktemata.org): the ZIM server, the browser admin for
uploading and indexing archives, and the optional offline AI. It is a separate repository from the
Ktemata hardware project.

- **`kiwix-serve` on :8080** — the library the device and its hotspot serve.
- **Admin on :8081** — upload ZIMs, rebuild `library.xml`, restart Kiwix, titles per category,
  device clock and uptime, power/UPS and display state.
- **Offline AI (optional)** — Ollama + KiwixRAG, installed by `install_ai.sh`.
- **ZIM tooling** — `zim.py` for the library table, `ktemata-ai.py` for document and ZIM questions.

## Install

The device OS, display, power path, hotspot and desktop are prepared by the
[Ktemata device installer](https://github.com/jsoeterbroek/ktemata). Then:

```bash
git clone https://github.com/jsoeterbroek/ktemata-kiwix.git
cd ktemata-kiwix
sudo ./scripts/install_kiwix.sh                 # Kiwix + admin on :8080 / :8081
sudo ./scripts/install_kiwix.sh --sample        # + one small ZIM
sudo ./scripts/install_kiwix.sh --ai            # + Ollama / KiwixRAG
./scripts/install_kiwix.sh --dry-run            # print the steps
```

The installer is idempotent. It creates `/srv/kiwix/zim`, `/var/lib/kiwix`,
`/etc/ktemata/admin.conf`, `kiwix.service` and `ktemata-admin.service`, and leaves the ZIMs and
credentials in place on re-runs. `--help` lists the paths and ports.

The full install and operating notes are in [`docs/POST_INSTALL.md`](docs/POST_INSTALL.md); the AI
model and hardware notes are in [`docs/OFFLINE_AI.md`](docs/OFFLINE_AI.md).

## Admin

`http://<device>:8081/` — credentials in `/etc/ktemata/admin.conf`, Basic auth on every route.
It shows storage, the titles per category in `library.xml`, the device's date, time, timezone and
uptime, flags a stale index, uploads in resumable 8 MiB chunks, starts/stops/restarts
`kiwix.service`, rebuilds the index, and shows the battery/UPS state and display brightness. Uploading alone does not publish: press
**Rebuild index & restart** (deliberate, so a large upload does not restart a library someone is
reading).

## Development

```bash
python3 scripts/test_ktemata_admin.py
python3 scripts/test_ktemata_ai.py
python3 scripts/test_kiwixrag_query.py
bash -n scripts/install_kiwix.sh
```

## Licence

Software MIT; prose, drawings and the admin UI CC BY-SA 4.0. See [`LICENSE`](LICENSE) and
[`LICENSE-CONTENT`](LICENSE-CONTENT). Kiwix, ZIM archives and the KiwixRAG project keep their own
licences.
