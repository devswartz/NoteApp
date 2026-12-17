#!/usr/bin/env python3
"""Describe the signing material stored in repository secrets, read-only (docs/APPLE-SIGNING-CI.md).

For each base64 .p12 secret it prints the certificate's subject, serial and dates; for each base64 provisioning profile its name,
UUID, type, app id, expiry, entitlement keys and the serials of the certificates it contains. It never prints a key, a password or
the device list. Secrets are read from the environment variables named on the command line:

    python3 scripts/ci/apple-signing-secrets.py p12:APPLE_MAS_APP_CERTIFICATE:APPLE_MAS_APP_CERTIFICATE_PASSWORD \
        profile:APPLE_MAS_PROVISION_PROFILE
"""
import base64
import os
import plistlib
import subprocess
import sys
import tempfile


def run(cmd, data=None, env=None):
    return subprocess.run(cmd, input=data, capture_output=True, env=env)


def describe_p12(name, pw_name):
    raw = os.environ.get(name, '').strip()
    if not raw:
        print(f'{name}: not set')
        return
    der = base64.b64decode(raw)
    env = dict(os.environ, P12_PASSWORD=os.environ.get(pw_name, ''))
    pem = b''
    for extra in ([], ['-legacy']):
        r = run(['openssl', 'pkcs12', '-nokeys', '-clcerts', '-passin', 'env:P12_PASSWORD', *extra], der, env)
        if r.returncode == 0 and b'BEGIN CERTIFICATE' in r.stdout:
            pem = r.stdout
            break
    if not pem:
        print(f'{name}: could not be opened with {pw_name} (wrong password or not a .p12)')
        return
    # Has it a private key? (Only the count is printed.)
    keys = 0
    for extra in ([], ['-legacy']):
        r = run(['openssl', 'pkcs12', '-nocerts', '-nodes', '-passin', 'env:P12_PASSWORD', *extra], der, env)
        if r.returncode == 0:
            keys = r.stdout.count(b'PRIVATE KEY-----') // 2
            break
    for block in pem.split(b'-----END CERTIFICATE-----')[:-1]:
        cert = block[block.index(b'-----BEGIN CERTIFICATE-----'):] + b'-----END CERTIFICATE-----\n'
        r = run(['openssl', 'x509', '-noout', '-subject', '-serial', '-startdate', '-enddate', '-nameopt', 'oneline'], cert)
        info = ' | '.join(line.strip() for line in r.stdout.decode().splitlines())
        print(f'{name}: {info} | private keys in file: {keys}')


def describe_profile(name):
    raw = os.environ.get(name, '').strip()
    if not raw:
        print(f'{name}: not set')
        return
    with tempfile.NamedTemporaryFile(suffix='.mobileprovision') as f:
        f.write(base64.b64decode(raw))
        f.flush()
        r = run(['openssl', 'smime', '-inform', 'der', '-verify', '-noverify', '-in', f.name])
    if r.returncode != 0:
        print(f'{name}: not a provisioning profile')
        return
    p = plistlib.loads(r.stdout)
    ent = p.get('Entitlements', {})
    serials = []
    for der in p.get('DeveloperCertificates', []):
        rr = run(['openssl', 'x509', '-inform', 'der', '-noout', '-serial', '-subject', '-nameopt', 'oneline'], der)
        serials.append(' '.join(rr.stdout.decode().split()))
    kind = 'ProvisionsAllDevices' if p.get('ProvisionsAllDevices') else ('has devices' if p.get('ProvisionedDevices') else 'no devices (store)')
    print(f"{name}: '{p.get('Name')}' uuid {p.get('UUID')} platform {p.get('Platform')} {kind} "
          f"app id {ent.get('application-identifier') or ent.get('com.apple.application-identifier')} "
          f"expires {p.get('ExpirationDate')}")
    print(f'{name}: entitlement keys: {", ".join(sorted(ent))}')
    for k in ('aps-environment', 'com.apple.developer.aps-environment', 'com.apple.security.application-groups',
              'com.apple.developer.associated-domains', 'beta-reports-active', 'get-task-allow'):
        if k in ent:
            print(f'{name}:   {k} = {ent[k]}')
    for s in serials:
        print(f'{name}: certificate {s}')


for arg in sys.argv[1:]:
    kind, *names = arg.split(':')
    if kind == 'p12':
        describe_p12(names[0], names[1])
    else:
        describe_profile(names[0])
