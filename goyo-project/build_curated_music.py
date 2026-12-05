#!/usr/bin/env python3
"""Fetch explicitly selected CC recordings, prepare offline files, and audit every file.

This does not compose music. All provenance stays with the credited recording.
Only constant gain is used: no pitch shift, time stretching, or dynamic compressor.
"""
import argparse
import concurrent.futures
import hashlib
import html
import json
import math
import pathlib
import re
import shutil
import subprocess
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
APP = ROOT / 'docs/goyo'
ALLOWED_HOSTS = {'incompetech.com', 'ccmixter.org', 'www.ccmixter.org', 'dig.ccmixter.org'}
GENRES = {'jazz': '잔잔한 재즈', 'ballad': '서정적인 연주곡', 'lullaby': '포근한 자장가',
          'classical': '고요한 클래식', 'ambient': '깊은 앰비언트'}


def run(args):
    p = subprocess.run(args, capture_output=True, text=True, check=True)
    return p.stdout, p.stderr


def probe(path):
    out, _ = run(['ffprobe', '-v', 'error', '-show_format', '-show_streams', '-of', 'json', str(path)])
    value = json.loads(out)
    audio = [s for s in value['streams'] if s['codec_type'] == 'audio']
    assert audio, f'No audio stream: {path}'
    return float(value['format']['duration']), audio[0]


def measure(path, filters=None, duration=None):
    chain = (filters + ',' if filters else '') + 'loudnorm=I=-23:TP=-3:LRA=20:print_format=json'
    args = ['ffmpeg', '-nostdin', '-hide_banner', '-i', str(path)]
    if duration is not None:
        args += ['-t', str(duration)]
    _, err = run(args + ['-af', chain, '-f', 'null', '-'])
    data = json.loads(err[err.rfind('{'):err.rfind('}') + 1])
    return {k: float(v) for k, v in data.items() if k.startswith('input_')}


def download(track, directory):
    source = directory / f"{track['id']}.mp3"
    if source.exists() and source.stat().st_size > 10000:
        return source
    url = track['downloadUrl']
    assert urllib.parse.urlsplit(url).scheme == 'https'
    assert urllib.parse.urlsplit(url).hostname in ALLOWED_HOSTS
    temporary = source.with_suffix('.part')
    for attempt in range(4):
        try:
            request = urllib.request.Request(url, headers={
                'User-Agent': 'Mozilla/5.0 (compatible; GoyoMusicSelection/1.0)',
                'Referer': track['sourceUrl'],
            })
            with urllib.request.urlopen(request, timeout=120) as response:
                assert urllib.parse.urlsplit(response.url).hostname in ALLOWED_HOSTS
                assert 'text/html' not in response.headers.get('Content-Type', '')
                size = 0
                with temporary.open('wb') as file:
                    while chunk := response.read(1024 * 1024):
                        size += len(chunk)
                        assert size < 180 * 1024 * 1024, 'Unexpected source size'
                        file.write(chunk)
            assert size > 10000, f'Too small: {url}'
            temporary.replace(source)
            return source
        except Exception:
            temporary.unlink(missing_ok=True)
            if attempt == 3:
                raise
            time.sleep(2 ** attempt)


def process(track, originals, output):
    source = download(track, originals)
    if track.get('sourceSHA256'):
        assert hashlib.sha256(source.read_bytes()).hexdigest() == track['sourceSHA256'], 'Source bytes changed'
    original_duration, original_stream = probe(source)
    assert original_duration >= 65, f'Not a complete short piece: {track["title"]}'
    edited = original_duration > 179.8
    duration = 178.0 if edited else original_duration
    fade_out = 10 if edited else min(2, duration / 20)
    fades = f'atrim=duration={duration:.6f},asetpts=PTS-STARTPTS,afade=t=in:d=0.35,afade=t=out:st={duration-fade_out:.6f}:d={fade_out}'
    before = measure(source, fades, duration)
    assert math.isfinite(before['input_i']) and math.isfinite(before['input_tp'])
    gain = min(-23 - before['input_i'], -3.2 - before['input_tp'])
    destination = output / f"{track['id']}.mp3"
    changes = ('원곡 앞부분 2분 58초 발췌·마지막 10초 페이드. ' if edited else '원곡 길이 유지·짧은 시작/끝 페이드. ') + '일정한 음량 조정·MP3 160 kbps 변환.'
    args = ['ffmpeg', '-y', '-nostdin', '-hide_banner', '-loglevel', 'error', '-i', str(source),
            '-map', '0:a:0', '-af', f'{fades},volume={gain:.6f}dB', '-t', str(duration),
            '-ac', '2', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '160k',
            '-map_metadata', '-1', '-id3v2_version', '3',
            '-metadata', f"title={track['title']}", '-metadata', f"artist={track['composer']}",
            '-metadata', 'album=고요 셀렉션', '-metadata', f"copyright={track['credit']}",
            '-metadata', f"comment={track['sourceUrl']} | {track['licenseUrl']} | {changes}", str(destination)]
    run(args)
    final_duration, stream = probe(destination)
    assert 60 < final_duration <= 180
    measured = measure(destination)
    assert math.isfinite(measured['input_i']) and measured['input_tp'] < -2.5, measured
    # This is a complete decode and silence scan of the distributed file, not just its header.
    _, silence = run(['ffmpeg', '-nostdin', '-hide_banner', '-i', str(destination),
                      '-af', 'silencedetect=noise=-55dB:d=4', '-f', 'null', '-'])
    intervals = []
    starts = re.findall(r'silence_start: ([0-9.]+)', silence)
    ends = re.findall(r'silence_end: ([0-9.]+)', silence)
    for start, end in zip(starts, ends):
        if float(start) > 4 and float(end) < final_duration - fade_out - 1:
            intervals.append([float(start), float(end)])
    assert not intervals, f'Long internal silence in {track["title"]}: {intervals}'
    content = destination.read_bytes()
    result = {k: track[k] for k in ('id', 'title', 'composer', 'genre', 'description', 'sourceUrl', 'license', 'licenseUrl', 'credit')}
    for optional in ('originalComposer', 'attribution', 'sourceISRC'):
        if optional in track:
            result[optional] = track[optional]
    result.update(src=f"assets/audio-v2/{track['id']}.mp3", duration=round(final_duration, 3),
                  bytes=len(content), sha256=hashlib.sha256(content).hexdigest(),
                  changes=changes, shortEdit=edited, production='완성 음원 선곡 · 짧은 편집본' if edited else '완성 음원 선곡',
                  originalDuration=round(original_duration, 3))
    audit = dict(id=track['id'], title=track['title'], originalSHA256=hashlib.sha256(source.read_bytes()).hexdigest(),
                 originalDuration=round(original_duration, 3), originalCodec=original_stream['codec_name'],
                 distributedDuration=result['duration'], sha256=result['sha256'], bytes=len(content),
                 integratedLUFS=measured['input_i'], truePeakDbTP=measured['input_tp'], loudnessRangeLU=measured['input_lra'],
                 gainDb=round(gain, 3), shortEdit=edited, completeDecodePassed=True, internalSilences=intervals,
                 sampleRate=int(stream['sample_rate']), channels=stream['channels'])
    print(f"OK {track['id']} {track['title']}: {result['duration']:.1f}s, {measured['input_i']} LUFS", flush=True)
    return result, audit


def credits(tracks):
    escape = html.escape
    rows = []
    markdown = ['# 고요 셀렉션 — 음원 출처와 이용허락', '',
                '기존 단음 합성곡을 외부 작가가 발표한 완성 음원으로 교체했습니다. 작가명·원제·출처·라이선스와 편집 내용을 유지합니다.',
                '자장가는 수면 전 감상 용도로 분류한 곡도 포함합니다. 효능이나 실제 라이브 녹음을 보장하는 분류가 아닙니다.',
                '긴 원곡은 앞부분 2분 58초와 부드러운 끝맺음으로 편집했습니다. 곡별 라이선스는 재배포·편집을 허용하며, 작가가 이 앱을 보증한다는 뜻은 아닙니다.', '']
    for t in tracks:
        extras = t.get('attribution', '')
        if not isinstance(extras, str):
            extras = json.dumps(extras, ensure_ascii=False)
        original = f" · 원작곡 {t['originalComposer']}" if t.get('originalComposer') else ''
        rows.append(f'''<article id="{escape(t['id'])}"><p class="kind">{GENRES[t['genre']]}</p><h2>{escape(t['title'])}</h2><p>{escape(t['composer'] + original)}</p><p class="credit">{escape(t['credit'])} {escape(extras)}</p><p>{escape(t['changes'])}</p><p><a href="{escape(t['sourceUrl'])}" target="_blank" rel="noopener noreferrer">원곡 출처</a> · <a href="{escape(t['licenseUrl'])}" target="_blank" rel="noopener noreferrer">{escape(t['license'])}</a> · <a href="{escape(t['src'])}" download>이 편집본 다운로드</a></p></article>''')
        markdown += [f"## {t['title']}", t['credit'], extras, original, f"Source: {t['sourceUrl']}", f"License: {t['licenseUrl']}", f"Changes: {t['changes']}", '']
    page = '''<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#111b24"><title>음원 출처와 이용허락 · 고요</title><style>body{margin:0;background:#101922;color:#e1e8e7;font:16px/1.7 system-ui,sans-serif}main{max-width:850px;margin:auto;padding:35px 22px 80px}a{color:#a4c7bd;text-underline-offset:4px}header{margin:30px 0}h1{font-size:30px;font-weight:500}h2{font-size:20px;font-weight:500;margin:4px 0}p{margin:8px 0}article{padding:23px 0;border-top:1px solid #30404b;overflow-wrap:anywhere}.kind{font-size:13px;color:#b5c1c6}.credit{font-size:14px;color:#b5c1c6}.lead{color:#c3cecf}a:focus-visible{outline:2px solid #b2d3c9;outline-offset:4px}</style></head><body><main><a href="./">← 고요로 돌아가기</a><header><h1>고요 셀렉션</h1><p class="lead">음원 출처와 이용허락 · TRACK_COUNT곡</p><p>각 작가가 발표한 완성 음원을 선곡했습니다. 긴 원곡은 2분 58초로 짧게 편집하고 끝을 부드럽게 줄였습니다. 작가명·원제·편집 내용을 아래에서 확인할 수 있습니다.</p><p>자장가는 잠들기 전 감상에 맞춰 분류한 연주곡도 포함합니다.</p><p>이 페이지의 출처 표시는 인터넷 없이도 볼 수 있습니다. 외부 원곡·라이선스 페이지를 여는 데에는 인터넷이 필요합니다. 음원은 표시된 Creative Commons 조건에 따라 이용할 수 있으며, 작가가 이 앱을 보증한다는 의미는 아닙니다.</p><p><a href="assets/licenses/CC-BY-4.0.txt">CC BY 4.0 전문</a> · <a href="assets/licenses/CC-BY-3.0.txt">CC BY 3.0 전문</a> · <a href="assets/licenses/CC-BY-2.5.txt">CC BY 2.5 전문</a></p></header>ROWS</main></body></html>'''.replace('TRACK_COUNT', str(len(tracks))).replace('ROWS', '\n'.join(rows))
    (APP / 'credits.html').write_text(page)
    (APP / 'assets/audio-credits.md').write_text('\n'.join(markdown).rstrip() + '\n')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--originals', type=pathlib.Path, default=pathlib.Path('/tmp/goyo-originals'))
    parser.add_argument('--workers', type=int, default=3)
    parser.add_argument('--limit', type=int, default=0, help='Scratch smoke check; does not publish catalogue')
    args = parser.parse_args()
    manifest = json.loads((ROOT / 'goyo-project/curation_manifest.json').read_text())
    selected = manifest['tracks'][:args.limit] if args.limit else manifest['tracks']
    assert len({t['id'] for t in selected}) == len(selected)
    assert len({t['downloadUrl'] for t in selected}) == len(selected)
    assert all(t['genre'] in GENRES and t['license'] in {'CC BY 4.0', 'CC BY 3.0', 'CC BY 2.5', 'CC0'} for t in selected)
    if not args.limit:
        assert len(selected) >= 50
    args.originals.mkdir(parents=True, exist_ok=True)
    stage = args.originals / 'processed'
    stage.mkdir(exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        results = list(pool.map(lambda t: process(t, args.originals, stage), selected))
    tracks, audits = [r[0] for r in results], [r[1] for r in results]
    assert len({t['sha256'] for t in tracks}) == len(tracks)
    assert len({t['originalSHA256'] for t in audits}) == len(tracks)
    report = dict(catalogueCount=len(tracks), uniqueAudioFiles=len(tracks), allFullFileDecodesPassed=True,
                  allDurationWithin180Seconds=True, longInternalSilenceCount=0,
                  totalBytes=sum(t['bytes'] for t in tracks), totalDurationSeconds=round(sum(t['duration'] for t in tracks), 3),
                  minDurationSeconds=min(t['duration'] for t in tracks), maxDurationSeconds=max(t['duration'] for t in tracks),
                  highestTruePeakDbTP=max(a['truePeakDbTP'] for a in audits),
                  lowestIntegratedLUFS=min(a['integratedLUFS'] for a in audits), highestIntegratedLUFS=max(a['integratedLUFS'] for a in audits),
                  shortEditedTracks=sum(t['shortEdit'] for t in tracks), fullLengthTracks=sum(not t['shortEdit'] for t in tracks),
                  genres={k: sum(t['genre'] == k for t in tracks) for k in GENRES},
                  licensing='Per-track Creative Commons attribution licenses; sources and edits retained.',
                  listeningReview='Not performed: technical decoding/level checks do not establish subjective listening quality.',
                  trackMeasurements=audits)
    (args.originals / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    if args.limit:
        print(json.dumps({k: v for k, v in report.items() if k != 'trackMeasurements'}, ensure_ascii=False, indent=2))
        return
    destination = APP / 'assets/audio-v2'
    destination.mkdir(parents=True, exist_ok=True)
    for t in tracks:
        shutil.copyfile(stage / f"{t['id']}.mp3", APP / t['src'])
    (APP / 'tracks.json').write_text(json.dumps(tracks, ensure_ascii=False, indent=2) + '\n')
    (ROOT / 'goyo-project/report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    production = dict(edition=manifest['edition'], sourceCheckedDate=manifest['sourceCheckedDate'],
                      encoding='MP3 160 kbps stereo / 44.1 kHz', originalComposition=False, externalMusicGenerationAPI=False,
                      sourceRecordings='Credited CC recordings selected in curation_manifest.json',
                      processing='Constant gain, short fades, first 178s excerpts for long originals. No pitch/time change.',
                      audioLicenses=sorted(set(t['license'] for t in tracks)),
                      ffmpegVersion=run(['ffmpeg', '-version'])[0].splitlines()[0])
    (ROOT / 'goyo-project/production.json').write_text(json.dumps(production, ensure_ascii=False, indent=2) + '\n')
    credits(tracks)
    print(json.dumps({k: v for k, v in report.items() if k != 'trackMeasurements'}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
