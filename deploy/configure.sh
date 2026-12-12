#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ $EUID == 0 && -t 0 ]] || { echo "SSH로 접속 후 sudo bash deploy/configure.sh 를 실행하세요." >&2; exit 1; }
umask 077
install -d -m 0700 /var/lib/index-lab
exec 9>/var/lib/index-lab/deploy.lock
flock -n 9 || { echo '다른 배포 작업이 진행 중입니다.' >&2; exit 1; }
python3 - <<'PY'
import getpass
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import zipfile

state = Path('/var/lib/index-lab')
config = Path('.env')
if config.is_symlink():
    raise SystemExit('.env 심볼릭 링크를 사용할 수 없습니다.')
wallet = state / 'oracle-wallet'
values = {}
for source in [Path('deploy/env.example'), config]:
    if not source.exists():
        continue
    for line in source.read_text().splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        key, separator, raw = line.partition('=')
        if not separator or not re.fullmatch('[A-Z_][A-Z0-9_]*', key):
            raise SystemExit('env.example 형식의 환경 파일이 필요합니다.')
        if raw.startswith('"'):
            raw = json.loads(raw).replace('$$', '$')
        elif raw.startswith("'") and raw.endswith("'"):
            raw = raw[1:-1].replace("\\'", "'")
        values[key] = raw

print("모든 입력은 숨겨집니다. Enter를 누르면 현재 값을 유지합니다.", flush=True)
def prompt(label):
    return getpass.getpass(label + ' > ')

oauth_keys = ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'GITHUB_ADMIN_ID']
was_enabled = bool(values['GITHUB_CLIENT_ID'] or values['GITHUB_CLIENT_SECRET'])
choice = prompt('GitHub 관리자 로그인을 사용할까요? ' + ('[Y/n]' if was_enabled else '[y/N]')).strip().lower()
if choice not in ('', 'y', 'yes', 'n', 'no'):
    raise SystemExit('GitHub 로그인 사용 여부는 y 또는 n으로 입력하세요.')
if choice in ('y', 'yes') or (not choice and was_enabled):
    for key, label in zip(oauth_keys, ['GitHub OAuth Client ID', 'GitHub OAuth Client Secret',
                                       '관리자의 GitHub 숫자 사용자 ID']):
        values[key] = prompt(label).strip() or values[key]
    if not (values['GITHUB_CLIENT_ID'] and values['GITHUB_CLIENT_SECRET']):
        raise SystemExit('GitHub Client ID와 Secret을 함께 입력하세요.')
    if not re.fullmatch('[1-9][0-9]*', values['GITHUB_ADMIN_ID']):
        raise SystemExit('GITHUB_ADMIN_ID에는 1 이상의 GitHub 숫자 사용자 ID가 필요합니다.')
else:
    for key in oauth_keys:
        values[key] = ''

for key, label in [('OCI_DATABASE_ID', 'Autonomous DB OCID'),
                   ('OCI_COMPARTMENT_ID', 'DB가 속한 구획 OCID')]:
    values[key] = prompt(label).strip() or values[key]
if values['OCI_DATABASE_ID'] and not values['OCI_DATABASE_ID'].startswith('ocid1.autonomousdatabase.'):
    raise SystemExit('Autonomous DB OCID를 확인하세요.')
if values['OCI_COMPARTMENT_ID'] and not values['OCI_COMPARTMENT_ID'].startswith(('ocid1.compartment.', 'ocid1.tenancy.')):
    raise SystemExit('구획 또는 루트 테넌시 OCID를 확인하세요.')

archive = prompt('서버의 Wallet ZIP 절대 경로').strip()
alias = prompt('Wallet의 TNS 별칭 (권장 *_low)').strip()
password = prompt('INDEX_LAB DB 비밀번호')
if alias:
    if not re.fullmatch('[a-zA-Z0-9_.-]+', alias):
        raise SystemExit('TNS 별칭 형식을 확인하세요.')
    values['LAB_ORACLE_URL'] = f'jdbc:oracle:thin:@{alias}?TNS_ADMIN=/wallet'
if password:
    values['LAB_ORACLE_PASSWORD'] = password
if bool(values['LAB_ORACLE_URL']) != bool(values['LAB_ORACLE_PASSWORD']):
    raise SystemExit('TNS 별칭과 INDEX_LAB 비밀번호를 함께 입력하세요.')

def extract_wallet(archive, target):
    path = Path(archive)
    if not path.is_absolute() or path.is_symlink() or not path.is_file():
        raise SystemExit('Wallet ZIP의 절대 경로를 확인하세요.')
    allowed = {'tnsnames.ora', 'sqlnet.ora', 'ojdbc.properties', 'cwallet.sso',
               'ewallet.p12', 'keystore.jks', 'truststore.jks'}
    seen = set()
    with zipfile.ZipFile(path) as z:
        for entry in z.infolist():
            name = entry.filename
            if '/' in name or '\\' in name or stat.S_ISLNK(entry.external_attr >> 16):
                raise SystemExit('표준 Wallet ZIP의 최상위 파일만 허용합니다.')
            if name not in allowed:
                continue
            if name in seen or entry.file_size > 4 * 1024 * 1024:
                raise SystemExit('중복 또는 크기 제한을 초과한 항목입니다.')
            seen.add(name)
            dest = target / name
            dest.write_bytes(z.read(entry))
            os.chown(dest, 10001, 10001)
            dest.chmod(0o400)
    if not {'tnsnames.ora', 'cwallet.sso'} <= seen:
        raise SystemExit('Wallet에 tnsnames.ora와 cwallet.sso가 필요합니다.')
    os.chown(target, 10001, 10001)
    target.chmod(0o500)

with tempfile.TemporaryDirectory(dir=state) as tmp:
    staged = Path(tmp) / 'wallet'
    if archive:
        staged.mkdir()
        extract_wallet(archive, staged)
        values['LAB_WALLET_DIR'] = str(wallet)
        # Recreate the container after the bind-mounted directory is replaced.
        values['LAB_WALLET_REVISION'] = os.urandom(8).hex()
    if 'TNS_ADMIN=/wallet' in values['LAB_ORACLE_URL']:
        tns = (staged if archive else Path(values['LAB_WALLET_DIR'])) / 'tnsnames.ora'
        if not tns.is_file():
            raise SystemExit('사용할 Wallet ZIP을 지정하세요.')
        name = values['LAB_ORACLE_URL'].split('@')[-1].split('?')[0]
        if not re.search(r'^\s*' + re.escape(name) + r'\s*=', tns.read_text(), re.I | re.M):
            raise SystemExit('Wallet에 해당 TNS 별칭이 없습니다.')
    # Compose interpolates dollar signs inside double-quoted strings.
    with tempfile.NamedTemporaryFile('w', dir='.', prefix='.env.', delete=False) as output:
        for key, value in values.items():
            encoded = json.dumps(value.replace('$', '$$'), ensure_ascii=False)
            output.write(f'{key}={encoded}\n')
    previous = Path(tmp) / 'old-wallet'
    try:
        if archive:
            if wallet.exists():
                wallet.rename(previous)
            staged.rename(wallet)
        os.replace(output.name, config)
    except BaseException:
        if archive and wallet.exists() and not staged.exists():
            wallet.rename(staged)
        if previous.exists():
            previous.rename(wallet)
        Path(output.name).unlink(missing_ok=True)
        raise
print('환경 설정을 저장했습니다. sudo bash deploy/rollout.sh update 로 적용하세요.')
PY
