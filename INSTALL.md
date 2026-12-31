# 설치 가이드

앵그리 돌핀은 빌드 과정이 없습니다. 혼자 플레이할 때는 `angry_dolphins.html` 파일 하나면 되고, 두 태블릿 협동 플레이를 하려면 서버에 `coop_server.py`를 함께 올려야 합니다.

## 1. 혼자 플레이 (가장 간단)

`angry_dolphins.html`을 브라우저에서 열면 바로 실행됩니다. 또는 저장소 폴더에서:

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

프록시 모듈을 켭니다.

```bash
sudo a2enmod proxy proxy_http headers
```

기존 HTTPS 가상호스트(`<VirtualHost *:443> ... </VirtualHost>`) 안에 다음을 추가합니다.

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"
ProxyPass /angry_dolphins.html http://127.0.0.1:8000/angry_dolphins.html
ProxyPassReverse /angry_dolphins.html http://127.0.0.1:8000/angry_dolphins.html
ProxyPass /angry-dolphins-api/ http://127.0.0.1:8000/angry-dolphins-api/
ProxyPassReverse /angry-dolphins-api/ http://127.0.0.1:8000/angry-dolphins-api/
```

`ProxyPreserveHost On`과 `X-Forwarded-Proto`가 없으면 방 만들기가 "게임을 연 주소에서만 요청할 수 있습니다" 오류로 실패합니다. 협동 서버가 원래 접속 주소와 실제 프로토콜을 확인하기 때문입니다.

그다음 설정을 검사하고 다시 불러옵니다.

```bash
sudo apache2ctl configtest
sudo systemctl reload apache2
```

이미 다른 서비스가 8000 포트를 쓰고 있으면, 서비스 파일(`/etc/systemd/system/angry-dolphins.service`)의 `--port` 값과 웹서버 프록시 포트를 같은 다른 포트(예: 8001)로 바꿔 주세요.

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

그다음 두 태블릿에서 페이지를 새로고침하세요. 진행 중인 협동 방은 종료됩니다.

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
