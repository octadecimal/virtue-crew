#!/usr/bin/env bash
set -euo pipefail

if [[ ${1:-} != --isolated ]]; then
  exec unshare --net bash "$0" --isolated
fi
[[ $(readlink /proc/self/ns/net) != "$(readlink /proc/1/ns/net)" ]]

cd "$(dirname "$0")"
# The peer has no route off this test link. Its public test address is simulated.
unshare --net sleep infinity &
peer=$!
trap 'kill "$peer"; wait "$peer" || true' EXIT
within_peer() { nsenter --target "$peer" --net -- "$@"; }
for ((attempt=0; attempt<100; attempt++)); do
  [[ $(readlink "/proc/$peer/ns/net") != "$(readlink /proc/self/ns/net)" ]] && break
  sleep .01
done
[[ $(readlink "/proc/$peer/ns/net") != "$(readlink /proc/self/ns/net)" ]]

ip link set lo up
ip addr add 9.9.9.9/32 dev lo
ip link add vc-app type veth peer name vc-peer netns "$peer"
ip addr add 10.0.0.1/24 dev vc-app
ip link set vc-app up
within_peer ip addr add 10.0.0.2/24 dev vc-peer
within_peer ip addr add 8.8.8.8/32 dev vc-peer
within_peer ip addr add 169.254.169.254/32 dev vc-peer
within_peer ip link set vc-peer up
ip route add default via 10.0.0.2

fixture=$(cat <<'PY'
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading

def listen(host, port):
    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind((host, port))
    server.listen()
    return server

def echo(server):
    while True:
        with server.accept()[0] as connection:
            connection.sendall(b'ok')

def connect(host, port):
    with socket.create_connection((host, port), timeout=1) as connection:
        assert connection.recv(2) == b'ok'

blocked = [('8.8.8.8', 80), ('10.0.0.2', 443), ('169.254.169.254', 443),
           ('127.0.0.1', 443), ('9.9.9.9', 443), ('127.0.0.1', 53)]

if sys.argv[1] == 'peer':
    threading.Thread(target=echo, args=(listen('0.0.0.0', 80),), daemon=True).start()
    server = listen('0.0.0.0', 443)
    print('ready', flush=True)
    echo(server)
elif sys.argv[1] == 'app':
    assert os.readlink('/proc/self/ns/net') == sys.argv[2], 'service must use the test namespace'
    for family in (socket.AF_UNIX, socket.AF_INET6):
        try:
            socket.socket(family).close()
        except OSError:
            continue
        raise AssertionError(f'service could open a {family.name} socket')
    connect('8.8.8.8', 443)
    connect('127.0.0.53', 53)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as dns:
        dns.settimeout(1)
        dns.sendto(b'query', ('127.0.0.53', 53))
        assert dns.recv(2) == b'ok'
    for host, port in blocked:
        try:
            connect(host, port)
        except OSError:
            continue
        raise AssertionError(f'service egress to {host}:{port} was allowed')
    server = listen('127.0.0.1', 3081)
    print('ready', flush=True)
    echo(server)
else:
    peer, namespace = sys.argv[1:]
    for host, port in [('0.0.0.0', 53), ('0.0.0.0', 443)]:
        threading.Thread(target=echo, args=(listen(host, port),), daemon=True).start()

    def udp_dns():
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as server:
            server.bind(('127.0.0.53', 53))
            ready.set()
            _, client = server.recvfrom(64)
            server.sendto(b'ok', client)

    ready = threading.Event()
    threading.Thread(target=udp_dns, daemon=True).start()
    assert ready.wait(1)
    python = sys.orig_argv[:3]
    remote = subprocess.Popen(['nsenter', '--target', peer, '--net', '--', *python, 'peer'],
                              stdout=subprocess.PIPE)
    try:
        assert remote.stdout.readline() == b'ready\n'
        for host, port in blocked:
            connect(host, port)
        nft = shutil.which('nft')
        assert nft, 'nft is required'
        with tempfile.TemporaryDirectory() as scratch:
            rules = Path(scratch) / 'egress.nft'
            unit = f'virtue-crew-egress-test-{os.getpid()}'
            run = ['systemd-run', '--quiet', '--pipe', '--wait', '--collect',
                   '-p', 'User=65534', '-p', 'RuntimeMaxSec=20', '-p', f'NetworkNamespacePath={namespace}']
            if 'LD_LIBRARY_PATH' in os.environ:
                run += ['--setenv=LD_LIBRARY_PATH=' + os.environ['LD_LIBRARY_PATH']]
            for line in Path('virtue-crew.service').read_text().splitlines():
                if line.startswith(('RestrictAddressFamilies=', 'SystemCall', 'NoNewPrivileges=', 'IPAddress')):
                    run += ['-p', line]
                if line.startswith('ExecStartPre='):
                    # Keep privileged nft updates inside the test namespace even if
                    # systemd changes which sandbox flags the + prefix bypasses.
                    run += ['-p', line.replace('/usr/sbin/nft', f'/usr/bin/nsenter --net={namespace} -- {nft}')
                                      .replace('/etc/virtue-crew/egress.nft', str(rules))]

            missing = subprocess.run([*run, '/bin/echo', 'unexpected start'], capture_output=True)
            assert missing.returncode and b'unexpected start' not in missing.stdout
            rules.write_text(Path('egress.nft').read_text().replace('"virtue-crew"', '65534'))
            subprocess.run([nft, 'add', 'table', 'ip', 'vc_unrelated'], check=True)
            subprocess.run([*run, '/usr/bin/true'], check=True)
            app_command = [*run, '--unit', unit, *python, 'app', os.readlink(namespace)]
            with subprocess.Popen(app_command, stdout=subprocess.PIPE) as app:
                try:
                    assert app.stdout.readline() == b'ready\n', 'service egress check failed'
                    connect('127.0.0.1', 3081)
                    subprocess.run([nft, 'list', 'table', 'ip', 'vc_unrelated'], check=True,
                                   stdout=subprocess.DEVNULL)
                finally:
                    subprocess.run(['systemctl', 'stop', unit], check=False, capture_output=True)
    finally:
        remote.terminate()
        remote.wait()
    print('Service egress checks passed')
PY
)
python3 -c "$fixture" "$peer" "/proc/$$/ns/net"
