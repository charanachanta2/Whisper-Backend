#!/usr/bin/env bash
# Run in Oracle Cloud Shell. Creates the network, ports, login key and free server for Hush.
# Safe to run again: it reuses whatever is already there. Uses Always Free sizes only.
set -euo pipefail
C="${OCI_TENANCY:?Run this in Oracle Cloud Shell}"; KEY="$HOME/.ssh/hush"
one() { local v; v=$("$@" --raw-output 2>/dev/null || true); [ "$v" = null ] && v=""; printf %s "$v"; }

echo "1/4 Network"
VCN=$(one oci network vcn list -c "$C" --display-name hush-net --lifecycle-state AVAILABLE --query 'data[0].id')
[ -n "$VCN" ] || VCN=$(oci network vcn create -c "$C" --display-name hush-net --dns-label hushnet --cidr-blocks '["10.0.0.0/16"]' --wait-for-state AVAILABLE --query data.id --raw-output)
IGW=$(one oci network internet-gateway list -c "$C" --vcn-id "$VCN" --query 'data[0].id')
[ -n "$IGW" ] || IGW=$(oci network internet-gateway create -c "$C" --vcn-id "$VCN" --is-enabled true --display-name hush-internet --wait-for-state AVAILABLE --query data.id --raw-output)
RT=$(oci network vcn get --vcn-id "$VCN" --query 'data."default-route-table-id"' --raw-output)
SL=$(oci network vcn get --vcn-id "$VCN" --query 'data."default-security-list-id"' --raw-output)
oci network route-table update --rt-id "$RT" --force --route-rules "[{\"destination\":\"0.0.0.0/0\",\"destinationType\":\"CIDR_BLOCK\",\"networkEntityId\":\"$IGW\"}]" >/dev/null

echo "2/4 Ports: 22, 80, 443, 3478 and 49160-49200"
rule() { local n=$([ "$1" = 6 ] && echo tcpOptions || echo udpOptions); printf '{"source":"0.0.0.0/0","protocol":"%s","%s":{"destinationPortRange":{"min":%s,"max":%s}}}' "$1" "$n" "$2" "$3"; }
RULES="[$(rule 6 22 22),$(rule 6 80 80),$(rule 6 443 443),$(rule 17 443 443),$(rule 6 3478 3478),$(rule 17 3478 3478),$(rule 17 49160 49200),{\"source\":\"0.0.0.0/0\",\"protocol\":\"1\",\"icmpOptions\":{\"type\":3,\"code\":4}}]"
oci network security-list update --security-list-id "$SL" --force --ingress-security-rules "$RULES" >/dev/null
SUB=$(one oci network subnet list -c "$C" --vcn-id "$VCN" --display-name hush-public --query 'data[0].id')
[ -n "$SUB" ] || SUB=$(oci network subnet create -c "$C" --vcn-id "$VCN" --display-name hush-public --dns-label pub --cidr-block 10.0.0.0/24 --wait-for-state AVAILABLE --query data.id --raw-output)

echo "3/4 Login key (stays in this Cloud Shell)"
mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; [ -f "$KEY" ] || ssh-keygen -q -t rsa -b 4096 -N "" -C hush -f "$KEY"

echo "4/4 Server: Ubuntu 24.04, 50 GB disk, Always Free sizes only"
ID=""; for s in RUNNING PROVISIONING STARTING; do [ -n "$ID" ] || ID=$(one oci compute instance list -c "$C" --display-name hush --lifecycle-state $s --query 'data[0].id'); done
launch() { # shape, ocpus, memory in GB (the last two only for the Arm shape)
  local shape=$1 img ad cfg=(); [ -z "${2:-}" ] || cfg=(--shape-config "{\"ocpus\":$2,\"memoryInGBs\":$3}")
  echo "  trying $shape ${2:+$2 OCPU, $3 GB}"
  img=$(oci compute image list -c "$C" --operating-system "Canonical Ubuntu" --operating-system-version 24.04 --shape "$shape" --sort-by TIMECREATED --sort-order DESC --query 'data[0].id' --raw-output)
  for ad in $(oci iam availability-domain list --query "join(' ', data[].name)" --raw-output | tr -d '"'); do
    if ID=$(oci --no-retry compute instance launch -c "$C" --availability-domain "$ad" --display-name hush --shape "$shape" ${cfg[@]+"${cfg[@]}"} --image-id "$img" --boot-volume-size-in-gbs 50 --subnet-id "$SUB" --assign-public-ip true --ssh-authorized-keys-file "$KEY.pub" --wait-for-state RUNNING --query data.id --raw-output 2>/tmp/hush.err); then return 0; fi
    ID=""; grep -oE '"message": "[^"]*"' /tmp/hush.err | tail -1 || tail -3 /tmp/hush.err
  done
  return 1
}
# "bash create.sh micro" uses the small free AMD server, for when the Arm ones are full.
if [ -z "$ID" ]; then
  if [ "${1:-}" = micro ]; then launch VM.Standard.E2.1.Micro || true
  else launch VM.Standard.A1.Flex 2 12 || { sleep 75; false; } || launch VM.Standard.A1.Flex 1 6 || true; fi
fi
[ -n "$ID" ] || { echo "The server could not be created. If it says out of capacity, run this again later."; exit 1; }
IP=""; for _ in 1 2 3 4 5 6; do IP=$(one oci compute instance list-vnics --instance-id "$ID" --query 'data[0]."public-ip"'); [ -n "$IP" ] && break; sleep 5; done
echo "$IP" > "$HOME/hush-ip"
echo; echo "DONE. Server address: $IP"; echo "To log in:  ssh -i ~/.ssh/hush ubuntu@$IP"
