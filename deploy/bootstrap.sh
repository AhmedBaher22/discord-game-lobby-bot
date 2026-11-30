#!/usr/bin/env bash
# Turns a fresh Ubuntu 22.04/24.04 server (ARM64 or x86_64, any provider) into a bot host.
# Safe to run again: each step checks before it changes anything.
#
#   scp -r deploy ubuntu@SERVER:/tmp/lobby-deploy
#   ssh ubuntu@SERVER sudo bash /tmp/lobby-deploy/bootstrap.sh --ci-key-file /tmp/lobby-deploy/ci_deploy.pub
#
# What it does: deploy user, SSH hardening, firewall, fail2ban, automatic security updates, swap,
# UTC clock, Docker Engine with log rotation, folders, config files with a random database
# password, the server's read-only GitHub key, the CI deploy key (locked to one command),
# and the backup / health / system-check timers.
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT=/opt/lobby-bot
CONFIG=/etc/lobby-bot
BACKUPS=/var/backups/lobby-bot
DEPLOY_USER=deploy
GITHUB_ED25519_FINGERPRINT='SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU'

CI_KEY_FILE=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --ci-key-file)
      CI_KEY_FILE="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

log() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
changed=()
mark() { changed+=("$1"); }

[[ $EUID -eq 0 ]] || {
  echo "Run with sudo." >&2
  exit 1
}
# shellcheck source=/dev/null
. /etc/os-release
[[ "$ID" == ubuntu ]] || {
  echo "This script supports Ubuntu only (found $ID)." >&2
  exit 1
}
export DEBIAN_FRONTEND=noninteractive

log "Packages"
packages=(ca-certificates curl git jq ufw fail2ban unattended-upgrades age rclone openssl)
missing=()
for p in "${packages[@]}"; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
if ((${#missing[@]})); then
  apt-get update -q
  apt-get install -y -q "${missing[@]}"
  mark "installed ${missing[*]}"
fi
note "ok"

log "Docker Engine"
if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  mark "installed Docker"
fi
daemon_json='{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "live-restore": true
}'
if [[ "$(cat /etc/docker/daemon.json 2>/dev/null)" != "$daemon_json" ]]; then
  mkdir -p /etc/docker
  printf '%s\n' "$daemon_json" >/etc/docker/daemon.json
  systemctl restart docker
  mark "Docker log rotation"
fi
systemctl enable --now docker >/dev/null 2>&1
note "$(docker --version), $(docker compose version --short)"
# Docker's networks use MTU 1500. A smaller host MTU (Google Cloud's default network uses 1460)
# can stall some TLS connections from containers, so the docs create the network with MTU 1500.
iface="$(ip route show default 2>/dev/null | awk '{print $5; exit}')"
mtu="$(cat "/sys/class/net/${iface:-none}/mtu" 2>/dev/null || echo 1500)"
if ((mtu < 1500)); then
  note "WARN network MTU is $mtu on $iface; recreate the VM on a network with MTU 1500 (docs/hosting)"
else
  note "network MTU $mtu"
fi

log "Clock and swap"
if [[ ! "$(timedatectl show -p Timezone --value 2>/dev/null)" =~ ^(Etc/)?UTC$ ]]; then
  timedatectl set-timezone UTC && mark "timezone UTC"
fi
if [[ -z "$(swapon --noheadings --show 2>/dev/null)" ]]; then
  if [[ ! -f /swapfile ]]; then
    fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null
  fi
  if swapon /swapfile 2>/dev/null; then
    grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
    mark "2 GB swap"
  else
    note "WARN could not turn on swap (normal inside a container)"
  fi
fi
note "timezone $(timedatectl show -p Timezone --value 2>/dev/null || echo '?'), swap $(free -h | awk '/Swap/ {print $2}')"

log "Deploy user"
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
  passwd -l "$DEPLOY_USER" >/dev/null
  mark "user $DEPLOY_USER"
fi
id -nG "$DEPLOY_USER" | grep -qw docker || {
  usermod -aG docker "$DEPLOY_USER"
  mark "$DEPLOY_USER in docker group"
}
home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$home/.ssh"

log "Folders and config"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$ROOT" "$ROOT/releases" "$ROOT/state" "$ROOT/logs"
install -d -m 755 -o root -g root "$ROOT/bin"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$BACKUPS"
install -d -m 750 -o root -g "$DEPLOY_USER" "$CONFIG"
for name in app ops; do
  if [[ ! -f "$CONFIG/$name.env" ]]; then
    install -m 640 -o root -g "$DEPLOY_USER" "$SCRIPT_DIR/$name.env.example" "$CONFIG/$name.env"
    mark "$CONFIG/$name.env"
  fi
  chown root:"$DEPLOY_USER" "$CONFIG/$name.env"
  chmod 640 "$CONFIG/$name.env"
done
if grep -q '^POSTGRES_PASSWORD=$' "$CONFIG/app.env"; then
  sed -i "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" "$CONFIG/app.env"
  mark "random database password"
fi
install -m 755 -o root -g root "$SCRIPT_DIR/set-secret.sh" "$ROOT/bin/set-secret"
install -m 755 -o root -g root "$SCRIPT_DIR/ssh-deploy-command.sh" "$ROOT/bin/ssh-deploy-command"
note "ok"

log "GitHub access for the server (read-only deploy key)"
if [[ ! -f "$home/.ssh/github_deploy" ]]; then
  sudo -u "$DEPLOY_USER" ssh-keygen -q -t ed25519 -N '' -C "lobby-bot server $(hostname)" -f "$home/.ssh/github_deploy"
  mark "GitHub deploy key"
fi
if ! grep -q '^github.com ' "$home/.ssh/known_hosts" 2>/dev/null; then
  scanned="$(ssh-keyscan -t ed25519 github.com 2>/dev/null)"
  fingerprint="$(ssh-keygen -lf <(printf '%s\n' "$scanned") | awk '{print $2}')"
  if [[ "$fingerprint" != "$GITHUB_ED25519_FINGERPRINT" ]]; then
    echo "GitHub's host key fingerprint is $fingerprint, expected $GITHUB_ED25519_FINGERPRINT. Stopping." >&2
    exit 1
  fi
  printf '%s\n' "$scanned" >>"$home/.ssh/known_hosts"
  chown "$DEPLOY_USER:$DEPLOY_USER" "$home/.ssh/known_hosts"
  mark "GitHub host key (fingerprint checked)"
fi
ssh_config="Host github.com
  IdentityFile ~/.ssh/github_deploy
  IdentitiesOnly yes
  StrictHostKeyChecking yes"
if [[ "$(cat "$home/.ssh/config" 2>/dev/null)" != "$ssh_config" ]]; then
  printf '%s\n' "$ssh_config" >"$home/.ssh/config"
  chown "$DEPLOY_USER:$DEPLOY_USER" "$home/.ssh/config"
  chmod 600 "$home/.ssh/config"
fi

log "CI deploy key (may only run the deploy command)"
if [[ -n "$CI_KEY_FILE" ]]; then
  key="$(tr -d '\r' <"$CI_KEY_FILE" | head -n 1)"
  [[ "$key" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+ ]] || {
    echo "$CI_KEY_FILE is not an ed25519 public key." >&2
    exit 1
  }
  line="restrict,command=\"$ROOT/bin/ssh-deploy-command\" $key"
  if [[ "$(cat "$home/.ssh/authorized_keys" 2>/dev/null)" != "$line" ]]; then
    printf '%s\n' "$line" >"$home/.ssh/authorized_keys"
    chown "$DEPLOY_USER:$DEPLOY_USER" "$home/.ssh/authorized_keys"
    chmod 600 "$home/.ssh/authorized_keys"
    mark "CI deploy key"
  fi
fi
note "$(wc -l <"$home/.ssh/authorized_keys" 2>/dev/null || echo 0) key(s), each locked to $ROOT/bin/ssh-deploy-command"

log "SSH hardening"
admin="${SUDO_USER:-}"
if [[ -n "$admin" && "$admin" != root ]]; then
  admin_keys="$(getent passwd "$admin" | cut -d: -f6)/.ssh/authorized_keys"
  [[ -s "$admin_keys" ]] || {
    echo "$admin has no SSH key in $admin_keys; refusing to turn off passwords." >&2
    exit 1
  }
fi
sshd_conf='# Managed by lobby-bot bootstrap.sh
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
X11Forwarding no
MaxAuthTries 4'
if [[ "$(cat /etc/ssh/sshd_config.d/01-lobby-bot.conf 2>/dev/null)" != "$sshd_conf" ]]; then
  printf '%s\n' "$sshd_conf" >/etc/ssh/sshd_config.d/01-lobby-bot.conf
  sshd -t
  # sshd uses the first value it reads, so this file is named to load before cloud-init's.
  systemctl try-reload-or-restart ssh 2>/dev/null || systemctl try-reload-or-restart sshd
  mark "SSH: keys only, no root"
fi
note "ok"

log "Firewall"
if [[ -f /etc/iptables/rules.v4 ]] && grep -q -- '--dport 22' /etc/iptables/rules.v4 && grep -q 'REJECT' /etc/iptables/rules.v4; then
  # Oracle's Ubuntu images ship their own iptables rules (inbound SSH only, plus rules the
  # platform needs). Leave them alone rather than stacking ufw on top.
  note "provider firewall rules found in /etc/iptables/rules.v4 (inbound SSH only); kept"
else
  ufw status | grep -q 'Status: active' || {
    ufw default deny incoming >/dev/null
    ufw default allow outgoing >/dev/null
    ufw allow OpenSSH >/dev/null
    ufw --force enable >/dev/null
    mark "ufw: inbound SSH only"
  }
  note "$(ufw status | head -n 1)"
fi
systemctl enable --now fail2ban >/dev/null 2>&1 || true
note "fail2ban $(systemctl is-active fail2ban 2>/dev/null || echo inactive)"

log "Automatic security updates"
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
reboot_conf='Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";'
if [[ "$(cat /etc/apt/apt.conf.d/52lobby-bot-reboot 2>/dev/null)" != "$reboot_conf" ]]; then
  printf '%s\n' "$reboot_conf" >/etc/apt/apt.conf.d/52lobby-bot-reboot
  mark "reboot at 04:30 UTC when an update needs it"
fi
note "ok"

log "Timers: nightly backup, health ping, daily system check"
units_changed=0
for unit in "$SCRIPT_DIR"/systemd/*; do
  target="/etc/systemd/system/$(basename "$unit")"
  if ! cmp -s "$unit" "$target"; then
    install -m 644 "$unit" "$target"
    units_changed=1
  fi
done
if ((units_changed)); then
  systemctl daemon-reload
  mark "systemd timers"
fi
for timer in lobby-backup lobby-healthping lobby-syscheck; do
  systemctl enable --now "$timer.timer" >/dev/null 2>&1
done
note "$(systemctl list-timers 'lobby-*' --no-legend 2>/dev/null | wc -l) timers active"

log "Provider agent"
if systemctl list-units --all 2>/dev/null | grep -q oracle-cloud-agent; then
  note "Oracle Cloud Agent: $(systemctl is-active snap.oracle-cloud-agent.oracle-cloud-agent.service 2>/dev/null || echo unknown) (reports the memory figure Oracle's idle rule uses)"
elif systemctl list-units --all 2>/dev/null | grep -q google-guest-agent; then
  note "Google guest agent: $(systemctl is-active google-guest-agent 2>/dev/null || echo unknown)"
else
  note "no provider agent found (fine)"
fi

log "Summary"
if ((${#changed[@]})); then
  printf '    changed: %s\n' "${changed[@]}"
else
  note "nothing changed: the server was already set up"
fi
echo
echo "Server's GitHub deploy key (add it to the repository as a read-only deploy key):"
cat "$home/.ssh/github_deploy.pub"
