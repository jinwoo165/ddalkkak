#!/usr/bin/env python3
"""Validate generated assets before copying only the Goyo release files."""
import ctypes, ctypes.util, hashlib, json, pathlib, shutil, subprocess, sys

build = pathlib.Path(sys.argv[1])
app = pathlib.Path('docs/goyo')
expected = json.loads((app / 'tracks.json').read_text())
tracks = json.loads((build / 'tracks.json').read_text())
report = json.loads((build / 'report.json').read_text())
assert len(tracks) == len(expected) == report['catalogueCount'] == 56
assert report['uniqueAudioFiles'] == report['uniqueScores'] == 56
assert report['allFullFileDecodesPassed'] and report['allDurationWithin180Seconds']
assert report['longInternalSilenceCount'] == 0
assert report['highestTruePeakDbTP'] < -2.5
for before, track in zip(expected, tracks):
    for key in ('id', 'title', 'instrument', 'genre', 'src'):
        assert before[key] == track[key], (key, before, track)
    assert 60 < track['duration'] <= 180
    source = build / track['src']
    content = source.read_bytes()
    assert len(content) == track['bytes']
    assert hashlib.sha256(content).hexdigest() == track['sha256']
    destination = app / track['src']
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, destination)
shutil.copyfile(build / 'tracks.json', app / 'tracks.json')
shutil.copyfile(build / 'report.json', 'goyo-project/report.json')
font = pathlib.Path('/usr/share/sounds/sf2/TimGM6mb.sf2').read_bytes()
fluid = ctypes.CDLL(ctypes.util.find_library('fluidsynth'))
fluid.fluid_version_str.restype = ctypes.c_char_p
production = {
    'soundfont': 'TimGM6mb.sf2', 'soundfontBytes': len(font),
    'soundfontSHA256': hashlib.sha256(font).hexdigest(), 'soundfontLicense': 'GPL-2.0',
    'fluidsynthVersion': fluid.fluid_version_str().decode(),
    'ffmpegVersion': subprocess.check_output(['ffmpeg', '-version'], text=True).splitlines()[0],
    'masterSampleRate': 32000, 'encoding': 'MP3 64 kbps stereo',
    'catalogueLicense': 'GPL-2.0', 'newCompositions': True,
    'sampledInstrumentRender': True, 'externalMusicGenerationAPI': False,
    'renderEnvironment': 'GitHub Actions / Debian 13',
}
pathlib.Path('goyo-project/production.json').write_text(json.dumps(production, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'trackMeasurements'}, ensure_ascii=False, indent=2))
