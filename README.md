# 전월세 전환 계산기

`전월세계산기.html`을 내려받아 열면 됩니다. 기준금리와 주택유형별 전세가율은 매일 17:41(한국시간)에 자동으로 갱신됩니다.

| 값 | 출처 | 통계표 |
|---|---|---|
| 기준금리 | 한국은행 ECOS | 722Y001 / 0101000 |
| 평균 매매가격 대비 전세가격: 아파트 | 한국부동산원 R-ONE | A_2024_00072 |
| 〃 연립다세대 | 한국부동산원 R-ONE | A_2024_00107 |
| 〃 단독주택 | 한국부동산원 R-ONE | A_2024_00140 |

## 처음 한 번 할 일

1. 저장소를 Public으로 바꿉니다. 비공개이면 계산기가 `data/rates.json`을 읽지 못해 내장된 값을 씁니다.
2. Settings → Secrets and variables → Actions에서 `ECOS_KEY`와 `RONE_KEY`를 등록합니다.
3. Actions → "기준금리·전세가율 갱신" → Run workflow로 첫 수집을 실행합니다.

수집에 실패하면 기존 값을 유지하고 Actions에 실패로 표시됩니다.

## 안드로이드 앱

`android/`는 `전월세계산기.html`을 그대로 담은 앱입니다. 화면과 계산식은 HTML에서만 고치고, 새 앱을 만들 때 `android/app/build.gradle`의 `versionCode`와 `versionName`을 올립니다.

- 빌드: `cd android && ./gradlew :app:assembleRelease` (안드로이드 SDK 필요)
- 정식 서명: 서명 키와 `signing.properties`를 `android/`에 두고 빌드합니다. 두 파일은 저장소에 올리지 않습니다. 같은 키로 서명해야 설치된 앱을 업데이트할 수 있습니다.
- 시험: 앱이나 HTML이 바뀌면 GitHub Actions가 안드로이드 10·14·16·17 가상 기기에서 `android/test/smoke.mjs`를 실행합니다.

## 화면 문구를 바꿀 때

글꼴은 화면에 쓰인 글자만 추려 HTML 안에 넣었습니다. 새 글자를 쓰면 `scripts/embed_font.py`를 다시 실행하세요. 글꼴은 Pretendard(SIL Open Font License 1.1)입니다.
