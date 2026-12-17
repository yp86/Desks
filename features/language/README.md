# 표시 언어와 번역

[화면](i18n.ts)은 [언어 목록](languages.ts)과 [영어 사전](locales)을, [서버](backend/Messages.cs)는 포함된 번역 리소스를 사용해요.

새 문구는 이름 있는 치환값과 함께 영어 사전에 넣어요. 사용자가 작성한 공책 원문과 프롬프트를 번역하지 않아요. [언어 테스트](../../test/language.test.mjs)에서 두 언어의 키·치환값과 저장값 보존을 확인하세요.

`npm run focus -- language.display` · [작업·검사](feature.json)
