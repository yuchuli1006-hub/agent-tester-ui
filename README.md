# 에이전트 테스터

Google Drive의 `에이전트 테스터` 폴더와 Google 슬라이드를 한 화면에서 보는 웹 페이지입니다.

- **공개 페이지 (GitHub Pages)**: 슬라이드 보기만 가능합니다. 슬라이드는 비공개 문서이므로 소유자 계정으로 Google에 로그인한 브라우저에서만 보입니다.
- **내 PC에서 실행**: 폴더 파일 목록, 업로드, 새 폴더, 휴지통 이동까지 사용할 수 있습니다.

## 내 PC에서 실행

1. Node.js 18 이상을 설치합니다.
2. Google Cloud 콘솔에서 Drive API를 켜고 **데스크톱 앱** OAuth 클라이언트를 만든 뒤, JSON을 `../.auth/oauth-client.json`에 저장합니다. (저장소에는 포함되지 않습니다.)
3. `server.js` 맨 위의 `ROOT`를 본인 Drive 폴더 ID로 바꿉니다.
4. `node server.js` 실행 후 http://127.0.0.1:3000 에서 'Google로 연결'을 누릅니다.

서버는 `127.0.0.1`에만 열리고, 지정한 폴더 안에서만 동작하며, 삭제는 휴지통 이동만 지원합니다.

## 구성

- `docs/index.html` : 화면 (GitHub Pages가 이 폴더를 배포)
- `server.js` : 로컬 서버 (OAuth + Drive API)
