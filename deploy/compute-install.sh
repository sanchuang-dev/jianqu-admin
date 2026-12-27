#!/usr/bin/env bash
# Initial Proto TEST installation only. The deployment wrapper holds deploy.lock,
# verifies the staged artifacts and owns rollback. Never reuse earlier credentials.
set +x
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
umask 077

[[ $# == 1 && $EUID == 0 && "$(uname -sm)" == 'Linux x86_64' ]]
stage=$1
[[ "$stage" =~ ^/srv/bcm/incoming/\.compute\.[a-zA-Z0-9]{8}$ && "$(realpath -e "$stage")" == "$stage" ]]
[[ "$(cat /srv/bcm/.managed-by-jianqu-admin)" == sanchuang-dev/jianqu-admin:TEST ]]
[[ "$(systemctl show -p User --value bcm-api.service)" == bcm-api ]]
getent group bcm-api >/dev/null
for tool in frps nats-server; do
  [[ -f "$stage/$tool" && ! -L "$stage/$tool" && -s "$stage/$tool" ]]
done
test -x /usr/bin/openssl

home=/srv/bcm/compute
client=$home/client
private=$home/private
units=/etc/systemd/system
frps=bcm-compute-frps.service
nats=bcm-compute-nats.service
renew=bcm-compute-renew.service
timer=bcm-compute-renew.timer
state=bcm-compute-jetstream
absent() {
  [[ ! -e "$1" && ! -L "$1" ]] || { echo "Refusing existing path $1" >&2; exit 1; }
}
absent "$home"
absent "/var/lib/$state"
absent "/var/lib/private/$state"
for name in "$frps" "$nats" "$renew" "$timer"; do
  [[ "$(systemctl show -p LoadState --value "$name")" == not-found ]]
  for base in "$units" /run/systemd/system /usr/lib/systemd/system; do
    absent "$base/$name"
    absent "$base/$name.d"
  done
done
for name in "$frps" "$nats"; do
  absent "$units/multi-user.target.wants/$name"
  if getent passwd "${name%.service}" >/dev/null; then exit 1; fi
done
absent "$units/timers.target.wants/$timer"
absent "/var/lib/systemd/timers/stamp-$timer"
listeners() { ss -H -lnt "sport = :$1" | awk '{print $4}'; }
for port in 18131 18133 {18140..18155}; do
  bound=$(listeners "$port")
  [[ -z "$bound" ]] || { echo "Port $port is in use" >&2; exit 1; }
done

mkdir -m 0755 "$home"
install -d -m 0755 "$home/bin"
install -d -m 0700 "$private"
install -d -m 0750 -o root -g bcm-api "$client"
install -m 0755 "$stage/frps" "$stage/nats-server" "$home/bin/"
for secret in frp nats rpc identity; do
  openssl rand -hex 32 > "$client/$secret"
done
# NATS parses the environment value as a config literal. Retain both double quotes.
printf "NATS_TOKEN='\"%s\"'\n" "$(<"$client/nats")" > "$private/nats.env"
printf 'FRP_TOKEN=%s\n' "$(<"$client/frp")" > "$private/frps.env"
chmod 0400 "$private/"*.env

cat > "$home/nats.conf" <<'EOF'
listen: "127.0.0.1:18133"
authorization { token: $NATS_TOKEN }
jetstream {
  store_dir: "/var/lib/bcm-compute-jetstream"
  max_memory_store: 32MB
  max_file_store: 128MB
}
EOF
cat > "$home/frps.toml" <<'EOF'
bindAddr = "127.0.0.1"
bindPort = 18131
proxyBindAddr = "127.0.0.1"
allowPorts = [{ start = 18140, end = 18155 }]
auth.method = "token"
auth.token = "{{ .Envs.FRP_TOKEN }}"
transport.maxPoolCount = 1
# Caddy terminates WSS. RPC requires independent client authentication.
transport.tls.force = false
[[httpPlugins]]
name = "compute-authorization"
addr = "127.0.0.1:18132"
path = "/internal/frp/verify"
ops = ["Login", "NewProxy"]
EOF
chmod 0644 "$home/nats.conf" "$home/frps.toml"

cat > "$private/rpc.cnf" <<'EOF'
[req]
prompt = no
distinguished_name = dn
[dn]
CN = BCM Compute TEST
[authority]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
[client]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = clientAuth
authorityKeyIdentifier = keyid
subjectKeyIdentifier = hash
EOF
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$private/ca.key"
openssl req -new -x509 -key "$private/ca.key" -days 3650 -sha256 -config "$private/rpc.cnf" \
  -subj '/CN=BCM Compute TEST RPC CA' -extensions authority -out "$client/ca.pem"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$client/client.key"
chown root:bcm-api "$client/"*
chmod 0640 "$client/"*

cat > "$home/bin/renew" <<'EOF'
#!/bin/bash
set -euo pipefail
export PATH=/usr/bin:/bin
umask 077
[[ $EUID == 0 && "$(cat /srv/bcm/.managed-by-jianqu-admin)" == sanchuang-dev/jianqu-admin:TEST ]]
cd /srv/bcm/compute/client
ca=../private
# A CA change requires an explicit rollout of the trust anchor to Windows nodes.
openssl x509 -in ca.pem -noout -checkend 7776000 >/dev/null ||
  { echo 'RPC CA renewal requires operator action' >&2; exit 1; }
if [[ -s client.pem ]] && openssl x509 -in client.pem -noout -checkend 2592000 >/dev/null; then
  exit 0
fi
work=$(mktemp -d .renew.XXXXXXXX)
trap 'rm -f "$work/"{client.csr,client.pem,cert.pub,key.pub}; rmdir "$work"' EXIT
openssl req -new -sha256 -config "$ca/rpc.cnf" -key client.key -subj '/CN=BCM Compute TEST RPC client' \
  -out "$work/client.csr"
serial=$(openssl rand -hex 16)
openssl x509 -req -in "$work/client.csr" -CA ca.pem -CAkey "$ca/ca.key" -set_serial "0x$serial" \
  -days 90 -sha256 -extfile "$ca/rpc.cnf" -extensions client -out "$work/client.pem"
openssl verify -purpose sslclient -CAfile ca.pem "$work/client.pem"
openssl x509 -in "$work/client.pem" -pubkey -noout > "$work/cert.pub"
openssl pkey -in client.key -pubout > "$work/key.pub"
cmp -s "$work/key.pub" "$work/cert.pub"
chown root:bcm-api "$work/client.pem"
chmod 0640 "$work/client.pem"
mv -fT "$work/client.pem" client.pem
EOF
chmod 0700 "$home/bin/renew"

# Only systemd reads the credential files. Neither daemon can access BCM's keys.
set -C
daemon() {
  cat <<'EOF'
[Service]
DynamicUser=yes
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_UNIX
InaccessiblePaths=/srv/bcm/compute/client /srv/bcm/compute/private /srv/bcm/data /srv/bcm/config
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30s
TasksMax=128
EOF
}
{
  printf '[Unit]\nDescription=BCM Compute TEST loopback frps\n'
  daemon
  cat <<'EOF'
EnvironmentFile=/srv/bcm/compute/private/frps.env
ExecStart=/srv/bcm/compute/bin/frps -c /srv/bcm/compute/frps.toml

[Install]
WantedBy=multi-user.target
EOF
} > "$units/$frps"
{
  printf '[Unit]\nDescription=BCM Compute TEST JetStream\n'
  daemon
  cat <<'EOF'
StateDirectory=bcm-compute-jetstream
StateDirectoryMode=0700
EnvironmentFile=/srv/bcm/compute/private/nats.env
ExecStart=/srv/bcm/compute/bin/nats-server -c /srv/bcm/compute/nats.conf

[Install]
WantedBy=multi-user.target
EOF
} > "$units/$nats"
cat > "$units/$renew" <<'EOF'
[Unit]
Description=Renew BCM Compute TEST client certificate

[Service]
Type=oneshot
ExecStart=/srv/bcm/compute/bin/renew
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=CAP_CHOWN
PrivateNetwork=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=/srv/bcm/compute/client
TimeoutStartSec=60s
EOF
cat > "$units/$timer" <<'EOF'
[Unit]
Description=Check BCM Compute TEST client certificate daily

[Timer]
OnCalendar=daily
RandomizedDelaySec=1h
Persistent=yes

[Install]
WantedBy=timers.target
EOF
chmod 0644 "$units/$frps" "$units/$nats" "$units/$renew" "$units/$timer"
systemctl daemon-reload
systemctl start "$renew"
openssl verify -purpose sslclient -CAfile "$client/ca.pem" "$client/client.pem"
systemctl enable --now "$nats" "$frps" "$timer"
for port in 18131 18133; do
  for attempt in {1..30}; do
    bound=$(listeners "$port")
    [[ -z "$bound" ]] || break
    sleep 0.5
  done
  [[ "$bound" == "127.0.0.1:$port" ]] || { echo "Missing loopback listener on $port" >&2; exit 1; }
done
for name in "$nats" "$frps" "$timer"; do
  systemctl is-enabled --quiet "$name"
  systemctl is-active --quiet "$name"
done
