<div align="center">

<img src="public/brand/emblem.png" alt="두 책갈피가 있는 Desks 공책" width="96">

<h1>Desks</h1>

**Codex CLI와 Claude Code에 작업을 맡기고, 두 AI의 답변과 코드 리뷰를 한 공책에서 읽는 Windows 앱**

![Windows](https://img.shields.io/badge/Windows-11-0078D4) ![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white) ![.NET](https://img.shields.io/badge/.NET-10-512BD4?logo=dotnet&logoColor=white) [![MIT License](https://img.shields.io/badge/License-MIT-B5522B)](LICENSE)

한국어 · [English](README.en.md)

[빠른 시작](#빠른-시작) · [첫 공책 따라 하기](docs/FIRST-NOTEBOOK.md) · [협업 모드](#협업-모드) · [데이터와 보안](#데이터와-보안) · [문서](#문서)

</div>

프로젝트 폴더마다 **책상**을 만들고, 작업마다 **공책**을 열어요. Codex가 구현한 결과를 Claude에게 건네면 원래 요청과 변경본을 함께 읽고 리뷰해요.

![독서 노트 예시 프로젝트에서 Claude가 쓴 서재 필터 설계에 Codex가 동의한 Desks 작업 화면](docs/work-notebook.png)

*예시 데이터로 만든 설계 합의 화면이에요.*

## 첫 공개 버전에서 달라진 점

- 서버를 C#과 .NET 10으로 옮겼어요. TypeScript 화면은 미리 빌드해 두어 Desks 실행에 Node.js가 필요 없어요.
- 같은 폴더에서 여러 공책의 프로젝트 리뷰를 함께 실행할 수 있어요. 폴더가 겹치는 구현 작업은 리뷰가 끝날 때까지 기다려요.
- 전송 직후 연결이 끊기면 원래 요청 ID와 첨부로 접수 여부를 다시 확인해요. 실행 종료가 불확실하면 확인 전까지 같은 폴더의 다음 구현을 보류해요.

**기존 사용자**는 업데이트 전에 트레이와 콘솔에서 Desks를 종료하고 [공책과 보관 파일을 함께 백업](docs/USER-GUIDE.md#저장-위치와-복구)하세요. 새 버전은 기존 공책을 같은 위치에서 열어요. [이관과 복구 안내](docs/AI-MIGRATION.md)

## 빠른 시작

### 준비물

- **Windows** (Windows 11에서 확인) · **Git** · **[.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0)** · **[Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)**
- **[Codex CLI](https://developers.openai.com/codex/cli/)** 또는 **[Claude Code](https://code.claude.com/docs/en/overview)** — 사용할 CLI에 `codex login` 또는 `claude auth login`으로 로그인하세요. 공책 하나를 시작하는 데는 하나면 충분하고, 두 AI의 비교·합의에는 둘 다 필요해요.

### 실행

저장소를 복제하거나 ZIP을 푼 뒤 [Desks.cmd](Desks.cmd)를 더블클릭하세요. 첫 실행에는 NuGet 패키지를 복원하고 Windows 앱과 C# 서버를 빌드해요. TypeScript로 만든 화면은 저장소에 들어 있어요.

브라우저에서 쓰려면 저장소 루트에서 다음 명령을 실행하고 콘솔에 표시된 주소(기본 `http://127.0.0.1:43817`)를 여세요. 서버는 **Ctrl+C**로 종료해요.

```powershell
dotnet run --project features/api/backend/Desks.Server.csproj -c Release --no-launch-profile
```

Desks 자체는 Node.js나 `npm install` 없이 실행돼요. 개발·테스트와 선택 기능인 `desks-local`은 Node.js 22.17 이상을 사용해요. npm으로 설치한 CLI나 작업 프로젝트에 필요한 도구는 따로 준비하세요. [개발 가이드](docs/DEVELOPMENT.md)

### 첫 공책 열기

1. **프로젝트 만들기**에서 작업할 폴더를 고르고, **새 작업**으로 공책을 만들어요.
2. Codex 또는 Claude 좌석에서 **공책 놓기**를 눌러 첫 지시를 받을 AI를 정해요.
3. 입력창에 “README와 실행 스크립트를 읽고, 이 프로젝트를 처음 실행하는 방법을 알려 주세요”라고 적고 **보내기**를 누르세요. 답변은 같은 공책에 나타나요.

[그림으로 따라 하는 첫 공책과 리뷰](docs/FIRST-NOTEBOOK.md)

> [!IMPORTANT]
> 구현을 맡기면 AI가 선택한 폴더의 파일을 직접 수정할 수 있어요. 중요한 변경은 먼저 커밋해 두세요.

## 협업 모드

입력창의 **작업 방식**에서 선택하세요. [모드별 사용법](docs/USER-GUIDE.md#협업-모드)

| 하고 싶은 일 | 선택 |
|---|---|
| 두 AI의 제안과 교차 리뷰 읽기 | 방향 비교 |
| 작성자를 가리고 짧은 답 두 개 비교하기 | 가리고 고르기 |
| 두 AI가 동의한 설계안 받기 | 설계 합의 |
| Git 작업 폴더에서 계획·구현·검토 맡기기 | 구현 합의 |
| 한 AI에게 새로 검토받거나 두 AI의 쟁점별 의견 확인하기 | 독립 리뷰 · 합의 리뷰 |
| 담당 AI와 작업 순서를 최대 5단계까지 저장하기 | 흐름 추가 |

### 작업 공책

- `#`으로 [다른 공책을 참조](docs/USER-GUIDE.md#다른-공책-참조하기)하고 `$`로 스킬을 골라요. 이미지·PDF·텍스트·코드를 첨부할 수 있어요. Codex가 PDF를 읽으려면 `pdftotext`가 필요해요.
- [워크트리](docs/USER-GUIDE.md#저장소)를 나눠 여러 구현을 동시에 진행하고 검증한 커밋을 기본 폴더에 반영해요.
- 진행 중인 지시를 보충하거나 다음 지시를 예약해요. 창을 닫아도 트레이에서 작업이 이어지고, 알림과 미니바로 내 차례를 확인해요.
- 호출별 토큰과 예상 비용, 주간 잔여량을 확인하고 [공책을 Markdown으로 내보내요](docs/USER-GUIDE.md#공책-내보내기).

## 데이터와 보안

- **로컬 서버** — 서버는 이 PC의 `127.0.0.1`에서만 열려요. 공책과 첨부는 `%LOCALAPPDATA%\Desks`에 저장해요. [백업과 복구](docs/USER-GUIDE.md#저장-위치와-복구)
- **AI에 전달하는 자료** — 로그인한 CLI 계정으로 실행하며 요청, 관련 공책 기록, 첨부, AI가 읽은 프로젝트 파일이 해당 서비스로 전달될 수 있어요. 사용량도 그 계정에서 차감돼요.
- **파일 변경** — 일반 구현은 공책의 작업 폴더에서 직접 실행해요. 구현 합의는 작업 사본을 수정하고 제출한 변경을 원본에 적용해요. 대화·설계에는 편집 금지를 지시해요. 일반 공책·프로젝트 리뷰에서 Codex는 읽기 전용으로 실행하고 Claude의 셸 명령은 조회로 제한해요. 설치된 Claude 훅과 스킬 명령은 파일에 쓸 수 있어요. [실행 권한](docs/ARCHITECTURE.md)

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
