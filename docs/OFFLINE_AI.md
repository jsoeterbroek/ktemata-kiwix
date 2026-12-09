# Offline AI

Ktemata answers questions from its own documents and from ZIM archives without an internet
connection. The stack is deliberately split:

- **Ollama** runs a quantised instruction model on the Pi and listens on `127.0.0.1:11434`.
- **ktemata-ai** extracts text from documents, chunks it, embeds the chunks through Ollama, and
  stores them in a SQLite index. `ask` retrieves chunks and answers from them only.
- **KiwixRAG** builds a separate vector index for ZIM archives with sentence-transformers (BGE)
  and ChromaDB. `zim-ask` retrieves chunks from that index and uses the same local Ollama model
  to answer.

KiwixRAG is by [brunuff](https://github.com/brunuff/KiwixRAG). The installer clones it at install
time; its source is not vendored here.

Nothing is exposed on the LAN by the AI itself. The CLI is local, and the existing library admin
on `:8081` gains one **Ask** form with a Documents/ZIM source selector, and **AI index** controls
for each ZIM archive.

This is a separate install because it downloads models and changes the memory/thermal profile.
The base [`install_ktemata.sh`](POST_INSTALL.md) stays the same unless you pass `--ai`.

## What gets read

The document roots are:

```
/var/lib/kiwix          # Kiwix state and any documents you put here
/srv/kiwix/zim          # the ZIM library directory
```

Text is extracted recursively from:

| Extension | How |
|---|---|
| `.txt`, `.md`, `.markdown`, `.rst`, `.log`, `.csv`, `.tsv`, `.json` | read as text |
| `.html`, `.htm` | HTML parser, scripts/styles dropped |
| `.xml` | tags stripped |
| `.pdf` | `pdftotext` (`poppler-utils`) |
| `.epub` | every XHTML/HTML member |
| `.docx` | `word/document.xml` |
| `.odt` | `content.xml` |

Hidden files and names are skipped, as are files larger than `AI_MAX_FILE_MB` (default 50).

**ZIM is not part of the document index.** A `.zim` is a compressed archive with its own article
store. KiwixRAG indexes it separately, next to the archive, and `zim-ask` reads that index. The
normal six-hour `ktemata-ai ingest` timer does not rebuild ZIM indexes.

### Why `ingest` may report only one document

`/var/lib/kiwix/zim-text/` is not a cache created from your ZIM library. It holds extracted or
normalized documents that `ingest` treats as ordinary files. A file such as
`00001-the_knowledge_dartnell.html-9e608d8c.html` can be a PDF converted to HTML with
`pdf2htmlEX`; it is not a converted ZIM.

Consequently:

- `ingest` skips every `.zim` archive.
- `ingest --force` re-embeds only the existing documents; it does not expand ZIM articles.
- A report like `1 document(s) / 535 chunk(s)` means the document index contains one extracted
  file, not one indexed archive.

The archives are answered from KiwixRAG indexes built off-device; see
[ZIM indexes](#zim-indexes-built-off-device). `zim-index` on the device only reports which
archives have one. Do not dump every archive to HTML just to make `ingest` see it: that duplicates
the ZIM contents and bypasses the ZIM-specific index. If raw HTML is needed for inspection, use
`zimdump dump` one archive at a time:

```bash
sudo zimdump dump --dir=/tmp/book-html --ns=A -- /srv/kiwix/zim/book.zim
```

## Hardware and expectations

A Pi 5 with **8 GB** is the reference. Defaults:

| Component | Default | Approx. download | Memory |
|---|---|---|---|
| generation model | `llama3.2:3b` (Q4) | ~2 GB | ~2.5 GB |
| document embeddings | `nomic-embed-text` (Ollama) | ~274 MB | ~0.5 GB |
| KiwixRAG dependencies | sentence-transformers, ChromaDB, torch | ~1.5 GB | ~1 GB during indexing |
| KiwixRAG embeddings | `BAAI/bge-base-en-v1.5` | ~110 MB | ~0.5 GB |
| document index | SQLite in `/var/lib/ktemata-ai/` | — | grows with text |

Expect a few tokens per second on CPU. `--model llama3.2:1b` is faster and weaker; `qwen2.5:3b`
is another 3B option. ZIM indexing is CPU-heavy and can take from minutes for a small book ZIM to
hours for a large Wikipedia archive. The index build writes checkpoints every batch and can be
interrupted.

Plan for roughly **5 GB** of free space before the first install: Ollama models, the KiwixRAG
Python environment, the BGE model, and the document index.

## Install

Run the separate installer directly:

```bash
sudo ./scripts/install_ai.sh --yes
```

Or let the main installer do it at the end:

```bash
sudo ./scripts/install_ktemata.sh --ai
```

Options:

```bash
sudo ./scripts/install_ai.sh --model llama3.2:1b
sudo ./scripts/install_ai.sh --no-models --no-ingest     # offline, preloaded
sudo ./scripts/install_ai.sh --no-service                # no six-hour document timer
sudo ./scripts/install_ai.sh --ingest-dir /srv/docs       # repeatable
sudo ./scripts/install_ai.sh --no-kiwixrag                # documents only
./scripts/install_ai.sh --dry-run                         # no root, no changes
```

What it does:

1. installs `python3-numpy`, `python3-venv`, `poppler-utils`, `zim-tools`, `git`, `curl`,
   `ca-certificates`, `zstd`;
2. installs Ollama with the official installer if `ollama` is absent, and enables
   `ollama.service`;
3. pulls the embedding and generation models through Ollama's API (skip with `--no-models`);
4. installs `/usr/local/bin/ktemata-ai` and `/etc/ktemata/ai.conf`;
5. clones [brunuff/KiwixRAG](https://github.com/brunuff/KiwixRAG) into
   `/opt/ktemata-ai/kiwixrag`, creates its own venv, installs the CPU-only
   `torch==2.15.0+cpu` from the PyTorch CPU index, then
   `sentence-transformers`/`chromadb`/`tiktoken` with
   [`kiwixrag-constraints.txt`](../scripts/kiwixrag-constraints.txt), and warms the BGE model;
6. updates the library admin UI and server with the unified **Ask** form (Documents or ZIM
   source) and the **AI index** column, restarting `ktemata-admin.service` if installed;
7. runs the first `ktemata-ai ingest` (skip with `--no-ingest`);
8. installs and enables `ktemata-ai-ingest.timer` for a document re-index every six hours.

A re-run is idempotent. An existing `/etc/ktemata/ai.conf` is the source of truth: the installer
uses its models and roots instead of the flags, and only appends missing KiwixRAG keys. Edit the
file to change them. The KiwixRAG checkout follows the `main` branch unless `AI_KIWIXRAG_REF` is
set for the installer run.

The upstream project describes itself as a work in progress. There is no release to pin, so the
installer follows the configured branch and constrains `chromadb`/`sentence-transformers` with
`scripts/kiwixrag-constraints.txt`; re-running it updates the checkout and reuses the venv.

## Configuration

`/etc/ktemata/ai.conf`, mode `0644` (it contains no secrets):

```bash
AI_MODEL=llama3.2:3b
AI_EMBED_MODEL=nomic-embed-text
AI_OLLAMA_URL=http://127.0.0.1:11434
AI_INGEST_DIRS="/var/lib/kiwix /srv/kiwix/zim"
AI_DB=/var/lib/ktemata-ai/index.sqlite3
AI_CHUNK_CHARS=1200
AI_CHUNK_OVERLAP=200
AI_TOP_K=4
AI_MAX_FILE_MB=50
AI_ZIM_MODEL=llama3.2:3b
AI_ZIM_HOME=/srv/kiwix/zim
AI_ZIM_TOP_K=6
AI_KIWIXRAG_DIR=/opt/ktemata-ai/kiwixrag
AI_KIWIX_USER=ktemata
```

| Key | Meaning |
|---|---|
| `AI_MODEL` | Ollama model used to answer document questions |
| `AI_EMBED_MODEL` | Ollama embedding model; changing it requires `ingest --force` |
| `AI_OLLAMA_URL` | API endpoint, localhost by default |
| `AI_INGEST_DIRS` | space-separated document roots; paths must not contain spaces |
| `AI_DB` | SQLite document index |
| `AI_CHUNK_CHARS` | target document chunk size in characters |
| `AI_CHUNK_OVERLAP` | overlap for long document paragraphs |
| `AI_TOP_K` | document chunks retrieved per question |
| `AI_MAX_FILE_MB` | skip larger documents |
| `AI_ZIM_MODEL` | Ollama model for ZIM answers |
| `AI_ZIM_HOME` | directory containing `*.zim`; used by `zim-ask` and the `zim-index` status |
| `AI_ZIM_TOP_K` | KiwixRAG chunks retrieved per ZIM question |
| `AI_KIWIXRAG_DIR` | KiwixRAG checkout and its `venv` |
| `AI_KIWIX_USER` | owner/group of a completed index, so the admin can open Chroma |

The file is sourced by the installer when it exists, so keep it root-owned and not writable by
group/other (`chmod 644`, `chown root:root`).

## Use

```bash
ktemata-ai status                 # models, document counts, ZIM index counts, Ollama state
ktemata-ai ingest                 # add/update changed documents, prune deleted ones
sudo ktemata-ai ingest --force    # re-embed every document
ktemata-ai search "keyword"       # closest document chunks, no model
ktemata-ai ask "What does the manual say about charging?"
ktemata-ai ask "..." --json       # {answer, sources, model}

ktemata-ai zim-index --json      # which archives have an index (builds happen off-device)
ktemata-ai zim-ask --zim /srv/kiwix/zim/book.zim "What does the book say about cooking?"
```

`ingest` hashes each document and only embeds changed content. `--root DIR` overrides the
configured roots for one run; `--limit N` bounds a first test.

### ZIM indexes (built off-device)

`zim-ask` reads a Chroma index stored beside the archive:

```
/srv/kiwix/zim/book.zim
/srv/kiwix/zim/book_<8-char-md5>_rag_index/
```

Ktemata does not build these. A full index keeps the Pi at full load for hours — the 615 MB
post-disaster ZIM is ~49k chunks at 500 characters — and halts it under the sustained draw. The
build runs on a workstation with [Alexandria](https://github.com/jsoeterbroek/alexandria), which
reuses a pinned KiwixRAG checkout, chunks HTML, text and PDF entries (PDF text through `pypdf`),
embeds with `BAAI/bge-base-en-v1.5` and writes the collection the device expects
(`kiwix_chunks`):

```bash
# on the workstation; the ZIM can sit on the data disk
make rag ZIM=/Volumes/Data/ZIM/book.zim
make rag ZIM=/Volumes/Data/ZIM/book.zim RAGFLAGS="--rag-match-text biennial"
```

Alexandria prints the copy, ownership and status commands; the index directory name is derived
from the *device* ZIM path:

```bash
rsync -a book_<hash>_rag_index/ ktemata@ktemata-wifi:/srv/kiwix/zim/book_<hash>_rag_index/
ssh ktemata@ktemata-wifi 'sudo chown -R ktemata:kiwix /srv/kiwix/zim/book_<hash>_rag_index'
```

On the device only the state is readable:

```bash
ktemata-ai zim-index --zim /srv/kiwix/zim/book.zim   # chunk count, or "not indexed"
ktemata-ai zim-index --json
```

The admin's **AI index** column shows the same state, read from `metadata.json`; there is no build
button. A replaced archive makes its index **stale**: `zim-index` compares the fingerprint the
indexer recorded, `zim-ask` warns, and the admin badge turns **Stale** (cheap mtime check). Rebuild
and copy again. Portability rests on two fixed points: the collection is always `kiwix_chunks`, and
Alexandria pins `chromadb` to the version the device runs. Scanned PDFs without a text layer
contribute no chunks. `--rag-match`, `--rag-match-text` and `--rag-limit` select a subset, which
replaces the archive's index with the selected entries only.

### ZIM questions

`zim-ask` embeds the question with the same BGE model, retrieves the closest chunks from Chroma,
and asks the Ollama model to answer from those chunks only. It prints the article title, href and
chunk for each source.

```bash
ktemata-ai zim-ask --zim /srv/kiwix/zim/book.zim "What are the benefits of cooking food?"
ktemata-ai zim-ask --zim /srv/kiwix/zim/book.zim "..." --top 8
ktemata-ai zim-ask --zim /srv/kiwix/zim/book.zim "..." --json

# search every complete index
ktemata-ai zim-ask "What are the benefits of cooking food?"
```

Omit `--zim` to search all complete KiwixRAG indexes. The helper embeds the question once,
queries each Chroma collection, merges the candidates by embedding distance and sends the best
`--top` chunks to the model. A shell glob such as `--zim *.zim` does not work: the shell expands it
into several paths, while `--zim` takes one archive.

The index is per archive; `--zim` is required when `AI_ZIM_HOME` contains more than one `.zim`.
If the index is missing, build it first. The answer is only as good as the retrieved chunks: a
single very large article is split into KiwixRAG chunks (500 characters, 50 overlap), and
`AI_ZIM_TOP_K` controls how many are sent to the model.

### From the library admin

`http://<device>:8081/` has:

- **Ask** for documents or indexed ZIMs. One source selector chooses **Documents**, one
  KiwixRAG archive, or **All indexed ZIMs**; one input and one **Ask** button call `ask --json` or
  `zim-ask --json` and list the matching document paths or ZIM article titles/chunks.
- **AI index** badges in each ZIM row: **Indexed** (green), **Not indexed** (yellow), or
  **Unavailable** (red, KiwixRAG missing). There are no build controls: indexes are built
  off-device with [Alexandria](https://github.com/jsoeterbroek/alexandria) and copied in.
- **Size**, **Modified**, **Index** and **AI index** headers sort the archive table.

The single **Ask** form uses the SQLite document index for **Documents** and the selected
KiwixRAG Chroma index for a ZIM. The CLI remains `ktemata-ai ask` / `ktemata-ai zim-ask`.

The admin page is protected by HTTP Basic auth, but there is no TLS. Keep it on the hotspot or a
trusted LAN, or bind it to loopback and use an SSH tunnel.

## Re-indexing

The timer runs the service at boot + 5 minutes and every 6 hours:

```bash
systemctl list-timers ktemata-ai-ingest.timer
systemctl status ktemata-ai-ingest
journalctl -u ktemata-ai-ingest -f
sudo systemctl start ktemata-ai-ingest     # documents now
```

ZIM indexes are not on this timer, and the device never builds one. After replacing an archive,
rebuild its index on the workstation (`make rag ZIM=...` in Alexandria) and copy the directory in
again; see [ZIM indexes](#zim-indexes-built-off-device).

A large document index can take a while; the service has a one-hour start timeout. Re-run
`ktemata-ai ingest` by hand to see progress.

## Offline models

`--no-models` skips the Ollama downloads. To move Ollama models to an isolated box, pull them on a
connected machine with the same Ollama version, then copy the model store:

```bash
# connected machine
ollama pull llama3.2:3b
ollama pull nomic-embed-text

# Ktemata (service store)
sudo systemctl stop ollama
sudo rsync -a /path/to/models/ /usr/share/ollama/.ollama/models/
sudo chown -R ollama:ollama /usr/share/ollama/.ollama/models
sudo systemctl start ollama
ollama list
```

Then run the installer with `--no-models` (and `--no-ingest` if you want to start the index later).

KiwixRAG also needs its Python wheels and the BGE model. On a connected machine, run the installer
once (or `pip install -r /opt/ktemata-ai/kiwixrag/requirements.txt` inside its venv) and let
`sentence-transformers` download `BAAI/bge-base-en-v1.5`. The installer pins `HF_HOME` to
`/opt/ktemata-ai/kiwixrag/.cache/huggingface`; copy that directory with the KiwixRAG checkout to
the isolated box. `--no-models` skips the warm-up but does not remove an existing model cache.

## Security and limits

- Ollama binds `127.0.0.1`; no API port is opened on the LAN.
- KiwixRAG's dependencies and the BGE model are downloaded from PyPI/Hugging Face at install time.
  At runtime `zim-ask` reads Chroma, embeds the question and calls Ollama; nothing listens.
- The admin page is authenticated; the AI routes are under the same auth.
- The document ingest service runs as root because it reads the library and writes the index. It is
  `ProtectSystem=strict` with only the index directory writable.
- The model can be wrong. Both prompts restrict it to the retrieved sources and print them; always
  check the cited document path or ZIM article/chunk for a factual answer.
- PDFs are indexed from their text layer (`pypdf`) on the workstation; OCR-free scans have no
  text layer and contribute no chunks. A ZIM whose only entries are scans produces no chunks;
  inspect it with `zimdump info` / `zimdump list --details`.
- KiwixRAG's deduplication is per article in its own retriever; `zim-ask` uses the raw
  distance-ranked top-k so a single large article still contributes several chunks.

## Uninstall

```bash
sudo systemctl disable --now ktemata-ai-ingest.timer
sudo rm -f /etc/systemd/system/ktemata-ai-ingest.{service,timer}
sudo systemctl daemon-reload
sudo rm -f /usr/local/bin/ktemata-ai /etc/ktemata/ai.conf
sudo rm -rf /var/lib/ktemata-ai /opt/ktemata-ai
# optional: remove Ollama itself
sudo systemctl disable --now ollama
```

ZIM indexes live beside the archives as `<stem>_<hash>_rag_index/`; remove them with the archives
or delete those directories explicitly. The old `llm`/`llm-tools-kiwix` venv is not used by this
version; if `/usr/local/bin/llm` points at `/opt/ktemata-ai/venv/bin/llm`, remove the symlink and
the old venv.

## Credits

ZIM retrieval uses [KiwixRAG](https://github.com/brunuff/KiwixRAG) by brunuff, cloned at install
time. Its upstream README describes the project as work in progress. The chunker, BGE
embeddings and Chroma store remain upstream's; Ktemata adds direct `zimdump` enumeration, the
metadata writer, the headless query wrapper, the CLI, the on-demand systemd unit, and the admin
controls.

The document index, prompts, CLI and admin integration are part of Ktemata.

## Verified

The document CLI and the unified admin **Ask** form were exercised against a fake Ollama endpoint
and headless Chromium. The **AI index** column and the Documents/ZIM source selector were driven in
headless Chromium against a fake `ktemata-ai` with a sample archive. The KiwixRAG path was exercised on Debian 13
arm64 with a venv containing `sentence-transformers`, `chromadb` and `torch`. With the 4.4 MB
`wikiciv` sample and `--limit 3`, the wrapper indexed 3 articles / 10 chunks; the query
`What is an abacus?` returned the Abacus article. `zim-ask` was then exercised end-to-end with a
fake Ollama endpoint and the real Chroma index. The installer dry run was checked in Debian 13.
Real 3B model latency on the Pi is not benchmarked in this repository; the numbers above are
expectations, not measurements.
