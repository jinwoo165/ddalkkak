# 고요 음악 · 제작과 출처

## 음악의 성격

이 카탈로그는 고요 앱을 위해 새로 구성한 56개의 짧은 기악곡입니다. 정해진 선율 동기, 화성 진행, 악기별 음역, 구절의 쉼과 변주를 코드로 구성하고 디지털 악기 음색으로 연주한 **오리지널 디지털 편곡**입니다. 실제 연주자의 녹음, 상용 음원의 발췌, 유명 자장가의 커버, 음악 생성 서비스의 결과물이 아닙니다.

각 곡은 약 1분 30초에서 2분 10초 사이이며 최대 3분을 넘지 않습니다. 부드러운 시작/종료 페이드와 곡 사이의 일정한 음량을 위해 별도 처리했습니다. 의학적인 수면 개선 효과를 검증하거나 주장하는 음악은 아닙니다.

## 제작 방식

- 작곡·편곡 소스: [generate_music.py](https://github.com/jinwoo165/ddalkkak/blob/main/goyo-project/generate_music.py)의 독립된 선율 동기, 화성, 음역 및 악기별 변주. 곡별 시드와 악보 해시는 [tracks.json](../tracks.json), [report.json](https://github.com/jinwoo165/ddalkkak/blob/main/goyo-project/report.json)에 기록합니다.
- 디지털 연주: FluidSynth, 32,000 Hz 스테레오.
- 샘플 악기 음색: TimGM6mb SoundFont, `/usr/share/sounds/sf2/TimGM6mb.sf2`.
- 음원 후처리: FFmpeg, 고역·저역 정리, 시작 3초/마지막 6초 페이드, 2회 측정 기반 약 -23 LUFS 정규화, MP3 64 kbps.
- 모든 곡의 재생시간·파일 해시·실측 음량·최대 피크를 `report.json`으로 확인합니다. 청취 선호도와 실제 휴대폰에서의 취침 중 재생은 별도 사용자 확인이 필요합니다.

## 음색의 출처와 라이선스

TimGM6mb의 설치 패키지 저작권 문서를 직접 확인했습니다. 저작권자는 Tim Brechbill (2004), David Bolton (2010)이며 해당 SoundFont의 명시된 라이선스는 **GNU GPL version 2**입니다.

- 원본 코드 위치: https://github.com/musescore/musescore-old/commit/90c33ef9d87b3f5ff92efd3b07d89eb455fb1fef
- Debian 패키지 정보: https://packages.debian.org/stable/timgm6mb-soundfont
- 확인한 패키지 저작권 문서: [TimGM6mb-COPYRIGHT.txt](licenses/TimGM6mb-COPYRIGHT.txt)
- 라이선스 원문: [GPL-2.0.txt](licenses/GPL-2.0.txt)

이 카탈로그의 작곡·편곡 생성 코드와 MP3는 GPL-2.0 조건으로 제공하며, 원저작권 표기와 위 음색 출처를 보존합니다. 앱 인터페이스의 라이선스와 음원 자산의 라이선스는 구분합니다. 음원 원본 및 수정본을 재배포할 때에는 이 출처 문서와 GPL-2.0 라이선스, 생성 소스도 함께 제공합니다. 사운드폰트 바이너리 자체는 이 폴더에 재배포하지 않으며, 위 원본에서 확보할 수 있습니다.

## 재생성

Debian/Ubuntu 환경 예시:

```bash
sudo apt-get install libfluidsynth3 timgm6mb-soundfont ffmpeg python3-numpy
python3 generate_music.py --out . --workers 4
python3 finish_catalogue.py --out . --workers 4
```

`finish_catalogue.py`는 마지막 잔향이 끝난 뒤의 긴 무음만 다듬고 전체 파일을 다시 디코딩하여 중간 무음·피크를 검사합니다. 재생성 시 두 명령을 순서대로 실행합니다.

다른 위치의 같은 사운드폰트를 사용할 때는 `GOYO_SOUNDFONT`에 경로를 지정합니다. 모든 곡은 동일 소스·시드·도구 버전에서 다시 생성할 수 있습니다. 인코더나 사운드폰트 버전이 바뀌면 바이너리 해시는 달라질 수 있습니다.
