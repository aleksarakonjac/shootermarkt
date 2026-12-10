#!/usr/bin/env bash
# Shrink the SIUS test VM (Parallels) to its smallest size on the Mac's SSD.
#   1. Parallels: always shut down (never suspend → no RAM-sized .mem file), auto-compress, no Smart Guard snapshots
#   2. Windows: debloat.ps1 (updates off, bloat out, no pagefile/hiberfil/restore points, caches wiped, CompactOS)
#   3. pack data to the front of the disk, TRIM, shut down, compact the .hdd
# Usage: apps/sius-relay/dev-vm/slim-vm.sh ["Tiny11 ARM"]
set -euo pipefail
VM="${1:-Tiny11 ARM}"
HERE="$(cd "$(dirname "$0")" && pwd)"
info() { prlctl list -i "$VM"; }
HDD="$(info | sed -n "s/.*hdd0 .*image='\([^']*\)'.*/\1/p")"
BUNDLE="$(info | sed -n 's/^Home: *//p')"
MEM_MB="$(info | sed -n 's/.*memory size=\([0-9]*\)Mb.*/\1/p')"
free_mb() { df -m "$BUNDLE" | awk 'NR==2 {print $4}'; }
guest() { prlctl exec "$VM" "$@"; }
# exec can hang forever if Windows reboots under it, hence the alarm. Boot after a long shutdown can take several minutes; Parallels Tools must be up before exec works.
wait_guest() {
  for _ in $(seq 1 120); do perl -e 'alarm 15; exec @ARGV' prlctl exec "$VM" cmd /c "echo ok" 2>/dev/null | grep -q ok && return; sleep 5; done
  echo "Windows se nije podigao za 10 min (Parallels Tools ne odgovara)." >&2; exit 1
}

# Parallels needs RAM-sized free space just to start; a full Mac disk stops the VM mid-write and corrupts NTFS.
need=$(( MEM_MB + 3072 ))
if [ "$(free_mb)" -lt "$need" ]; then
  echo "Na Mac-u je slobodno $(free_mb) MB, treba bar $need MB (RAM VM-a + 3 GB). Oslobodi prostor pa pokreni ponovo." >&2
  exit 1
fi
echo "VM: $VM ($(du -sh "$BUNDLE" | cut -f1)), Mac slobodno: $(( $(free_mb) / 1024 )) GB"

prlctl set "$VM" --autostop shutdown --on-window-close shutdown --auto-compress on --smart-guard off >/dev/null

if ! info | grep -q '^State: running'; then prlctl start "$VM" >/dev/null; fi
wait_guest

# prlctl exec fails with "Unable to open new session" somewhere between 3000 and 4000 chars:
# ship the script gzip+base64 in chunks, unpack in the guest and parse it before running.
b64="$(gzip -9c "$HERE/debloat.ps1" | base64 | tr -d '\n')"
op=Set-Content
while [ -n "$b64" ]; do
  guest powershell -NoProfile -Command "$op -NoNewline -Path C:\\Windows\\Temp\\debloat.b64 -Value '${b64:0:2500}'" >/dev/null
  b64="${b64:2500}"; op=Add-Content
done
guest powershell -NoProfile -Command "\$ErrorActionPreference='Stop';\$b=[Convert]::FromBase64String((Get-Content -Raw C:\\Windows\\Temp\\debloat.b64));\$g=New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream(,\$b)),[IO.Compression.CompressionMode]::Decompress);\$t=(New-Object IO.StreamReader(\$g)).ReadToEnd();[void][scriptblock]::Create(\$t);Set-Content -Encoding UTF8 C:\\Windows\\Temp\\debloat.ps1 \$t"
echo "Debloat u Windows-u (10-20 min)…"
guest powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\Windows\Temp\debloat.ps1' 2>&1 | tr -d '\r' | grep -E '^(C: used|Defender|Restart)' || true

# Restart applies the pagefile removal (pagefile.sys is deleted at boot), then pack + TRIM.
# From inside: `prlctl restart` was seen to hang for minutes.
guest shutdown /r /f /t 5 >/dev/null 2>&1 || true
sleep 30
wait_guest
guest cmd /c "del /f /a C:\\pagefile.sys C:\\swapfile.sys" >/dev/null 2>&1 || true  # orphaned files stay behind; in use = not deleted
echo "Pakovanje podataka i TRIM…"
guest cmd /c "defrag C: /X /U & defrag C: /D & defrag C: /L" >/dev/null 2>&1 || true
guest powershell -NoProfile -Command "'C: used {0:N1} GB' -f ((Get-PSDrive C).Used/1GB)" 2>/dev/null | tr -d '\r' | grep used || true

prlctl stop "$VM" >/dev/null
echo "Sažimanje diska…"
prl_disk_tool compact --hdd "$HDD" >/dev/null
echo "Gotovo: VM $(du -sh "$BUNDLE" | cut -f1), Mac slobodno: $(( $(free_mb) / 1024 )) GB"
