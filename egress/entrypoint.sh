#!/usr/bin/env bash
# ZETATECH egress firewall entrypoint

set -Eeuo pipefail

MODE="${EGRESS_MODE:-monitor}"
SUBNET="${ZETATECH_SUBNET:?ZETATECH_SUBNET required}"
GW="${ZETATECH_GATEWAY:?ZETATECH_GATEWAY required}"
SUBNET6="${ZETATECH_SUBNET6:-}"
FILTER_GW="${EGRESS_FILTER_GATEWAY:-0}"
TIMEOUT="${IPSET_TIMEOUT:-21600}"
LISTS=/etc/egress
LOGDIR=/var/log/egress
CONF=/run/egress/dnsmasq.conf

IPT=iptables
command -v iptables-nft >/dev/null 2>&1 && IPT=iptables-nft
[ -n "${IPTABLES_BIN:-}" ] && IPT="$IPTABLES_BIN"

IP6T=ip6tables
command -v ip6tables-nft >/dev/null 2>&1 && IP6T=ip6tables-nft
[ -n "${IP6TABLES_BIN:-}" ] && IP6T="$IP6TABLES_BIN"

BOOT_CMT="zetatech-egress-bootstrap-deny"
V6_CMT="zetatech-egress-v6-deny"

log() { echo "[egress] $*"; }

case "$MODE" in monitor|enforce|off) ;; *) log "invalid EGRESS_MODE=$MODE"; exit 1 ;; esac

read_list() {
  [ -f "$1" ] || return 0
  sed -e 's/#.*//' -e 's/[[:space:]]//g' "$1" | tr 'A-Z' 'a-z' | sed -e 's/^\*\.//' -e 's/^\.//' | grep -v '^$' || true
}

ensure_docker_user() {
  $IPT -L DOCKER-USER -n >/dev/null 2>&1 || { $IPT -N DOCKER-USER; $IPT -I FORWARD -j DOCKER-USER; }
  if [ -n "$SUBNET6" ] && command -v "$IP6T" >/dev/null 2>&1; then
    $IP6T -L DOCKER-USER -n >/dev/null 2>&1 || { $IP6T -N DOCKER-USER; $IP6T -I FORWARD -j DOCKER-USER; }
  fi
}

# Block subnet egress up front in enforce mode so setup failures fail closed.
bootstrap_deny() {
  [ "$MODE" = enforce ] || return 0
  $IPT -I DOCKER-USER 1 -s "$SUBNET" ! -d "$SUBNET" -m comment --comment "$BOOT_CMT" -j DROP
  if [ -n "$SUBNET6" ] && command -v "$IP6T" >/dev/null 2>&1; then
    $IP6T -I DOCKER-USER 1 -s "$SUBNET6" -m comment --comment "$BOOT_CMT" -j DROP 2>/dev/null \
      || log "WARN: ip6tables unavailable; IPv6 egress NOT filtered"
  elif command -v "$IP6T" >/dev/null 2>&1; then
    log "WARN: ZETATECH_SUBNET6 unset; IPv6 egress is NOT filtered (keep the ZETATECH network IPv4-only)"
  fi
}

remove_bootstrap_deny() {
  [ "$MODE" = enforce ] || return 0
  while $IPT -C DOCKER-USER -s "$SUBNET" ! -d "$SUBNET" -m comment --comment "$BOOT_CMT" -j DROP 2>/dev/null; do
    $IPT -D DOCKER-USER -s "$SUBNET" ! -d "$SUBNET" -m comment --comment "$BOOT_CMT" -j DROP
  done
  [ -n "$SUBNET6" ] && command -v "$IP6T" >/dev/null 2>&1 && \
    while $IP6T -C DOCKER-USER -s "$SUBNET6" -m comment --comment "$BOOT_CMT" -j DROP 2>/dev/null; do
      $IP6T -D DOCKER-USER -s "$SUBNET6" -m comment --comment "$BOOT_CMT" -j DROP
    done
  return 0
}

cleanup_rules() {
  remove_bootstrap_deny
  while $IPT -C DOCKER-USER -s "$SUBNET" ! -d "$SUBNET" -j ZETATECH-EGRESS 2>/dev/null; do
    $IPT -D DOCKER-USER -s "$SUBNET" ! -d "$SUBNET" -j ZETATECH-EGRESS
  done
  $IPT -F ZETATECH-EGRESS 2>/dev/null || true
  $IPT -X ZETATECH-EGRESS 2>/dev/null || true

  while $IPT -C INPUT -s "$SUBNET" -d "$GW" -j ZETATECH-EGRESS-HOST 2>/dev/null; do
    $IPT -D INPUT -s "$SUBNET" -d "$GW" -j ZETATECH-EGRESS-HOST
  done
  $IPT -F ZETATECH-EGRESS-HOST 2>/dev/null || true
  $IPT -X ZETATECH-EGRESS-HOST 2>/dev/null || true

  while $IPT -t nat -C PREROUTING -s "$SUBNET" -j ZETATECH-DNS 2>/dev/null; do
    $IPT -t nat -D PREROUTING -s "$SUBNET" -j ZETATECH-DNS
  done
  $IPT -t nat -F ZETATECH-DNS 2>/dev/null || true
  $IPT -t nat -X ZETATECH-DNS 2>/dev/null || true

  if [ -n "$SUBNET6" ] && command -v "$IP6T" >/dev/null 2>&1; then
    while $IP6T -C DOCKER-USER -s "$SUBNET6" -m comment --comment "$V6_CMT" -j DROP 2>/dev/null; do
      $IP6T -D DOCKER-USER -s "$SUBNET6" -m comment --comment "$V6_CMT" -j DROP
    done
  fi
}

apply_rules() {
  ipset create zetatech_allow hash:ip timeout "$TIMEOUT" -exist
  ipset flush zetatech_allow
  ipset create zetatech_scope hash:net -exist
  ipset flush zetatech_scope

  local n=0
  while read -r cidr; do ipset add zetatech_scope "$cidr" -exist && n=$((n+1)); done < <(read_list "$LISTS/scope-cidrs.txt")
  log "scope CIDRs loaded: $n"

  [ "$MODE" = off ] && { log "mode off: no firewall rules"; return; }

  # Force all container DNS queries through dnsmasq so resolved IPs populate zetatech_allow.
  $IPT -t nat -N ZETATECH-DNS
  $IPT -t nat -A ZETATECH-DNS -d "$GW" -j RETURN
  $IPT -t nat -A ZETATECH-DNS -p udp --dport 53 -j DNAT --to-destination "$GW:53"
  $IPT -t nat -A ZETATECH-DNS -p tcp --dport 53 -j DNAT --to-destination "$GW:53"
  $IPT -t nat -I PREROUTING 1 -s "$SUBNET" -j ZETATECH-DNS

  $IPT -N ZETATECH-EGRESS
  $IPT -A ZETATECH-EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  $IPT -A ZETATECH-EGRESS -m set --match-set zetatech_allow dst -j RETURN
  $IPT -A ZETATECH-EGRESS -m set --match-set zetatech_scope dst -j RETURN
  $IPT -A ZETATECH-EGRESS -m limit --limit 30/min --limit-burst 60 -j LOG --log-prefix "ZETATECH-EGRESS-$MODE " --log-level 4
  if [ "$MODE" = enforce ]; then
    $IPT -A ZETATECH-EGRESS -p tcp -j REJECT --reject-with tcp-reset
    $IPT -A ZETATECH-EGRESS -j REJECT --reject-with icmp-port-unreachable
  else
    $IPT -A ZETATECH-EGRESS -j RETURN
  fi
  $IPT -I DOCKER-USER 1 -s "$SUBNET" ! -d "$SUBNET" -j ZETATECH-EGRESS

  # Block non-DNS container-to-gateway traffic when enabled.
  if [ "$MODE" = enforce ] && [ "$FILTER_GW" = 1 ]; then
    $IPT -N ZETATECH-EGRESS-HOST 2>/dev/null || $IPT -F ZETATECH-EGRESS-HOST
    $IPT -A ZETATECH-EGRESS-HOST -p udp --dport 53 -j RETURN
    $IPT -A ZETATECH-EGRESS-HOST -p tcp --dport 53 -j RETURN
    $IPT -A ZETATECH-EGRESS-HOST -j REJECT --reject-with icmp-port-unreachable
    $IPT -I INPUT 1 -s "$SUBNET" -d "$GW" -j ZETATECH-EGRESS-HOST
    log "gateway filter on: only DNS to $GW allowed from the subnet"
  fi

  if [ "$MODE" = enforce ] && [ -n "$SUBNET6" ] && command -v "$IP6T" >/dev/null 2>&1; then
    $IP6T -I DOCKER-USER 1 -s "$SUBNET6" -m comment --comment "$V6_CMT" -j DROP
    log "IPv6 egress deny installed (subnet6=$SUBNET6)"
  fi

  log "firewall rules applied (mode=$MODE, subnet=$SUBNET)"
}

write_dnsmasq_conf() {
  mkdir -p "$(dirname "$CONF")" "$LOGDIR"
  {
    echo "listen-address=$GW"
    echo "bind-dynamic"
    echo "except-interface=lo"
    echo "no-hosts"
    echo "cache-size=10000"
    echo "log-queries=extra"
    echo "log-facility=$LOGDIR/dnsmasq.log"
    if [ -n "${UPSTREAM_DNS:-}" ]; then
      echo "no-resolv"
      IFS=',' read -ra ups <<< "$UPSTREAM_DNS"
      for u in "${ups[@]}"; do echo "server=$u"; done
    fi
  } > "$CONF"

  local n=0
  while read -r d; do echo "ipset=/$d/zetatech_allow" >> "$CONF"; n=$((n+1)); done < <(read_list "$LISTS/base-domains.txt"; read_list "$LISTS/scope-domains.txt")
  log "allowed domain suffixes: $n"
}

on_term() { log "stopping"; [ -n "${DNSMASQ_PID:-}" ] && kill "$DNSMASQ_PID" 2>/dev/null || true; cleanup_rules; exit 0; }
trap on_term TERM INT

on_setup_err() { local rc=$?; log "FATAL: setup failed (rc=$rc); fail-closed deny left in place, exiting for restart"; exit "$rc"; }
trap on_setup_err ERR

cleanup_rules
ensure_docker_user
bootstrap_deny
apply_rules
write_dnsmasq_conf
dnsmasq --test -C "$CONF"
remove_bootstrap_deny
trap - ERR

dnsmasq -k -C "$CONF" &
DNSMASQ_PID=$!
log "dnsmasq listening on $GW:53 (pid $DNSMASQ_PID)"
wait "$DNSMASQ_PID"
log "dnsmasq exited; rules left in place"
exit 1
