# Windows 호스트와 파일 열기

[Desks.cmd](../../Desks.cmd)와 `npm start`는 [시작 스크립트](../../desktop/Restart-Desks.ps1)를 실행해요. [프로젝트](../../desktop/Desks.csproj)를 빌드하면 C# 서버도 함께 빌드돼요. 같은 창이 실행 중이면 잠긴 빌드 파일은 그대로 두고 기존 창을 복원해요.

[데스크톱](../../desktop/Program.cs)은 `Desks.Server.exe --native-host`를 시작하고 첫 줄을 읽어요. [기동 코드](../api/backend/Program.cs)는 [기존 서버의 프로토콜](backend/NativeHost.cs)이 맞으면 `SHARED`를 반환하고 종료해요. 직접 연 서버는 `OWNED`를 반환하고 부모의 입력 파이프가 닫히면 작업 정리 후 종료해요. 콘솔에서 실행한 서버는 창 종료와 무관해요.

파일과 폴더를 여는 Windows 연동은 [WindowsShell.cs](backend/WindowsShell.cs)에서 확인해요. 트레이와 재시작은 임시 프로필에서 [창 검사](../../test/windows-smoke.ps1)로 확인해요.
