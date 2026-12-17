#!/usr/bin/env bash
# Ktemata Kiwix library: kiwix-serve, the ZIM admin and the optional offline AI.
#
# Runs on a Ktemata device whose OS/display/network were prepared by the Ktemata device
# installer. It does not touch the display, power path, hot spot or desktop.
#
#   sudo ./scripts/install_kiwix.sh
#   sudo ./scripts/install_kiwix.sh --zim-dir /srv/kiwix/zim --sample
#   sudo ./scripts/install_kiwix.sh --ai
#   ./scripts/install_kiwix.sh --dry-run
#
# The library is served on :8080 and the admin on :8081. Archives live in /srv/kiwix/zim;
# library.xml is rebuilt by kiwix-library before every kiwix-serve start.

set -euo pipefail

readonly SCRIPT_VERSION="0.1.0"
SCRIPT=$(basename "$0")
readonly SCRIPT

ZIM_DIR=${ZIM_DIR:-/srv/kiwix/zim}
STATE_DIR=${STATE_DIR:-/var/lib/kiwix}
SERVICE_NAME=kiwix
SERVICE_PORT=${SERVICE_PORT:-8080}
SERVICE_USER=${SERVICE_USER:-kiwix}
ADMIN_PORT=${ADMIN_PORT:-8081}
ADMIN_BIND=${ADMIN_BIND:-0.0.0.0}
ADMIN_USER=${ADMIN_USER:-ktemata}
ADMIN_PASS=${ADMIN_PASS:-}
ADMIN_CONFIG=/etc/ktemata/admin.conf
ADMIN_ASSETS=/usr/local/share/ktemata/admin
ADMIN_SERVICE=ktemata-admin
CUSTOM_INDEX=${CUSTOM_INDEX:-}
CUSTOM_INDEX_DST=/usr/local/share/ktemata/kiwix-index.html
SAMPLE_ZIM=${SAMPLE_ZIM:-wikiciv_en_all_maxi_2025-11.zim}
SAMPLE_URL="https://download.kiwix.org/zim/other/$SAMPLE_ZIM"

DRY_RUN=false
ASSUME_YES=false
WITH_ADMIN=true
WITH_CUSTOM_INDEX=true
WITH_AI=false
WITH_SAMPLE=false

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    C_RED=$'\e[31m'; C_GREEN=$'\e[32m'; C_YELLOW=$'\e[33m'
    C_BLUE=$'\e[36m'; C_BOLD=$'\e[1m'; C_OFF=$'\e[0m'
else
    C_RED=""; C_GREEN=""; C_YELLOW=""; C_BLUE=""; C_BOLD=""; C_OFF=""
fi

log_info() { printf '%s•%s %s\n' "$C_BLUE" "$C_OFF" "$*"; }
log_ok()   { printf '%s•%s %s\n' "$C_GREEN" "$C_OFF" "$*"; }
log_warn() { printf '%s!%s %s\n' "$C_YELLOW" "$C_OFF" "$*" >&2; }
log_error(){ printf '%s×%s %s\n' "$C_RED" "$C_OFF" "$*" >&2; }
log_stage(){ printf '\n%s==>%s %s\n' "$C_BOLD" "$C_OFF" "$*"; }
die()      { log_error "$*"; exit 1; }

run() {
    if $DRY_RUN; then
        printf '  [dry-run] %s\n' "$*"; return 0
    fi
    "$@"
}

run_sh() {
    if $DRY_RUN; then
        printf '  [dry-run] %s\n' "$*"; return 0
    fi
    bash -c "$*"
}

has_command() { command -v "$1" >/dev/null 2>&1; }

usage() {
    cat <<EOF
Usage: $SCRIPT [options]

  -y, --yes              Do not ask for confirmation.
  -n, --dry-run          Print commands, change nothing (no root needed).
      --zim-dir DIR      ZIM directory (default: $ZIM_DIR).
      --port PORT        kiwix-serve port (default: $SERVICE_PORT).
      --admin-port PORT  admin port (default: $ADMIN_PORT).
      --admin-bind ADDR  admin bind address (default: $ADMIN_BIND).
      --admin-user NAME  admin user (default: $ADMIN_USER).
      --admin-pass PASS  admin password (default: generated once).
      --no-admin         Do not install the admin service.
      --custom-index F   Welcome page passed to kiwix-serve (default: kiwix-index.html).
      --no-custom-index  Keep the stock Kiwix landing page.
      --ai               Install Ollama + KiwixRAG after the library.
      --sample           Download one small ZIM.
  -h, --help             This message.

Environment: ZIM_DIR, SERVICE_PORT, SERVICE_USER, ADMIN_PORT, ADMIN_BIND, ADMIN_USER,
ADMIN_PASS, CUSTOM_INDEX, SAMPLE_ZIM, NO_COLOR.
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        -y|--yes) ASSUME_YES=true ;;
        -n|--dry-run) DRY_RUN=true ;;
        --zim-dir) ZIM_DIR=${2:?--zim-dir needs a path}; shift ;;
        --port) SERVICE_PORT=${2:?--port needs a number}; shift ;;
        --admin-port) ADMIN_PORT=${2:?--admin-port needs a number}; shift ;;
        --admin-bind) ADMIN_BIND=${2:?--admin-bind needs an address}; shift ;;
        --admin-user) ADMIN_USER=${2:?--admin-user needs a name}; shift ;;
        --admin-pass) ADMIN_PASS=${2:?--admin-pass needs a password}; shift ;;
        --no-admin) WITH_ADMIN=false ;;
        --custom-index) CUSTOM_INDEX=${2:?--custom-index needs a file}; shift ;;
        --no-custom-index) WITH_CUSTOM_INDEX=false; CUSTOM_INDEX="" ;;
        --ai) WITH_AI=true ;;
        --sample) WITH_SAMPLE=true ;;
        -h|--help) usage; exit 0 ;;
        *) die "unknown option: $1" ;;
    esac
    shift
done

case $ZIM_DIR in /*) ;; *) die "--zim-dir must be an absolute path" ;; esac
case $SERVICE_PORT in ''|*[!0-9]*) die "--port must be a number" ;; esac
case $ADMIN_PORT in ''|*[!0-9]*) die "--admin-port must be a number" ;; esac
[ "$SERVICE_PORT" != "$ADMIN_PORT" ] || die "--port and --admin-port must differ"
[ -n "$ADMIN_PASS" ] && [ ${#ADMIN_PASS} -lt 8 ] && die "--admin-pass needs at least 8 characters"

DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
for f in kiwix-library.sh kiwix-index.html ktemata-admin.py; do
    [ -r "$DIR/$f" ] || die "cannot find $f next to this script"
done
[ -r "$DIR/ktemata-admin/index.html" ] || die "cannot find the ktemata-admin assets"

if [ -n "$CUSTOM_INDEX" ]; then
    [ -r "$CUSTOM_INDEX" ] || die "custom index not readable: $CUSTOM_INDEX"
    case $CUSTOM_INDEX in *" "*) die "custom index path must not contain spaces" ;; esac
fi

if ! $DRY_RUN; then
    [ "$(id -u)" -eq 0 ] || die "run as root (or use --dry-run)"
    if [ ! -r /etc/os-release ]; then
        die "cannot identify the distribution (/etc/os-release missing)"
    fi
    . /etc/os-release
    case ${ID:-} in
        debian|raspbian|ubuntu) ;;
        *) log_warn "tested on Debian/Ubuntu; continuing on ${ID:-unknown}" ;;
    esac
    if ! $ASSUME_YES; then
        printf 'Install kiwix-serve on :%s and the admin on :%s into %s? [y/N] ' \
            "$SERVICE_PORT" "$ADMIN_PORT" "$ZIM_DIR"
        read -r reply
        case $reply in [yY]*) ;; *) echo "aborted"; exit 0 ;; esac
    fi
fi

# ---------------------------------------------------------------- packages
log_stage "Kiwix"
if has_command kiwix-serve; then
    log_ok "$(kiwix-serve --version 2>&1 | head -1)"
else
    run apt-get update -qq
    run apt-get install -y kiwix-tools curl
fi
has_command kiwix-serve || $DRY_RUN || die "kiwix-serve is still missing"

# ---------------------------------------------------------------- library
log_stage "Library"
run install -d -m 0755 -o root -g root "$ZIM_DIR"
run install -d -m 0755 -o root -g root "$STATE_DIR"
if ! id -u "$SERVICE_USER" >/dev/null 2>&1; then
    run useradd --system --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
fi
run install -m 0755 "$DIR/kiwix-library.sh" /usr/local/bin/kiwix-library
log_ok "$ZIM_DIR + /usr/local/bin/kiwix-library"

if $WITH_CUSTOM_INDEX; then
    [ -n "$CUSTOM_INDEX" ] && src=$CUSTOM_INDEX || src="$DIR/kiwix-index.html"
    run install -d -m 0755 "$(dirname "$CUSTOM_INDEX_DST")"
    run install -m 0644 "$src" "$CUSTOM_INDEX_DST"
    log_ok "$CUSTOM_INDEX_DST"
fi

# ---------------------------------------------------------------- kiwix.service
log_stage "Service"
custom_arg=""
$WITH_CUSTOM_INDEX && custom_arg="--customIndex=$CUSTOM_INDEX_DST"
unit=/etc/systemd/system/$SERVICE_NAME.service
LIBRARY_XML=$STATE_DIR/library.xml
if $DRY_RUN; then
    log_info "[dry-run] write $unit (kiwix-serve on :$SERVICE_PORT)"
else
    cat >"$unit" <<EOF
[Unit]
Description=Kiwix offline library server
After=network.target
ConditionPathExists=$ZIM_DIR

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
StateDirectory=$SERVICE_NAME
StateDirectoryMode=0755
TimeoutStartSec=1800
ExecStartPre=/usr/local/bin/kiwix-library "$ZIM_DIR" "$LIBRARY_XML"
ExecStart=/bin/sh -c 'if [ -f "$LIBRARY_XML" ]; then exec /usr/bin/kiwix-serve --port=$SERVICE_PORT $custom_arg --library "$LIBRARY_XML"; fi; echo "no ZIM files yet in $ZIM_DIR"; exit 0'
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadOnlyPaths=$ZIM_DIR

[Install]
WantedBy=multi-user.target
EOF
    chmod 0644 "$unit"
fi
$DRY_RUN || install -d -m 0755 -o "$SERVICE_USER" -g "$SERVICE_USER" "$STATE_DIR"
$DRY_RUN || /usr/local/bin/kiwix-library "$ZIM_DIR" "$LIBRARY_XML" || true

# ---------------------------------------------------------------- admin
if $WITH_ADMIN; then
    log_stage "Admin"
    run install -d -m 0755 "$ADMIN_ASSETS"
    run install -m 0755 -o root -g root "$DIR/ktemata-admin.py" /usr/local/bin/ktemata-admin
    for f in index.html style.css app.js theme.js favicon.svg; do
        run install -m 0644 "$DIR/ktemata-admin/$f" "$ADMIN_ASSETS/$f"
    done
    run install -d -m 0755 "$(dirname "$ADMIN_CONFIG")"

    if [ -z "$ADMIN_PASS" ] && [ -s "$ADMIN_CONFIG" ]; then
        log_ok "credentials kept in $ADMIN_CONFIG"
    else
        if [ -z "$ADMIN_PASS" ]; then
            ADMIN_PASS=$(od -An -N18 -tx1 /dev/urandom | tr -d ' \n')
        fi
        if $DRY_RUN; then
            log_info "[dry-run] write $ADMIN_CONFIG (user $ADMIN_USER, generated password)"
        else
            tmp=$(mktemp)
            chmod 0600 "$tmp"
            {
                printf '# Ktemata library admin credentials. Root-only.\n'
                printf 'KTEMATA_ADMIN_USER=%s\n' "$ADMIN_USER"
                printf 'KTEMATA_ADMIN_PASSWORD=%s\n' "$ADMIN_PASS"
            } >"$tmp"
            install -m 0600 -o root -g root "$tmp" "$ADMIN_CONFIG"
            rm -f "$tmp"
        fi
    fi

    if $DRY_RUN; then
        log_info "[dry-run] write /usr/share/applications/ktemata-admin.desktop"
    else
        install -d -m 0755 /usr/share/applications
        cat >/usr/share/applications/ktemata-admin.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Ktemata Admin
Comment=Manage archives, Kiwix and the offline AI
Exec=xdg-open http://127.0.0.1:$ADMIN_PORT/
Icon=preferences-system-network
Terminal=false
Categories=System;Settings;Network;
EOF
        chmod 0644 /usr/share/applications/ktemata-admin.desktop
    fi

    admin_unit=/etc/systemd/system/$ADMIN_SERVICE.service
    if $DRY_RUN; then
        log_info "[dry-run] write $admin_unit (admin on :$ADMIN_PORT)"
    else
        cat >"$admin_unit" <<EOF
[Unit]
Description=Ktemata library admin (ZIM uploads and Kiwix control)
After=network.target
ConditionPathExists=$ZIM_DIR

[Service]
Type=simple
User=root
ExecStart=/usr/local/bin/ktemata-admin --zim-dir $ZIM_DIR --state-dir $STATE_DIR \\
    --bind $ADMIN_BIND --port $ADMIN_PORT --library-port $SERVICE_PORT --service $SERVICE_NAME \\
    --auth-file $ADMIN_CONFIG --assets $ADMIN_ASSETS
Restart=on-failure
RestartSec=3
TimeoutStopSec=20
ProtectSystem=strict
ReadWritePaths=$ZIM_DIR $STATE_DIR
ProtectHome=true
PrivateTmp=true
ProtectKernelTunables=false
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true

[Install]
WantedBy=multi-user.target
EOF
        chmod 0644 "$admin_unit"
    fi
fi

# ---------------------------------------------------------------- AI
if $WITH_AI; then
    log_stage "Offline AI"
    [ -x "$DIR/install_ai.sh" ] || die "cannot find install_ai.sh"
    if $DRY_RUN; then
        log_info "[dry-run] $DIR/install_ai.sh --yes --zim-home $ZIM_DIR"
    else
        "$DIR/install_ai.sh" --yes --zim-home "$ZIM_DIR"
    fi
fi

# ---------------------------------------------------------------- sample
if $WITH_SAMPLE; then
    log_stage "Sample ZIM"
    dest="$ZIM_DIR/$SAMPLE_ZIM"
    if [ -e "$dest" ]; then
        log_ok "$SAMPLE_ZIM already present"
    else
        log_info "$SAMPLE_ZIM (~4 MB) -> $dest"
        run curl -fL --retry 3 -o "$dest.part" "$SAMPLE_URL"
        run mv "$dest.part" "$dest"
        run chmod 0644 "$dest"
    fi
fi

# ---------------------------------------------------------------- enable
if $DRY_RUN; then
    log_stage "Done"
    log_info "dry run: nothing changed"
    exit 0
fi
if [ -d /run/systemd/system ]; then
    systemctl daemon-reload
    systemctl enable --now "$SERVICE_NAME.service"
    systemctl restart "$SERVICE_NAME.service"
    $WITH_ADMIN && systemctl enable --now "$ADMIN_SERVICE.service"
else
    log_warn "systemd is not running; enable $SERVICE_NAME.service and $ADMIN_SERVICE.service later"
fi

# ---------------------------------------------------------------- verify
log_stage "Verify"
lib_ok=false
for _ in $(seq 1 20); do
    if curl -fsS -o /dev/null --max-time 2 "http://127.0.0.1:$SERVICE_PORT/" 2>/dev/null; then
        lib_ok=true; break
    fi
    sleep 0.5
done
$lib_ok && log_ok "library on http://127.0.0.1:$SERVICE_PORT" || log_warn "library not answering yet"
if $WITH_ADMIN; then
    user=$(sed -n 's/^KTEMATA_ADMIN_USER=//p' "$ADMIN_CONFIG" | head -1)
    pass=$(sed -n 's/^KTEMATA_ADMIN_PASSWORD=//p' "$ADMIN_CONFIG" | head -1)
    admin_ok=false
    for _ in $(seq 1 20); do
        if curl -fsS -o /dev/null --max-time 2 -u "$user:$pass" \
                "http://127.0.0.1:$ADMIN_PORT/healthz" 2>/dev/null; then
            admin_ok=true; break
        fi
        sleep 0.5
    done
    $admin_ok && log_ok "admin on http://127.0.0.1:$ADMIN_PORT" || log_warn "admin not answering yet"
fi
echo
log_ok "library: $ZIM_DIR on :$SERVICE_PORT; admin: :$ADMIN_PORT"
log_info "add ZIM archives and press Rebuild index in the admin"
