# 설치 가이드

앵그리 돌핀은 빌드 과정이 없습니다. 혼자 플레이할 때는 `angry_dolphins.html` 파일 하나면 되고, 두 태블릿 협동 플레이를 하려면 서버에 `coop_server.py`를 함께 올려야 합니다.

## 1. 혼자 플레이 (가장 간단)

`angry_dolphins.html`을 브라우저에서 열면 바로 실행됩니다. 스크립트와 스타일이 모두 내장되어 있어 인터넷 연결이 필요하지 않습니다. 또는 저장소 폴더에서:

```bash
python3 -m http.server 8000
```

실행 후 `http://localhost:8000/angry_dolphins.html`에 접속하세요.

## 2. 협동 플레이 서버 설치 (Ubuntu)

준비물:

- Ubuntu 서버와 Python 3 (추가 패키지 불필요)
- HTTPS 도메인과 인증서가 설정된 웹서버 (Nginx 또는 Apache)
- 방화벽에서 HTTPS 443 포트 개방. **8000 포트는 인터넷에 열지 마세요.** 협동 서버는 서버 내부(127.0.0.1)에서만 동작하고 웹서버가 프록시합니다.

### 2-1. 파일 설치와 서비스 등록

```bash
git clone https://github.com/masibaro/Angry-dolphin.git
cd Angry-dolphin
sudo install -d /opt/angry-dolphins
sudo install -m 644 angry_dolphins.html coop_server.py /opt/angry-dolphins/
sudo install -m 644 deploy/angry-dolphins.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now angry-dolphins
sudo systemctl status angry-dolphins
```

`active (running)`이 보이면 협동 서버가 127.0.0.1:8000에서 동작 중입니다.

### 2-2. Nginx인 경우

```bash
sudo install -m 644 deploy/nginx-http.conf /etc/nginx/conf.d/angry-dolphins-zones.conf
sudo install -m 644 deploy/nginx-server.conf /etc/nginx/snippets/angry-dolphins.conf
```

기존 HTTPS 사이트의 `server { ... }` 안에 다음 줄을 추가합니다. 다른 정규식 `location`보다 먼저 포함하세요.

```nginx
include /etc/nginx/snippets/angry-dolphins.conf;
```

그다음 설정을 검사하고 다시 불러옵니다.

```bash
sudo nginx -t
sudo systemctl reload nginx
```

### 2-3. Apache인 경우

Apache 2.4에서 프록시와 요청 제한 모듈을 켠 뒤 설정 파일을 설치합니다.

```bash
sudo a2enmod proxy proxy_http headers reqtimeout
sudo install -m 644 deploy/apache-vhost.conf /etc/apache2/angry-dolphins.conf
sudo install -D -m 644 deploy/angry-dolphins-apache.conf /etc/systemd/system/angry-dolphins.service.d/proxy-limits.conf
```

기존 HTTPS 가상호스트(`<VirtualHost *:443> ... </VirtualHost>`) 안에 다음 줄을 추가합니다. 이미 같은 게임 경로를 프록시한다면 기존 설정은 제거하세요. 가상호스트에 더 엄격한 `RequestReadTimeout` 설정이 있다면 그 값을 유지하세요.

```apache
Include /etc/apache2/angry-dolphins.conf
```

스니펫은 원래 `Host`와 HTTPS 여부를 전달하며 API 요청 크기(256,000바이트)와 프록시 대기 시간을 제한합니다. 서비스 오버라이드는 Apache가 덮어쓴 `X-Angry-Client-IP`를 사용해 IP별로 방 생성·참가(분당 12회, 초기 버스트 6회), 동기화 등(초당 35회, 초기 버스트 31회), 동시 요청(20개)을 제한합니다. 같은 Wi-Fi의 두 기기가 각각 초당 10번 동기화할 수 있습니다. 오버라이드는 Apache 전용이며, 이 모드에서 협동 서버는 반드시 `127.0.0.1`에만 바인딩하고 신뢰할 수 있는 프록시를 통해 접근해야 합니다.

그다음 설정을 검사하고 서비스를 다시 시작합니다.

```bash
sudo apache2ctl configtest
sudo systemctl daemon-reload
sudo systemctl restart angry-dolphins
sudo systemctl reload apache2
```

이미 다른 서비스가 8000 포트를 쓰고 있으면, 서비스 파일의 `--port`(Apache는 `angry-dolphins.service.d/proxy-limits.conf`의 값)와 웹서버 프록시 포트를 같은 다른 포트(예: 8001)로 바꿔 주세요.

### 2-4. 접속과 플레이

두 태블릿에서 같은 주소 `https://도메인/angry_dolphins.html`을 엽니다. 시작 화면의 **두 태블릿 협동 플레이**에서 1P가 방을 만들고 여섯 자리 코드를 2P에게 알려 주면 2P가 참가할 수 있습니다. 방 코드는 공개하지 마세요. 코드를 아는 사람은 빈 자리에 참가할 수 있습니다.

- 가로 화면을 권장합니다.
- 1P 태블릿은 게임 화면을 계속 열어 두세요. 물리 계산과 동기화의 기준이 됩니다.
- 게임 HTML과 `/angry-dolphins-api/`는 반드시 같은 HTTPS 도메인·포트로 접속해야 합니다.

## 3. 업데이트

새 버전으로 바꿀 때는 HTML과 서버를 함께 교체해야 합니다. 한쪽만 바꾸면 협동 플레이가 동작하지 않을 수 있습니다.

```bash
cd Angry-dolphin
git pull
sudo install -m 644 angry_dolphins.html coop_server.py /opt/angry-dolphins/
sudo systemctl restart angry-dolphins
```

기존 Apache 설치를 업데이트하는 경우에는 2-3절의 스니펫과 서비스 오버라이드도 설치하세요. 그다음 두 태블릿에서 페이지를 새로고침하세요. 진행 중인 협동 방은 종료됩니다.

## 4. 같은 네트워크에서 시험만 할 때

HTTPS 없이 같은 사설망에서만 시험하려면:

```bash
python3 coop_server.py --host 0.0.0.0
```

실행 후 `http://서버의사설IP:8000/`으로 접속합니다. 암호화되지 않은 연결이므로 인터넷에 공개하지 마세요.

## 5. 문제가 생기면

- **방 만들기가 주소 오류로 실패**: 웹서버 프록시가 원래 `Host`와 `X-Forwarded-Proto: https`를 전달하는지 확인하세요 (Apache는 2-3 참고).
- **협동 메뉴가 연결 실패**: `sudo systemctl status angry-dolphins`로 서비스가 떠 있는지, 프록시 포트와 서비스 포트가 같은지 확인하세요.
- **포트 충돌**: 다른 서비스가 8000을 쓰면 서비스와 프록시 포트를 함께 바꾸세요.
- **로그 확인**: `sudo journalctl -u angry-dolphins -n 50`
