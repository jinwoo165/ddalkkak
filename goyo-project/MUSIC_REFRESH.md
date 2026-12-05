# 고요 음원 전면 교체

확정 방향: 추가 결제나 음악 생성 서비스 연결 없이, 앱 재배포와 오프라인 저장이 허용되는 기존 완성 음원을 선곡한다. 2026-12-05 확인.

## 적용 범위

이전 단음 중심 디지털 악기 음원 56곡을 새로 선곡한 54곡으로 전부 교체한다. 기존 곡의 이름만 바꿔 재사용하지 않는다. 새 파일은 `assets/audio-v2/goyo2-*.mp3`, 실제 목록은 `tracks.json`이다. 모든 곡은 3분 이내다.

| 음악 종류 | 곡수 | 선곡 방향 |
|---|---:|---|
| 잔잔한 재즈 | 12 | 색소폰·기타, 재즈 트리오·콰르텟, 부드러운 보사노바 |
| 서정적인 연주곡 | 16 | 현악·건반·기타의 서정적인 선율과 화음 |
| 포근한 자장가 | 10 | 잠들기 전 듣기 좋은 따뜻한 연주곡·가사 없는 합창 |
| 고요한 클래식 | 8 | 사티·바흐·로시니와 차분한 실내악·관현악 소품 |
| 깊은 앰비언트 | 8 | 지속음과 느린 화성 변화, 넓게 겹쳐지는 음향 |

케니 지의 곡 자체를 배포하거나 모사한 결과물이 아니다. 부드러운 선율과 풍성한 반주라는 취향을 선곡 방향으로 반영했다. 모든 곡이 합주나 실연 녹음인 것은 아니다. 실제 색소폰·기타 녹음을 명시한 ccMixter 작품과 작가가 발표한 다양한 편성의 연주곡을 포함한다. 자장가는 전통 자장가만을 뜻하지 않고 수면 전 감상 분류도 포함한다.

## 조사와 권리 확인

수면 앱 분류 참고: https://www.calm.com/blog/best-music-to-fall-asleep-to · https://www.bettersleep.com/library/musicforsleep · https://www.headspace.com/content/categories/sleep

음원은 Kevin MacLeod / Incompetech의 CC BY 4.0 50곡, ccMixter의 CC BY 3.0 3곡·CC BY 2.5 1곡이다. 원제·저작자·참여자·원곡 링크·라이선스·편집 내용을 `credits.html`, `assets/audio-credits.md`, MP3 태그에 표시한다. 출처 화면과 라이선스 전문도 오프라인 저장한다. 전체 선곡 근거는 `curation_manifest.json`에 기록한다.

- https://incompetech.com/music/royalty-free/licenses/
- https://incompetech.com/music/royalty-free/faq.html
- https://creativecommons.org/licenses/by/4.0/
- https://ccmixter.org/terms
- https://ccmixter.org/files/tobias_weber/57935
- https://ccmixter.org/files/tobias_weber/58028
- https://ccmixter.org/files/tobias_weber/56174
- https://ccmixter.org/files/airtone/64427

배경음악용 사용만 허용하거나 독립 음원 재배포 제한과 충돌하는 출처는 제외했다. 강한 클라이맥스, 고음만 쓰는 피아노, 8비트 음색, 미완성 소품, 같은 곡의 편곡 중복도 제외했다. 유료 서비스 연결은 이 버전의 요구 조건이 아니다.

## 편집과 검증

179.8초 이하 원곡은 길이를 유지한다. 긴 원곡은 앞부분 178초와 10초 종료 페이드로 편집하고 곡별로 짧은 편집본임을 알린다. 원곡 전체라고 표시하지 않는다. 음높이·속도 변경이나 다이내믹 압축 없이 일정한 게인으로 음량 차이를 줄이고 MP3 160 kbps stereo / 44.1 kHz로 저장한다.

`build_curated_music.py`가 실제 원본과 배포 파일의 SHA-256, 전체 디코딩, 길이, 음량, 피크, 긴 내부 무음을 검사한다. 측정 결과는 `report.json`이다. 파일 검사는 음악적 완성도나 실제 청취를 대신하지 않는다. 이번 선곡 판단은 작가의 편성·설명·장르 정보에 근거했으며 실제 청취 평가는 수행하지 않았다.

## 기존 기능과 사용자 데이터

악기별 필터를 제거하고 5개 음악 종류의 다중 선택을 제공한다. 검색·선택곡만 재생·랜덤·반복·목록·타이머·오프라인 기능을 유지한다. 작가명을 곡과 재생 화면, 잠금화면에 표시한다.

교체 전 좋아요·재생목록·마지막 곡은 `catalogueArchives`에 보관하며 백업 v2에 포함한다. 새 곡과 임의로 연결하지 않는다. v1 백업 가져오기도 지원한다. 새 곡은 기기에 다시 저장해야 한다. 교체 전 캐시는 새 곡 저장 완료로 세지 않으며 사용자가 `저장한 음원 비우기`로 정리할 수 있다. 다른 앱 캐시는 삭제하지 않는다.

과거 `music_refresh_plan.json`은 실행하지 않은 생성 계획이며 이번 선곡으로 대체됐다. 실제 목록은 `curation_manifest.json`과 `docs/goyo/tracks.json`이다.
