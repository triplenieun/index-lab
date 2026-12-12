# Index Lab 사전 설정과 OCI 배포

1~7번은 처음 설치할 때 계정과 접속 정보를 준비하는 단계입니다. 8번은 최초 배포, 9번은 기존 서비스 업데이트와 문제 해결에 사용하세요. 이미 배포된 서버는 최초 배포 절차를 반복할 필요가 없습니다.

GitHub Client Secret, Wallet ZIP, SSH 개인키, DB 비밀번호는 본인 PC와 VM에서만 다루세요. 채팅이나 스크린샷에 포함하지 마세요. 문제가 생기면 오류 코드와 어느 단계에서 발생했는지만 공유해 주세요.

## 1. Chrome에서 OCI 정보 확인

OCI 콘솔 우측 상단에서 배포 대상 리전을 선택하세요. Ubuntu VM에 Docker Engine, Docker Compose v2, Python 3, Git, curl, systemd가 있어야 합니다. 다음 항목을 확인해 두세요.

| 항목 | 찾는 위치 | 확인할 값 |
|---|---|---|
| VM 공인 IPv4 | Compute → Instances → 사용할 VM → Networking → Primary VNIC | 인증서와 OAuth 주소에 같은 IP 사용. 서버를 재생성할 예정이면 예약 공인 IP를 고려하세요. |
| VM OCID | Compute → Instances → 사용할 VM → Details → OCID → Copy | `ocid1.instance.`로 시작. 6번 동적 그룹에서 사용 |
| DB OCID | Oracle AI Database → Autonomous AI Databases → 사용할 DB → Details → OCID → Copy | `ocid1.autonomousdatabase.`로 시작. 7번에서 사용 |
| DB 구획 OCID | DB 상세의 Compartment 이름 확인 → Identity & Security → Compartments → 해당 구획 → OCID | `ocid1.compartment.`로 시작. 7번에서 사용 |
| 루트 구획일 때 | 우측 프로필 → Tenancy → Tenancy information → OCID | DB가 루트 구획에 있으면 구획 OCID로 `ocid1.tenancy.` 값을 사용 |

아래 절차는 mTLS로 접속하는 Autonomous Database를 기준으로 합니다. DB 상태가 Stopped라면 **Start**를 선택하고 Available이 된 다음 진행하세요. 메뉴를 찾기 어려우면 콘솔 상단 검색에 `Autonomous AI Databases`를 입력하세요.

## 2. Chrome에서 전용 DB 사용자 만들기

**방법 A · 사용자 생성 화면이 있을 때**. Database Actions에서 ADMIN으로 접속해 **Administration → Database Users → Create User**를 여세요. Username은 `INDEX_LAB`, Password와 Confirm Password는 본인 비밀번호 관리 도구로 생성한 영문 대문자·소문자·숫자를 섞은 24자리 값으로 채우세요. DATA 할당량은 8GB로 지정하세요. 관리자 권한, 무제한 할당량, Web Access, 첫 로그인 시 비밀번호 변경은 선택하지 마세요. 생성 후 아래 SQL 화면에서 1~2번과 5번만 진행합니다. 할당량을 지정하는 칸이 없었다면 5번 전에 `ALTER USER INDEX_LAB QUOTA 8G ON DATA;`를 실행하세요.

**방법 B · SQL 화면에서 계정을 만들 때**. 아래 1~5번을 진행하세요. SQL 본문에는 실제 비밀번호가 들어가지 않습니다.

1. **DB 상세 → Database Actions → SQL**을 선택하세요. 시작 페이지가 열리면 **Development → SQL**로 들어가세요. DB 로그인 창에는 사용자 `ADMIN`과 이 DB를 만들 때 설정했던 ADMIN 비밀번호를 사용합니다.
2. SQL Worksheet에서 아래 한 줄을 선택하고 **Run Statement**(▶)를 누르세요. 결과가 `ADMIN`인지 확인하세요.

```sql
SELECT USER FROM dual;
```

3. 비밀번호 관리 도구에서 **영문 대문자·소문자·숫자가 모두 들어간 24자리 무작위 문자열**을 새로 만들고 저장하세요. 아래 블록은 16~30자의 영숫자만 받습니다. 이 값은 이후 서버에서 입력할 **INDEX_LAB DB 비밀번호**입니다.
4. 아래 블록만 복사해 전체를 선택한 뒤 **Run Statement**로 실행하세요. `:lab_password`는 그대로 둡니다. 변수 입력 창에서 `lab_password` 값으로 방금 만든 문자열을 따옴표 없이 입력하세요. 화면에 값이 보일 수 있으므로 화면 공유는 잠시 끄세요.

```sql
DECLARE
    p VARCHAR2(128) := :lab_password;
BEGIN
    IF p IS NULL OR NOT REGEXP_LIKE(p, '^[A-Za-z0-9]{16,30}$', 'c') THEN
        RAISE_APPLICATION_ERROR(-20001, 'Use 16 to 30 alphanumeric characters.');
    END IF;
    EXECUTE IMMEDIATE 'CREATE USER INDEX_LAB IDENTIFIED BY "' || p ||
                      '" DEFAULT TABLESPACE DATA QUOTA 8G ON DATA';
END;
```

5. 생성이 성공하면 아래 권한 부여 문장과 확인 쿼리를 한 번에 하나씩 실행하세요. 결과에 `CREATE SESSION`과 `CREATE TABLE`이 나오면 됩니다. 8GB는 이 계정이 사용할 수 있는 최대치입니다.

```sql
GRANT CREATE SESSION, CREATE TABLE TO INDEX_LAB;
```

```sql
SELECT privilege FROM dba_sys_privs WHERE grantee = 'INDEX_LAB';
```

`ORA-01920`은 같은 이름이 이미 있다는 뜻입니다. 기존 계정의 용도를 먼저 확인하세요. 이 프로젝트를 위해 본인이 이미 만든 계정이면 생성 단계를 건너뛰고 권한을 확인하세요. SQLcl을 사용하는 경우에만 위 생성·권한 부여 절차 대신 저장소의 `deploy/oracle.sql`을 실행할 수 있습니다. [Oracle SQL Worksheet 실행 방법](https://docs.oracle.com/en/database/oracle/sql-developer-web/sdwad/sql-page.html)

## 3. Chrome에서 Wallet ZIP과 TNS 별칭 준비

1. OCI **DB 상세 → Database connection**을 여세요. **Wallet type → Instance wallet**을 선택하고 **Download wallet**을 누르세요.
2. Wallet 파일 보호용 비밀번호를 새로 지정하고 확인란에 다시 입력해 다운로드하세요. 7번에서 묻는 비밀번호는 2번의 `INDEX_LAB` 계정 비밀번호입니다. 이 구성은 Wallet 안의 자동 로그인 파일을 사용합니다.
3. Windows 다운로드 폴더에서 이번에 받은 ZIP 파일 이름을 `index-lab-wallet.zip`으로 정하세요. 파일 확장자가 숨겨져 있다면 탐색기 **보기 → 표시 → 파일 확장명**을 먼저 켜세요. 압축 상태로 보관하세요.
4. **Database connection → Connection strings**에서 mTLS용 TNS Name 중 `_low`로 끝나는 이름을 복사해 두세요. DB 표시 이름과 실제 TNS 이름은 다를 수 있습니다. 목록이 보이지 않으면 ZIP 안의 `tnsnames.ora`를 열어 `_low =`에서 등호 왼쪽의 이름만 확인하세요. [Oracle Wallet 다운로드 안내](https://docs.oracle.com/en-us/iaas/autonomous-database-serverless/doc/connect-download-wallet.html)
5. DB의 Network access에 IP 허용 목록을 사용한다면 VM이 DB에 접속할 때 사용하는 공인 IPv4에 `/32`를 붙여 추가하세요. NAT 게이트웨이를 사용한다면 해당 게이트웨이의 외부 주소를 입력하세요.

## 4. Windows PowerShell에서 Wallet 전송

**로컬 Windows PowerShell**을 여세요. 프롬프트가 `ubuntu@...`이면 별도의 PowerShell 탭을 여세요. 아래는 PowerShell 변수이므로 같은 탭에서 이어서 실행합니다. SSH 개인키는 PC에서 인증할 때만 사용합니다.

```powershell
$KeyPath = (Read-Host 'SSH 개인키 파일의 전체 경로').Trim('"')
$WalletZip = (Read-Host 'Wallet ZIP 파일의 전체 경로').Trim('"')
$PublicIp = (Read-Host 'VM의 공인 IPv4').Trim()
$SshUser = (Read-Host 'VM SSH 사용자 이름 (Ubuntu 이미지 기본값 ubuntu)').Trim()
if (-not $SshUser) { $SshUser = 'ubuntu' }
$Server = "$SshUser@$PublicIp"
Get-Item -LiteralPath $KeyPath, $WalletZip
```

두 파일이 확인되면 아래 명령을 차례로 실행하세요. Wallet은 SSH 계정의 전용 디렉터리에 두고, 소스 코드는 7번에서 별도로 받습니다.

```powershell
ssh.exe -i "$KeyPath" $Server 'install -d -m 700 ~/index-lab-private'
scp.exe -i "$KeyPath" "$WalletZip" "${Server}:index-lab-private/wallet.zip"
ssh.exe -i "$KeyPath" $Server 'chmod 600 ~/index-lab-private/wallet.zip'
```

## 5. Chrome에서 TCP 443과 GitHub 로그인 준비

**OCI에서 443 열기**. Compute → Instances → 배포 대상 VM → Networking → Primary VNIC → Subnet 이름 → Security → Security Lists → 연결된 목록 → Security rules → Ingress Rules를 여세요. 동일한 규칙이 없다면 **Add Ingress Rules**에서 아래 값을 저장하세요. 포트폴리오와 인증서 갱신에 쓰는 기존 80번 규칙은 유지하세요.

| 항목 | 값 |
|---|---|
| Stateless | 체크 해제 |
| Source Type / Source CIDR | CIDR / `0.0.0.0/0` |
| IP Protocol | TCP |
| Source Port Range | All |
| Destination Port Range | `443` |
| Description | Index Lab HTTPS |

**GitHub OAuth 앱 등록**. 실험을 관리할 GitHub 계정으로 로그인하고 OAuth 앱을 등록하세요. GitHub 프로필 → Settings → Developer settings → OAuth Apps → New OAuth App으로 이동합니다. 아래의 `<공인 IPv4>` 부분은 VM의 실제 주소로 바꾸세요. [새 OAuth 앱 등록](https://github.com/settings/applications/new)

| 필드 | 값 |
|---|---|
| Application name | `Index Lab` |
| Homepage URL | `https://<공인 IPv4>/index-lab/` |
| Redirect URIs → Redirect URI (Authorization callback URL) | `https://<공인 IPv4>/index-lab/login/oauth2/code/github` |
| Allow wildcard matching | 체크 해제 |
| Enable Device Flow | 체크 해제 |

**Register application**을 누르세요. 화면의 **Client ID**를 보관하고 **Generate a new client secret**을 눌러 **Client Secret**을 비밀번호 관리 도구에 저장하세요. 관리자 권한을 받을 계정의 **숫자 사용자 ID**는 기본값이 없습니다. 로컬 PowerShell에서 아래 명령을 실행하고 로그인명과 ID를 함께 확인하세요. 이 숫자와 앱 자격 증명을 7번에서 입력합니다. [GitHub OAuth 등록 도움말](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)

```powershell
$GithubLogin = (Read-Host '관리자로 지정할 GitHub 사용자 이름').Trim()
Invoke-RestMethod "https://api.github.com/users/$GithubLogin" | Select-Object login, id
```

## 6. OCI에서 DB 전체 CPU 사용률 읽기 허용

이 단계는 1분 단위 CPU 그래프에 필요합니다. IAM 권한이 준비되지 않았다면 7번의 OCI OCID 두 항목을 건너뛰어도 SQL 실험을 진행할 수 있습니다.

1. **Identity & Security → Domains → Default → Dynamic groups → Create dynamic group**을 선택하세요. 이름은 `IndexLabMonitoring`, 설명은 `Index Lab VM monitoring access`로 정하세요.
2. **Rule 1**에 아래 조건을 입력하고 `<VM OCID>` 전체를 1번에서 확인한 VM의 OCID로 바꿔 저장하세요. 작은따옴표는 남깁니다.

```text
instance.id = '<VM OCID>'
```

3. **Identity & Security → Policies**에서 루트 구획을 선택하고 **Create Policy**를 누르세요. 이름은 `IndexLabReadMetrics`, 설명은 `Read Autonomous DB metrics`로 지정하세요. **Show manual editor**를 켜고 아래 두 경우 중 해당하는 정책 한 줄만 입력하세요.

DB가 루트 구획에 있는 경우입니다. 테넌시 범위에서 Autonomous DB 지표 읽기를 허용합니다.

```text
Allow dynamic-group IndexLabMonitoring to read metrics in tenancy where target.metrics.namespace='oci_autonomous_database'
```

DB가 별도 구획에 있다면 `<DB 구획 이름>`을 실제 이름으로 바꿔 해당 구획으로 범위를 제한하세요.

```text
Allow dynamic-group IndexLabMonitoring to read metrics in compartment <DB 구획 이름> where target.metrics.namespace='oci_autonomous_database'
```

4. **Create**로 저장하세요. 동적 그룹과 정책 적용까지 시간이 걸릴 수 있습니다. 앱은 해당 VM의 Instance Principal로 인증합니다. [동적 그룹 만들기](https://docs.oracle.com/en-us/iaas/Content/Identity/dynamicgroups/To_create_a_dynamic_group.htm) · [OCI Monitoring 권한](https://docs.oracle.com/en-us/iaas/Content/Identity/policyreference/monitoringpolicyreference.htm)

## 7. SSH 창에서 비공개 설정 입력

4번에서 사용한 PowerShell에서 연결하세요. 이미 SSH로 접속된 창이 있다면 그 창을 사용해도 됩니다.

```powershell
ssh.exe -i "$KeyPath" $Server
```

이제 **VM의 SSH 창**에서 진행합니다. 아래는 기존 포트폴리오가 `~/deploy/portfolio`에 있을 때의 예시입니다. 공개 저장소의 **Code → HTTPS**에서 복제 주소를 복사하세요. 상위 폴더 안에 두 독립 저장소가 나란히 놓이도록 처음 한 번 복제합니다.

```bash
mkdir -p ~/deploy
cd ~/deploy
read -r -p 'Index Lab 저장소의 공개 HTTPS 복제 주소 > ' repo_url
git clone -- "$repo_url" index-lab
```

이미 프로젝트 전체가 서버에 있다면 복제 단계를 건너뛰세요. 이후 모든 `deploy/…` 명령은 **Index Lab 저장소 루트**에서 실행합니다. 아래 첫 번째 명령으로 Wallet의 절대 경로를 확인해 두세요.

```bash
realpath ~/index-lab-private/wallet.zip
cd ~/deploy/index-lab
sudo bash deploy/configure.sh
```

관리자 로그인을 사용할지 먼저 선택합니다. 새 서버에서는 기본으로 꺼져 있으며 `y`를 입력하면 GitHub 자격 증명과 관리자 ID를 묻습니다. 비밀 입력란은 붙여넣어도 글자나 별표가 나타나지 않습니다. 값을 따옴표 없이 입력하고 Enter를 누르세요.

| 순서 | 입력할 값 |
|---|---|
| 1–3 (관리자 로그인 사용 시) | GitHub OAuth Client ID, Client Secret, 관리자 계정의 숫자 사용자 ID |
| 다음 | DB OCID (`ocid1.autonomousdatabase.…`) |
| 다음 | DB 구획 OCID, 루트일 때는 테넌시 OCID |
| 다음 | 위 `realpath` 출력에 표시된 Wallet ZIP의 절대 경로 |
| 다음 | 3번에서 확인한 `_low` TNS 별칭 |
| 마지막 | 2번에서 정한 INDEX_LAB DB 비밀번호 |

저장 성공 메시지가 나오면 아래 명령으로 권한과 파일 존재만 확인하세요.

```bash
sudo stat -c '%a %U %n' .env
sudo stat -c '%a %u %n' /var/lib/index-lab/oracle-wallet/cwallet.sso
```

첫 줄이 `600 root`, 두 번째가 `400 10001`로 시작해야 합니다. OCI Monitoring을 사용한다면 같은 폴더에서 `sudoedit .env`로 `OCI_REGION`에 **DB 리전 식별자**를 지정하세요. 기존 포트폴리오 네트워크 이름이 다르면 `PORTFOLIO_NETWORK`도 맞추세요. 계정·Wallet 교체는 `sudo bash deploy/configure.sh`를 다시 실행합니다. **update 명령은 최초 배포 이후에 사용하세요.**

## 8. 최초 배포

배포 스크립트는 기본으로 Index Lab 저장소와 같은 상위 폴더의 `portfolio/`를 찾습니다. 기존 포트폴리오가 다른 경로에 있으면 배포할 때마다 `sudo env PORTFOLIO_DIR="/실제/절대경로" …`로 지정하세요. 아래 명령은 기본 폴더 구성을 사용합니다.

### 공개 화면 확인

기존 포트폴리오는 Compose 프로젝트명이 `portfolio`, 서비스 이름이 `nginx`이고 `./public`과 `./nginx.conf`를 바인드 마운트해야 합니다. 배포 스크립트는 기존 Nginx 설정을 [기준 설정](portfolio-original.conf)과 대조하고, 별도 Compose override 또는 다른 Nginx 구성이 있으면 중단합니다. 아래 첫 배포 명령에서 **VM의 공인 IPv4**를 직접 입력하세요.

```bash
sudo docker network inspect portfolio_default --format '{{.Name}}'
read -r -p 'VM의 공인 IPv4 > ' lab_ip
sudo env PUBLIC_IP="$lab_ip" bash deploy/rollout.sh http
sudo docker compose ps
```

기본 공인 IP는 없습니다. 스크립트는 `PUBLIC_IP` 또는 `/var/lib/index-lab/public-ip`에서 주소 한 개를 읽어 유효한 공인 유니캐스트 IPv4인지 검사합니다. 처음에 `PUBLIC_IP`를 지정하고 배포 검증에 성공하면 파일에 자동 저장됩니다. 이후 `https`, `activate`, `update`에는 IP를 다시 입력할 필요가 없습니다. 기존 설치에 주소 파일이 없다면 현재 서비스 주소를 `PUBLIC_IP`로 지정해 `update`를 한 번 실행하세요. 직접 파일을 준비할 경우 값은 주소만 한 줄로 쓰고 root 소유의 일반 파일에 권한 `0600`을 설정하세요. 인증서에는 발급 당시 주소가 기록되며 자동 갱신은 해당 주소를 사용합니다.

배포 스크립트는 컨테이너를 빌드하고 웹과 API가 응답하면 기존 Nginx 설정을 백업한다. 새 설정을 검사하고 반영한 뒤 `/portfolio/`, `/index-lab/`, `/index-lab/api/health`가 응답하는지 확인한다. 게이트웨이 검증에 실패하면 이전 설정을 복원한다. 기존 Nginx와 Index Lab 웹 컨테이너는 `portfolio_default` 네트워크를 공유한다. API는 별도 네트워크에서만 접근한다.

HTTP 단계에서는 공개 기록과 SQL 미리보기를 확인할 수 있다. 로그인용 쿠키와 OAuth 경로는 HTTPS에서만 사용한다. 첫 배포에서는 공개한 실험이 생길 때까지 기록이 비어 있다.

### 공인 IP에 HTTPS 연결

OCI의 해당 인스턴스 NSG 또는 서브넷 보안 목록에서 TCP 목적지 포트 80과 443을 인터넷에 허용한다. 공개 사이트의 소스 CIDR은 `0.0.0.0/0`이다. 80번은 인증서 자동 갱신에도 필요하다. [OCI 규칙 관리](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/update-securitylist.htm)

아래 `https` 명령은 [Let's Encrypt 구독자 약관](https://letsencrypt.org/repository/)에 동의하고 이메일 없이 계정을 등록한다. Certbot 컨테이너가 HTTP-01로 약 6일 유효한 IP 인증서를 발급받고, 포트폴리오의 Compose override로 인증서 폴더와 443을 연결한다. 이때 기존 Nginx 컨테이너가 한 번 재생성된다. [IP 인증서 안내](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)

```bash
sudo bash deploy/rollout.sh https
sudo systemctl status index-lab-renew.timer --no-pager
sudo /var/lib/index-lab/renew.sh --dry-run
```

SSH 창과 별개로 개인 PC의 PowerShell에서 두 주소가 실제로 열리는지 확인한다.

```powershell
curl.exe --fail --show-error "https://$PublicIp/index-lab/api/health"
curl.exe --fail --show-error -I "https://$PublicIp/portfolio/"
```

둘 다 성공하면 SSH 창에서 실습실의 HTTP 요청을 HTTPS로 전환한다. 이 단계 전까지 두 프로토콜 모두 사용할 수 있다.

```bash
sudo env EXTERNAL_HTTPS_VERIFIED=yes bash deploy/rollout.sh activate
```

systemd 타이머가 하루 두 번 갱신 시기를 확인한다. 갱신에 성공하면 호스트에서 Nginx 설정을 검사하고 새 인증서를 불러온다. 실행 내역은 `sudo journalctl -u index-lab-renew.service`로 확인한다.

브라우저에서 GitHub로 로그인하고 Oracle 연결과 진단 권한을 확인합니다. 시크릿 창의 **방문자 실험 실행**으로 주문 10만 건에서 SELECT가 조건별로 5회 측정되는지 확인하세요. 같은 조건으로 다시 실행하면 기존 결과가 열리고 횟수가 유지됩니다. 미공개 결과 링크는 권한이 없는 새 세션에서 열리지 않습니다.

최초 방문자 실행이 `INDEX_LAB` 스키마에 전용 테이블 `LAB_GUEST_ORDERS`를 만듭니다. 방문자 실행에는 HTTPS 세션과 CSRF 토큰이 필요합니다. 게이트웨이가 외부에서 받은 `X-Forwarded-For`를 `$remote_addr`로 덮어써야 IP별 한도가 적용됩니다. 내부 웹과 API 컨테이너의 포트는 호스트에 공개하지 마세요.

## 9. 문제 해결과 업데이트

| 증상 | 확인할 사항 |
|---|---|
| PowerShell에 파일이 없다고 나옴 | 4번의 경로와 다운로드 폴더의 실제 파일 이름을 확인하세요. `.zip.zip`으로 끝나는지도 보세요. |
| SSH 또는 SCP에서 `Permission denied (publickey)` | 사용자명 `ubuntu`, 키 파일 이름과 경로를 점검하세요. `.pub`는 공개키입니다. |
| 설정 도구에서 TNS 별칭을 찾지 못함 | 이번에 받은 Wallet의 `tnsnames.ora`와 입력한 별칭을 비교하세요. 저장에 실패한 경우 처음부터 다시 입력하면 됩니다. |
| `ORA-01017`, `ORA-28000` | `INDEX_LAB` 비밀번호와 잠금 상태를 확인하세요. Wallet 암호와 구분하세요. |
| `ORA-12154`, `ORA-17002` | TNS 별칭, DB 실행 상태, Wallet이 해당 DB용인지, IP 허용 목록을 확인하세요. |
| GitHub 로그인 후 거부됨 | callback URL이 5번과 일치하는지, 현재 로그인한 GitHub 계정의 숫자 사용자 ID가 `GITHUB_ADMIN_ID`와 같은지 확인하세요. |
| CPU 그래프가 `측정 불가` | IAM 정책과 VM의 동적 그룹 소속, DB 및 구획 OCID를 점검하세요. SQL별 통계 권한은 별개이며 `deploy/oracle.sql`에 필요한 뷰 목록이 있습니다. |

- 코드나 환경 변수를 변경한 뒤 `sudo bash deploy/rollout.sh update`를 실행한다. 현재 HTTP/HTTPS 단계를 유지한다. 실행 중인 실험은 API가 재시작되면 실패 상태로 기록되므로 완료 후 배포한다.
- DB의 가용 공간을 조회할 수 없을 때만 현재 여유 용량을 확인한 뒤 `sudoedit .env`로 `LAB_ORACLE_FREE_MB`를 MB 단위로 지정한다. 대규모 작업 전마다 여유 공간을 다시 확인한다.
- 실험 기록은 `index-lab_history` 볼륨에 있다. 재부팅 후 `sudo docker compose ps`와 위의 외부 접속 검사를 반복한다. 오류 확인은 `sudo docker compose logs --tail=100 api web`을 사용한다.
- 수동 복구가 필요하면 스크립트가 출력한 `/var/lib/index-lab/rollout-*/nginx.conf.backup`에서 해당 배포 직전 파일을 선택한다. 기존 Nginx의 단일 파일 바인드 마운트가 유지되도록 원본 내용을 `nginx.conf`에 덮어쓰고 설정 검사 후 다시 불러온다. HTTP 전용으로 되돌릴 때는 배포가 만든 `compose.override.yaml`을 별도 보관하고 기존 프로젝트에서 `sudo docker compose up -d nginx`로 포트 구성을 반영한다.

## 10. 자동 배포

HTTPS 설치와 인증서 갱신을 확인한 뒤 VM의 프로젝트 루트에서 한 번 실행합니다. 신뢰하는 공개 저장소의 정확한 `소유자/저장소`를 지정하세요. 해당 저장소의 `main`에 코드를 반영할 수 있는 사람은 운영 애플리케이션도 변경할 수 있습니다. 쓰기 권한을 관리하고 브랜치 보호 규칙을 적용하는 것을 권장합니다.

```bash
read -rp 'GitHub OWNER/REPO > ' repo
sudo bash deploy/install-cd.sh "$repo"
sudo systemctl list-timers index-lab-deploy.timer
sudo journalctl -u index-lab-deploy.service -n 40 --no-pager
```

- **검증** — [CI 워크플로](../.github/workflows/ci.yml)는 PR과 `main` 푸시에서 동작합니다. ARM64 러너에서 테스트, 프론트엔드와 Docker 빌드, Nginx를 통한 HTTP 검사를 실행합니다. 별도 GitHub Secrets 없이 동작합니다.
- **대상** — 타이머가 약 3분마다 GitHub 공개 API를 조회합니다. 설치 때 기록한 소유자와 저장소 ID, `push` 이벤트, `main` 브랜치, 워크플로 경로, 성공 상태와 최신 커밋 해시를 확인합니다. PR은 배포하지 않습니다. API 오류나 조회 한도 초과 시 기존 서비스를 유지하고 다음 주기에 재시도합니다.
- **교체** — 호스트는 임시 폴더에 받은 커밋에서 `backend`와 `frontend`만 빌드합니다. 실험이 진행 중이면 다음 주기로 미룹니다. 배포 직전 SQLite를 `/var/lib/index-lab/before-update.sqlite`에 한 세대 보관하고, 두 이미지에 `previous` 태그를 붙입니다. 재시작하면 기존 로그인과 방문자 세션이 만료됩니다.
- **확인** — `sudo cat /var/lib/index-lab/current`의 해시를 GitHub와 대조합니다. GitHub의 초록색 체크는 CI 결과이며 VM의 배포 결과는 시스템 로그에서 확인합니다. `sudo systemctl start index-lab-deploy.service`로 즉시 한 번 점검할 수도 있습니다.
- **실패** — 컨테이너 교체나 HTTPS 검사 실패 시 이전 이미지로 복구를 시도합니다. 데이터 손실 방지를 위해 SQLite 파일은 자동으로 되돌리지 않습니다. 실패한 해시는 `/var/lib/index-lab/failed`에 남아 동일한 버전의 재시작을 막습니다. 로그에서 원인을 확인하고 수정 커밋을 푸시하세요.
- **운영 설정 변경** — `sudo systemctl disable --now index-lab-deploy.timer`로 자동 점검을 멈추고 서비스 작업 종료를 확인합니다. 자동 배포는 서버의 프로젝트 원본, Compose 파일, 환경 파일, 인증서와 배포 도구를 덮어쓰지 않습니다. Compose 파일이 달라지면 교체를 중단합니다. 수동 업데이트 전 서버 소스도 배포할 커밋으로 맞추고 운영 파일을 검토한 뒤 9번 절차를 진행합니다. 타이머와 배포 도구는 위 설치 명령을 다시 실행해 갱신합니다.
