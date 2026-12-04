<div align="center">

<img src="public/brand/emblem.png" alt="두 책갈피가 있는 Desks 공책" width="96">

<h1>Desks</h1>

**Codex CLI와 Claude Code에 작업을 맡기고, 두 AI의 답변과 코드 리뷰를 한 공책에서 읽는 Windows 앱**

![Windows](https://img.shields.io/badge/Windows-11-0078D4) ![Node.js](https://img.shields.io/badge/Node.js-22.17%2B-5FA04E?logo=nodedotjs&logoColor=white) ![.NET](https://img.shields.io/badge/.NET-10-512BD4?logo=dotnet&logoColor=white) [![MIT License](https://img.shields.io/badge/License-MIT-B5522B)](LICENSE)

한국어 · [English](README.en.md)

[빠른 시작](#빠른-시작) · [첫 공책 따라 하기](docs/FIRST-NOTEBOOK.md) · [협업 모드](#협업-모드) · [데이터와 보안](#데이터와-보안) · [문서](#문서)

</div>

예를 들어 Codex에게 기능 하나를 구현하게 한 뒤, 같은 공책을 Claude에게 건네 코드 리뷰를 맡길 수 있어요. Claude는 원래 요청과 Codex가 바꾼 코드를 함께 읽어요. 두 터미널 사이에서 설명과 diff를 복사할 필요가 없어요.

Desks에서는 내 PC의 프로젝트 폴더마다 **프로젝트 책상**을 만들고, 작업마다 **공책**을 한 권 열어요. 공책에는 지시, 질문에 내린 결정, 답변과 변경 기록이 순서대로 남아요.

![독서 노트 예시 프로젝트에서 Claude가 쓴 서재 필터 설계에 Codex가 동의한 Desks 작업 화면](docs/work-notebook.png)

*예시 데이터로 만든 설계 합의 화면이에요.*

## 빠른 시작

### 준비물

- **Windows** (Windows 11에서 확인) · **[Node.js](https://nodejs.org/) 22.17 이상** · **Git**
- **[.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)** · **[Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)** — Windows 앱을 빌드하고 실행할 때 필요해요.
- **[Codex CLI](https://developers.openai.com/codex/cli/)** 또는 **[Claude Code](https://code.claude.com/docs/en/overview)** — 사용할 CLI에 `codex login` 또는 `claude auth login`으로 로그인하세요. 공책 하나를 시작하는 데는 하나면 충분하고, 두 AI의 비교·합의에는 둘 다 필요해요.

### 실행

저장소를 복제하거나 ZIP을 푼 뒤, `package.json`이 있는 폴더에서 실행하세요. npm 패키지는 설치하지 않아도 돼요.

```powershell
npm start
```

[Desks.cmd](Desks.cmd)를 더블클릭해도 돼요. 첫 실행에는 앱을 빌드하느라 시간이 걸리고, NuGet에서 WebView2 패키지를 내려받아요. 브라우저로 쓰려면 `npm run serve`를 실행하고 `http://127.0.0.1:43817`을 여세요.

### 첫 공책 열기

1. **프로젝트 만들기**에서 작업할 폴더를 고르고, **새 작업**으로 공책을 만들어요.
2. Codex 또는 Claude 좌석에서 **공책 놓기**를 눌러 첫 지시를 받을 AI를 정해요.
3. 입력창에 “README와 실행 스크립트를 읽고, 이 프로젝트를 처음 실행하는 방법을 알려 주세요”라고 적고 **보내기**를 누르세요. 답변은 같은 공책에 나타나요.

첫 답변을 다른 AI에게 건네 보고 싶다면, 내 프로젝트의 실행 안내를 예제로 리뷰부터 수정과 완료까지 화면을 보며 따라 해 보세요. [Desks 첫 공책 입문서](docs/FIRST-NOTEBOOK.md)

> [!IMPORTANT]
> 구현을 맡기면 AI가 선택한 폴더의 파일을 직접 수정할 수 있어요. 중요한 변경은 먼저 커밋해 두세요.

## 주요 기능

### 협업 모드

| 모드 | 결과 | 프로젝트 파일 수정 |
|---|---|:---:|
| **방향 비교** | 두 AI의 원안과 교차 리뷰, 추천 방향 | 없음 |
| **설계 합의** | 두 AI가 동의한 설계안 또는 끝까지 합의하지 못한 쟁점 | 없음 |
| **구현 합의** | 합의한 계획에 따른 구현과 상대 AI의 검토 (Git 프로젝트 필요) | 있음 |

### 작업 공책

- **인수인계** — 공책을 상대 좌석에 놓아 직전 결과의 리뷰나 구현을 맡겨요.
- **공책 내보내기** — 답변 하나나 공책 전체를 Markdown으로 복사해요. 그림까지 공유하려면 파일로 저장하세요. [내보내는 방법](docs/USER-GUIDE.md#공책-내보내기)
- **다른 공책 참조** — 입력창에서 `#공책이름`으로 같은 프로젝트의 공책을 고르면, AI가 지시를 보낸 시점의 자료를 읽어요. [공책이나 답변을 참조하는 방법](docs/USER-GUIDE.md#다른-공책-참조하기)
- **변경본 보관** — 일반 구현 전후의 Git 변경을 저장해 나중에도 당시 판본을 리뷰해요.
- **결정 요청** — AI의 질문에 답하면 같은 작업이 이어져요. 여러 작업에 적용할 기준은 프로젝트 결정으로 남겨요.
- **실행 중 조작** — 진행 중인 AI에 지시를 보태거나 다음 지시를 예약하고, 멈춘 뒤 지시를 바꿔요.
- **참고 자료** — 이미지·PDF·텍스트·코드를 첨부하거나 프로젝트에 참고 폴더를 등록해요. Codex로 PDF를 읽으려면 `pdftotext`가 필요해요.
- **스킬** — 입력창에 `$`를 입력해 담당 AI의 스킬을 골라요.

### 앱

- **알림과 미니바** — 창을 닫아도 트레이에서 작업을 계속하고, 답변과 결정 요청을 알려줘요.
- **사용량** — 주간 잔여량, 호출별 토큰, 예상 API 비용을 표시해요. CLI가 제공하지 않은 수치는 확인할 수 없다고 표시해요.
- **복구** — 공책과 실행 기록을 보관하고, 중단된 작업을 확인해 이어가요.
- **표시 언어** — 한국어와 영어를 지원해요.

## 데이터와 보안

- **로컬 서버** — 서버는 이 PC의 `127.0.0.1`에서만 열려요. 공책과 첨부는 `%LOCALAPPDATA%\Desks`에 저장해요. [백업과 복구](docs/USER-GUIDE.md#저장-위치와-복구)
- **AI에 전달하는 자료** — 로그인한 CLI 계정으로 실행하며 요청, 관련 공책 기록, 첨부, AI가 읽은 프로젝트 파일이 해당 서비스로 전달될 수 있어요. 사용량도 그 계정에서 차감돼요.
- **파일 변경** — 일반 구현은 프로젝트 폴더에서 바로 실행해요. 구현 합의는 작업 사본을 수정한 뒤 제출한 변경을 원본에 적용해요. 대화·설계와 리뷰에서도 AI가 조회와 테스트에 셸 명령을 쓸 수 있으며, 파일을 바꾸지 않도록 지시하지만 쓰기를 강제로 막지는 않아요. [실행 권한과 저장 구조](docs/ARCHITECTURE.md)

## 문서

| 하려는 일 | 한국어 | English |
|---|---|---|
| 예제 화면을 따라 공책 하나 완성하기 | [첫 공책](docs/FIRST-NOTEBOOK.md) | [Your first notebook](docs/FIRST-NOTEBOOK.en.md) |
| 협업 모드, 알림, 설정, 백업과 복구 | [사용 가이드](docs/USER-GUIDE.md) | [User guide](docs/USER-GUIDE.en.md) |
| 로컬 서버와 앱, 실행 상태, 저장 구조 이해하기 | [아키텍처](docs/ARCHITECTURE.md) | [Architecture](docs/ARCHITECTURE.en.md) |
| 소스에서 앱을 빌드하고 테스트하기 | [개발 가이드](docs/DEVELOPMENT.md) | [Development guide](docs/DEVELOPMENT.en.md) |

## 라이선스

Desks는 MIT 라이선스로 배포해요. 개인과 기업 모두 Desks를 사용하거나 수정할 수 있고, 원본이나 수정본을 판매할 수도 있어요. 소프트웨어의 사본이나 상당 부분을 배포할 때는 저작권 고지와 허가 고지를 함께 포함해 주세요. [MIT 라이선스 원문](LICENSE) · [한국어 번역](LICENSE.ko.md)

포함된 [marked](public/vendor/marked-LICENSE.md)와 [Pretendard](public/fonts/Pretendard-LICENSE.txt)(SIL OFL 1.1), 빌드할 때 내려받는 [WebView2](https://www.nuget.org/packages/Microsoft.Web.WebView2)에는 각각의 라이선스가 적용돼요.

Desks는 OpenAI나 Anthropic의 공식 제품이 아니에요.
