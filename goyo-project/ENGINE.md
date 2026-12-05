# 고요 재생·오프라인 모듈

외부 라이브러리 없이 사용하는 ES modules. 사용자 설정 저장 및 화면은 앱에서 처리합니다.

```js
import { OfflineStore } from './offline.js';
import { SleepPlayer } from './player.js';
const tracks = await fetch('./tracks.json').then(r => r.json());
const offline = new OfflineStore(tracks);
await offline.init(); // 실제 캐시 인덱스 조회 + 이 폴더의 sw.js 등록
const player = new SleepPlayer({ offlineStore: offline, volume: .4 });
player.addEventListener('state', ({ detail }) => renderPlayer(detail));
offline.addEventListener('progress', ({ detail }) => renderDownloads(detail));
await player.playQueue(selectedTracks, selectedTracks[0]?.id, { shuffle: true, repeat: 'all' });
```

## SleepPlayer

- 생성: `new SleepPlayer({offlineStore?, volume=.4, audio?, baseURL?, now?})`. `audio`와 `now`는 테스트용 의존성 주입입니다.
- `playQueue(tracks, startId=null, {shuffle?,repeat?}={})` → `Promise<boolean>`. 전달받은 목록만 재생합니다. `repeat`는 `off`, `all`, `one`입니다. `startId`는 목록 내에서만 적용합니다.
- `play()`, `next()`, `previous()` → `Promise<boolean>`; `pause()`, `toggle()`, `seek(seconds)`.
- `setVolume(0..1)`, `setShuffle(boolean)`, `setRepeat('off'|'all'|'one')`.
- `setTimer(minutes, fadeSeconds=30)`, `clearTimer()`; 타이머는 일시정지 중에도 실제 시각 기준으로 흐릅니다.
- `snapshot()` → `{state,playing,track,queue,queueIndex,currentTime,duration,volume,shuffle,repeat,timer,error}`.
- `state`: `idle`, `loading`, `playing`, `paused`, `error`.
- `timer`: `null` 또는 `{deadline:밀리초 epoch,fadeSeconds,remaining:초}`.
- `error`: `null` 또는 `{code,trackId,message}`.
- 이벤트 `state`, `track`, `queue`, `time`, `duration`, `settings`, `timer`, `timerend`, `queueend`, `error`: 모두 `event.detail = snapshot()`입니다.
- `destroy()`는 재생·타이머를 중단하고 이 인스턴스가 만든 blob URL을 해제합니다.

초기 볼륨은 40%입니다. 재생은 사용자의 클릭에서 시작해야 합니다. 다운로드된 곡은 캐시에서 만든 blob URL로 재생하므로 네트워크가 필요하지 않습니다. 저장되지 않은 곡은 같은 앱 폴더의 URL로 재생합니다. 곡 로딩 실패는 오류 상태로 표시되며 목록 밖 곡을 임의로 대신 틀지 않습니다.

셔플은 목록을 한 번씩 소비한 뒤 다음 회차를 새로 섞습니다. 두 곡 이상이면 직전 마지막 곡이 새 회차의 첫 곡으로 즉시 반복되지 않습니다. 한 곡 반복 설정에서도 사용자가 누른 다음 곡 버튼은 정상적으로 이동합니다.

Media Session 지원 브라우저에서는 잠금화면의 곡 정보·재생·일시정지·이전/다음·탐색 조작을 연결합니다. 실제 휴대폰의 화면 잠금, 절전 모드, 운영체제에 의한 앱 종료 동작까지 검증한 것은 아닙니다. 앱이 종료되면 계속 재생을 보장할 수 없습니다.

타이머는 종료시각을 기억하며 `timeupdate`, 1초 검사, 종료 timeout 및 화면 복귀 때 검사합니다. Web Audio가 가능하면 음량의 마지막 구간을 오디오 엔진 시간표에 예약하여 화면 갱신 타이머가 지연돼도 페이드가 진행되게 합니다. Web Audio가 없으면 미디어 볼륨을 이용하므로 일부 모바일 브라우저에서는 볼륨 조정/페이드가 제한될 수 있습니다. 브라우저/기기가 오디오 시스템 자체를 정지한 상태에서는 벽시각 종료 이벤트 실행도 지연될 수 있지만 복귀 시 만료를 확인해 즉시 정지합니다.

## OfflineStore

- 생성: `new OfflineStore(tracks, options={})`.
- `await init({register=true})`: 실제 캐시 상태를 조회하고 이 앱 폴더 범위의 서비스워커를 등록합니다. SW 등록 실패는 `error` 이벤트로 전달합니다.
- `has(trackOrId)` → boolean, `list()` → 저장된 곡 ID 배열. 로컬 저장 플래그를 별도로 신뢰하지 않습니다.
- `download(tracks)` → 완료 후 최종 snapshot. 중복 호출은 진행 중인 동일 Promise를 반환합니다. 3개 파일씩 내려받으며 이미 저장한 곡은 네트워크 요청을 생략합니다.
- `cancel()` → 진행 중 요청 중단, 완료된 파일 유지. 이후 `download`하면 기존 파일을 건너뛰고 나머지를 다시 저장할 수 있습니다.
- `remove(trackOrId)`, `clear()` → `Promise`; 이 앱의 음악만 삭제합니다. 앱 셸이나 딸깍 등 다른 앱 캐시는 삭제하지 않습니다.
- `getBlobUrl(trackOrId)` → 캐시에 실제로 있는 파일의 blob URL 또는 `null`. 사용 후 `releaseBlobUrl(url)` 호출.
- `estimate()` → `{usage,quota,persisted,appBytes}`. usage/quota는 브라우저가 제공하는 전체 origin 수치이고 appBytes만 이 앱 음악 용량입니다.
- `snapshot()` → `{supported,ready,downloading,cancelled,total,completed,failed,bytes,totalBytes,storedCount,storedBytes,ids,errors}`.
- `completed`, `bytes`: 이번 요청 중 이미 저장되어 있거나 새로 저장을 마친 실제 파일 수·바이트. `totalBytes`는 요청한 파일의 목록상 총 용량입니다.
- `errors`: `{id,message}` 배열. 일부 파일 실패여도 성공 파일은 유지합니다.
- 이벤트 `change`, `progress`, `error`: 모두 `event.detail = snapshot()`입니다.
- `destroy()`는 진행 다운로드 취소 및 이 인스턴스 blob URL 해제입니다.

저장은 HTTPS 또는 localhost의 Cache Storage가 필요합니다. 사용자가 저장 버튼을 누르면 영구 저장 권한을 브라우저에 요청하지만, 브라우저가 이를 거부하거나 사용자가 사이트 데이터를 지우면 음악이 삭제될 수 있습니다. 이 상태는 다음 `init()` 및 실제 곡 조회에서 반영됩니다.

다운로드는 HTTP 200 전체 파일만 허용하며 MP3 헤더와 카탈로그의 예상 바이트 수를 검증합니다. HTML 오류 페이지나 부분 파일을 저장 완료로 표시하지 않습니다. 음악 캐시 이름의 버전은 앱 셸 업데이트 때 변경하지 않아 기존 다운로드를 보존합니다.

## 서비스워커

`sw.js`는 상대 경로 설치를 지원합니다. 기본 셸 파일:

`index.html`, `style.css`, `app.js`, `player.js`, `offline.js`, `tracks.json`, `manifest.webmanifest`, `icons/icon.svg`, `icons/icon-192.png`, `icons/icon-512.png`.

배포 시 이 파일들이 모두 있어야 최초 설치가 성공합니다. 파일명이나 셸 구조 변경 시 `SHELL_FILES`를 수정하고 `SHELL_VERSION`을 올려야 합니다. 새 버전은 이전 재생 페이지가 닫히길 기다립니다. 강제 업데이트가 필요한 화면에서만 waiting worker에 `{type:'SKIP_WAITING'}`를 보내세요.

음원 전체·범위 응답(HTTP 206, suffix range, 잘못된 범위의 416)을 처리합니다. 오프라인에서 query string이 있는 설치 시작주소도 캐시된 index.html을 반환합니다. 캐시 삭제는 해당 폴더의 예전 셸 버전에 한정되어 동일 origin의 기존 딸깍 앱과 다른 앱을 보존합니다.

## 검증

저장소 루트에서 `node --test goyo-project/engine.test.js goyo-project/catalogue-ui.test.js`로 25개 상태·백업 검증을 실행합니다. 실제 HTMLMediaElement/브라우저 오프라인/실제 휴대폰 검증을 대신하지 않습니다. 브라우저 QA에서 실제 1곡 재생, 다음곡 자동재생, 저장 후 네트워크 차단 및 새로고침, 캐시 곡 seek, 설치 및 실제 화면 잠금 확인이 필요합니다.
