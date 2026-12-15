#!/usr/bin/env bash
# Backups (optional; install-server.sh runs it with WITH_BACKUP=1): restic, encrypted on the server, to any restic
# repository, usually an S3-compatible bucket at another provider (so losing the server or its provider account does not
# lose the backups). Daily timer. Run as root:
#
#   sudo ./scripts/server/backup.sh             # install restic, the settings file, the command and the timer
#   sudo ./scripts/server/backup.sh --dry-run   # show what would change
#   sudo ./scripts/server/backup.sh --bucket    # enter an S3 bucket and its key, then set everything up
#
# First run: it writes /etc/taskdesk/backup.env (root 0600) with the settings commented out and a new random
# /etc/taskdesk/restic.pass, and leaves the timer off. Fill in backup.env (sudoedit), run it again: it creates the
# repository (restic init) and turns the timer on (daily, BACKUP_TIME, default 03:15 local time).
# For an S3 bucket (Cloudflare R2, AWS, B2, ...) --bucket asks for the address, key ID, secret and region instead (in a
# terminal; or as 4 lines on stdin, e.g. from dialogs on another machine over ssh), shows back what it understood,
# replaces the old values in backup.env and does the rest. The secret is never printed.
#
# What it backs up (BACKUP_PATHS): /srv/taskdesk/data (tasks, chats, uploads, the server browser's sign-ins, people),
# /srv/taskdesk/secrets (when present: free vault decryption keys and server-managed tokens),
# /etc/taskdesk (the env file with tokens and keys, the lists), /home (each person's ~/.claude, ~/.config/taskdesk
# with connector logins and keys, ~/Source), and where present the Taskdesk network (/var/lib/headscale: its devices,
# keys and certificates, its database as a consistent sqlite3 dump in /var/backups/taskdesk/headscale instead of the
# live file; /var/lib/taskdesk-mesh: the server's node) and /var/lib/taskdesk-accounts. Rebuildable things
# stay out (backup-excludes: node_modules, caches, worktrees, browser caches, incognito boxes). The app itself (/srv/taskdesk/app) is not backed up: install-server.sh
# builds it again from git. The backup holds every secret of the server: keep the bucket key narrow (one bucket,
# read+write, ideally limited to the server's address) and the password outside the server.
#
# Restore (SETUP.md "Backups and restore"): install-server.sh on the new server, the same backup.env and restic.pass,
# then `sudo taskdesk-backup restore latest /` (or `--include` single folders; each person's files get the ids that
# person has on the new server), then install-server.sh again, and on the Taskdesk network scripts/server/mesh.sh.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$HERE/lib.sh"
parse_dry "$@"
set -- "${ARGS[@]+"${ARGS[@]}"}"
BUCKET=0
[ "${1:-}" = --bucket ] && { BUCKET=1; shift; }
[ $# = 0 ] || { sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
need_root
ETC=/etc/taskdesk
ENVF="$ETC/backup.env"
PASSF="$ETC/restic.pass"

step "restic"
if have restic; then ok "$(restic version | cut -d' ' -f1-2)"; else run "$APT_UPDATE" </dev/null; apt_install restic openssl </dev/null; fi
# sqlite3 (the distro's package): taskdesk-backup dumps Headscale's live database with it before restic runs.
if have sqlite3; then ok "sqlite3 $(sqlite3 --version | cut -d' ' -f1)"; else run "$APT_UPDATE" </dev/null; apt_install sqlite3 </dev/null; fi

step "Settings and password"
[ -d "$ETC" ] || run install -d -o root -g root -m 0700 "$ETC"
if [ ! -f "$ENVF" ]; then
  write_file "$ENVF" 0600 <<'EOF'
# Taskdesk backups (scripts/server/backup.sh, taskdesk-backup). root:root 0600. After a change run backup.sh again.
#
# Where: any restic repository. An S3-compatible bucket (AWS S3, Cloudflare R2, Backblaze B2, Wasabi, MinIO, ...):
#   RESTIC_REPOSITORY=s3:https://<endpoint>/<bucket>/restic
#   AWS_ACCESS_KEY_ID=
#   AWS_SECRET_ACCESS_KEY=
#   (AWS_DEFAULT_REGION=<region> for AWS itself)
# Or SFTP (sftp:user@host:/path, needs root's SSH key there) or a local disk (/mnt/backup/restic).
RESTIC_REPOSITORY=
#
# What and how long (defaults shown):
# BACKUP_PATHS="/srv/taskdesk/data /srv/taskdesk/secrets /etc/taskdesk /home /var/lib/headscale /var/lib/taskdesk-mesh /var/lib/taskdesk-accounts"
# BACKUP_KEEP="--keep-daily 7 --keep-weekly 4 --keep-monthly 6"
# BACKUP_TIME=03:15
# With an object lock / bucket lock rule of N days on the repository's data, snapshots, keys and config: a broken-into
# server can add data but cannot delete the last N days. Then set:
# BACKUP_LOCK_DAYS=14
EOF
  ok "$ENVF written: fill it in (sudoedit $ENVF), then run this again"
else
  ok "$ENVF exists"
fi
if [ -s "$PASSF" ]; then
  ok "$PASSF exists"
elif dry; then
  echo "    would make a random $PASSF (0600)"
else
  (umask 077 && openssl rand -base64 36 >"$PASSF")
  ok "$PASSF made: keep a copy in your password manager (sudo cat $PASSF), the backups are useless without it"
fi
dry || { chown root:root "$ENVF" "$PASSF"; chmod 0600 "$ENVF" "$PASSF"; }

# ask VAR PROMPT [hidden]: one answer from the terminal, or the next line of stdin when it is not a terminal.
ask() {
  local v=""
  if [ -t 0 ]; then
    if [ "${3:-}" = hidden ]; then read -rsp "    $2: " v || true; echo; else read -rp "    $2: " v || true; fi
  else
    IFS= read -r v || true
  fi
  v="$(printf '%s' "$v" | tr -d '\r' | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')"
  printf -v "$1" '%s' "$v"
}
# shq VALUE: the value in single quotes, safe to source.
shq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

if [ "$BUCKET" = 1 ]; then
  step "Bucket"
  [ -t 0 ] && info "From the bucket's key page (Cloudflare R2: the EU endpoint at the bottom, then the key ID and secret)."
  addr="" key="" secret="" region=""
  ask addr "Address (https://<endpoint>[/<bucket>])"
  ask key "Access key ID"
  ask secret "Secret access key (hidden)" hidden
  ask region "Region (Enter: auto for R2, none otherwise)"
  a="${addr#s3:}"
  case "$a" in https://*) a="${a#https://}" ;; *) die "the address must start with https:// (got: ${addr:-nothing}); paste the whole line" ;; esac
  a="${a%/}"
  host="${a%%/*}"
  [[ $host =~ ^[A-Za-z0-9.-]+(:[0-9]+)?$ && $host == *.* ]] || die "the address must look like https://<endpoint>/<bucket> (got: ${addr:-nothing})"
  path="${a#"$host"}"; path="${path#/}"
  # Only the endpoint: the bucket taskdesk-backup. Only a bucket: a folder restic in it.
  [ -n "$path" ] || path="taskdesk-backup"
  [[ $path == */* ]] || path="$path/restic"
  [[ $path =~ ^[A-Za-z0-9._/-]+$ ]] || die "the bucket or folder has odd characters: $path"
  [ -n "$key" ] || die "the access key ID is empty"
  [ -n "$secret" ] || die "the secret access key is empty"
  [[ -n $region || $host != *.r2.cloudflarestorage.com ]] || region=auto
  repo="s3:https://$host/$path"
  ok "endpoint  $host"
  ok "bucket    ${path%%/*}, folder ${path#*/}"
  ok "key ID    ${key:0:4}… (${#key} characters), secret ${#secret} characters${region:+, region $region}"
  if dry; then
    echo "    would replace RESTIC_REPOSITORY, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_DEFAULT_REGION in $ENVF"
  else
    tmp="$(mktemp "$ETC/.backup.env.XXXXXX")"
    grep -vE '^(RESTIC_REPOSITORY|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_DEFAULT_REGION)=|^# Bucket set ' "$ENVF" >"$tmp" || true
    {
      echo "# Bucket set $(date -Is) (backup.sh --bucket)"
      echo "RESTIC_REPOSITORY=$(shq "$repo")"
      echo "AWS_ACCESS_KEY_ID=$(shq "$key")"
      echo "AWS_SECRET_ACCESS_KEY=$(shq "$secret")"
      [ -z "$region" ] || echo "AWS_DEFAULT_REGION=$(shq "$region")"
    } >>"$tmp"
    chown root:root "$tmp"; chmod 0600 "$tmp"; mv -f "$tmp" "$ENVF"
    ok "saved to $ENVF"
  fi
  unset secret
fi

write_file "$ETC/backup-excludes" 0644 <<'EOF'
# restic excludes (scripts/server/backup.sh). Rebuildable or re-clonable data stays out.
node_modules
.pnpm-store
.turbo
.next/cache
**/.claude/worktrees
**/.worktrees
/srv/taskdesk/app
/srv/taskdesk/work
/home/*/.cache
/home/*/.npm
/home/*/.local/share/pnpm
/home/*/.local/share/Trash
/home/*/.local/share/claude/versions
/home/*/.local/share/docker
/home/*/tmp
/var/lib/tdx
/srv/taskdesk/data/browser/profiles/*/*/Cache
/srv/taskdesk/data/browser/profiles/*/*/Code Cache
/srv/taskdesk/data/browser/profiles/*/*/Service Worker/CacheStorage
/home/*/.vscode-server
EOF
install_copy "$HERE/taskdesk-backup" /usr/local/sbin/taskdesk-backup 0750
ok "taskdesk-backup, $ETC/backup-excludes"

step "Timer"
TIME="$(backup_time "$ENVF")"
u=0
install_copy "$ROOT/deploy/taskdesk-backup.service" /etc/systemd/system/taskdesk-backup.service
changed && u=1
sed "s/^OnCalendar=.*/OnCalendar=*-*-* $TIME/" "$ROOT/deploy/taskdesk-backup.timer" | write_file /etc/systemd/system/taskdesk-backup.timer
changed && u=1
systemd_up && [ "$u" = 1 ] && run systemctl daemon-reload
repo="$(sed -n 's/^RESTIC_REPOSITORY=//p' "$ENVF" 2>/dev/null | tail -1 | tr -d "'\"")"
if [ -z "$repo" ]; then
  systemd_up && run systemctl disable --now taskdesk-backup.timer >/dev/null 2>&1 || true
  warn "not configured yet: RESTIC_REPOSITORY in $ENVF is empty (timer off)"
  exit 0
fi
run /usr/local/sbin/taskdesk-backup init ||
  die "restic could not open or create the repository: check the address and the key (sudo $0 --bucket enters them again)"
systemd_up && run systemctl enable --now taskdesk-backup.timer >/dev/null
ok "daily backup at $TIME to ${repo%%\?*}; first one now: sudo systemctl start taskdesk-backup && journalctl -u taskdesk-backup -f"
