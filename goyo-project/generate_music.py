#!/usr/bin/env python3
"""Generate Goyo's reproducible original instrumental catalogue.

Requires Python 3, numpy, libfluidsynth3, TimGM6mb SoundFont, ffmpeg/ffprobe.
No API keys, downloads, credentials, or paid generation. Existing commercial
recordings or compositions are not copied. The General MIDI sample instrument
source is documented in MUSIC_CREDITS.md and licenses/.

Usage: python3 generate_music.py --out . --workers 4
       python3 generate_music.py --out . --only 1 8
"""
from __future__ import annotations
import argparse, concurrent.futures, ctypes as C, ctypes.util, hashlib, json
import math, os, pathlib, random, subprocess, tempfile, time, wave
import numpy as np

RATE = 32000
SF2 = os.environ.get('GOYO_SOUNDFONT', '/usr/share/sounds/sf2/TimGM6mb.sf2')
INSTRUMENTS = [
  ('piano', 0, '피아노', ['달빛이 머무는 방','낮은 창가의 꿈','별 하나의 안부','새벽의 편지','고요한 물결','파란 저녁','잠든 숲의 왈츠']),
  ('saxophone', 65, '색소폰', ['밤의 숨결','달 아래 느린 걸음','멀리서 온 온기','불 꺼진 거리','안개 속 작은 노래','바람이 잠든 자리','새벽빛 세레나데']),
  ('harp', 46, '하프', ['은빛 실타래','구름의 요람','숲 사이로 내리는 달','별을 접는 밤','잔잔한 호수','밤하늘의 정원','꿈으로 건너는 다리']),
  ('guitar', 24, '기타', ['작은 밤 인사','오래된 나무 의자','별빛 산책','마음의 쉼표','포근한 담요','늦은 오후의 기억','서쪽 창문의 달']),
  ('flute', 73, '플루트', ['숲의 마지막 빛','잠든 들꽃','하얀 구름 사이','바람에게 맡긴 노래','먼 산의 자장가','이슬 맺힌 새벽','푸른 새벽 숲']),
  ('cello', 42, '첼로', ['깊고 느린 밤','따스한 그림자','달빛의 품','밤을 건너는 노래','낮은 별의 궤도','잠든 바다의 색','평온의 자장가']),
  ('musicbox', 10, '오르골', ['작은 별의 꿈','구름 위의 요람','베개 곁의 달','꿈꾸는 종이배','잠든 인형의 노래','포근한 밤빛','아침까지 안녕']),
  ('rhodes', 4, '일렉트릭 피아노', ['푸른 시간','창밖의 조용한 비','느린 밤의 리듬','별이 쉬어가는 곳','나지막한 온기','안개빛 꿈','오늘의 끝에서']),
]
GENRES = ['lullaby','newage','jazz','ambient','classical','newage','lullaby']
GENRE_NAMES={'lullaby':'자장가','newage':'뉴에이지','jazz':'슬로 재즈','ambient':'앰비언트','classical':'실내악'}
# Degrees in a major (or minor) diatonic scale. Root motion and voice leading
# differ by composition; the 7/9 colour tones are quiet, never percussive.
PROGRESSIONS = [
 [0,3,0,4,5,3,1,4],
 [0,4,5,3,0,2,3,4],
 [1,4,0,5,1,4,2,5],
 [0,5,3,0,3,5,1,4],
 [0,3,1,4,2,5,3,4],
 [5,3,0,4,1,3,4,0],
 [0,2,3,4,5,3,4,0],
]
MOTIFS=[
 [0,2,4,2,1,0,2,1], [4,2,1,0,2,4,5,4],
 [2,4,6,5,4,2,1,0], [0,1,2,4,2,1,0,-1],
 [4,5,4,2,0,1,2,0], [2,1,0,2,4,2,1,0],
 [0,2,1,4,2,5,4,2],
]

def scale_note(deg, root, scale):
    octv, n=divmod(int(deg),7)
    return root+octv*12+scale[n]

def nearest_chord(note, root, scale, chord, lower=48, upper=88):
    pitches=[scale_note(d+o*7,root,scale) for o in range(-3,4) for d in (chord,chord+2,chord+4)]
    pitches=[n for n in pitches if lower<=n<=upper]
    return min(pitches,key=lambda n:abs(n-note))

def composition(idx):
    ins_i,variant=divmod(idx-1,7)
    ins,program,label,titles=INSTRUMENTS[ins_i]
    rng=random.Random(9473+idx*271)
    bpm=[54,58,56,48,60,52,56][variant]+(ins_i%3)*2
    meter=3 if variant in (0,4,6) else 4
    bars=32 if meter==3 else 24
    beat=60/bpm
    duration=bars*meter*beat+7
    key=[60,62,65,57,55,59,64][(variant+ins_i*2)%7]
    # Cello lead resides in its warm tenor range; other sounds avoid piercing highs.
    lead_root=key if ins not in ('cello','musicbox') else key+(-12 if ins=='cello' else 0)
    if ins=='saxophone': lead_root=key-12
    scale=[0,2,4,5,7,9,11]
    genre=GENRES[(variant+(1 if ins=='rhodes' else 0))%7]
    if ins=='musicbox' and variant in (1,3,5): genre='lullaby'
    if ins=='saxophone' and variant in (1,4,5): genre='jazz'
    if ins=='cello' and variant in (1,4): genre='classical'
    progression=PROGRESSIONS[(variant+ins_i)%7]
    motif=list(MOTIFS[variant])
    # Instruments have distinct motifs as well as keys and voicings.
    for k in range(1,8,2): motif[k]+=rng.choice([-1,0,1])
    events=[]
    def note(ch,p,t,d,v):
        if t<duration-5 and d>0:
            p=max(24,min(96,int(p)));v=max(12,min(83,int(v)))
            events.extend([(t,1,ch,p,v),(min(t+d,duration-4.5),0,ch,p,0)])
    def chord(ch,pitches,t,d,v):
        for j,p in enumerate(pitches):note(ch,p,t+j*.035,d-j*.035,v+rng.randrange(-3,3))
    accompaniment=46 if ins in ('piano','flute','cello') else (4 if ins=='saxophone' else 0)
    pad=48
    channels=[program,accompaniment,pad,32]
    last_bass=None
    for bar in range(bars):
        chorddeg=progression[(bar//2+ins_i%2)%len(progression)]
        if bar>=bars-2: chorddeg=4 if bar==bars-2 else 0
        start=1+bar*meter*beat
        # Vary harmonic inversions to keep each voice close to the previous bar.
        voicing=[scale_note(chorddeg+d,key-24,scale) for d in (0,2,4,7)]
        voicing=[n+12 if n<47 else n for n in voicing]
        if bar%4 in (1,2): voicing=sorted([voicing[0]+12]+voicing[1:])
        colour=scale_note(chorddeg+6,key-12,scale)
        if genre=='jazz': voicing=sorted(voicing[:3]+[colour])
        # Slow resonant foundation, restrained bass, light arpeggio.
        padnotes=[scale_note(chorddeg+d,key-24,scale) for d in (0,4,9)]
        if bar%2==0: chord(2,padnotes,start,meter*beat*1.93,22+(idx%4))
        bass=scale_note(chorddeg,key-24,scale)
        if bass>48:bass-=12
        note(3,bass,start,meter*beat*.91,37 if genre=='jazz' else 27)
        if genre in ('lullaby','classical','newage'):
            pattern=[0,2,1,3] if meter==4 else [0,1,3]
            for b in range(meter):
                p=voicing[pattern[(b+variant//2)%len(pattern)]]
                note(1,p,start+b*beat+.06,beat*1.36,40+rng.randrange(-5,4))
                if genre=='classical' and b==1:
                    note(1,voicing[2],start+(b+.5)*beat,beat*.8,29)
        else:
            chord(1,voicing,start+.08,meter*beat*.88,33 if genre=='ambient' else 39)
            if genre=='jazz' and bar%2:
                note(1,voicing[-1]+2,start+2.5*beat,beat*1.1,27)
        # Four phrases with breath spaces; B section develops, then A resolves.
        section=bar//8
        if genre=='ambient': slots=[(0,meter*.78)] if bar%3!=2 else []
        elif ins in ('saxophone','flute','cello'):
            slots=[(0,1.55),(2,max(.7,meter-2.3))] if meter==4 else [(0,2.15)]
            if bar%4==3:slots=[(0,1.7)]
        elif meter==3:slots=[(0,1.3),(1.5,1.15)]
        else:slots=[(0,1.4),(1.5,.75),(2.5,1.1)] if bar%2==0 else [(0,1.6),(2,1.55)]
        if bar==0:slots=slots[1:] if len(slots)>1 else []
        for n,(offset,beats) in enumerate(slots):
            degree=motif[(bar*2+n+ins_i)%8]
            if section==1:degree+=2 if bar%2==0 else 1
            if section==2:degree=motif[(7-bar-n)%8]+(1 if variant%2 else 0)
            if bar>=bars-2:degree=4 if bar==bars-2 else 0
            p=scale_note(degree,lead_root,scale)
            if offset==0 or n==0:
                p=nearest_chord(p,lead_root,scale,chorddeg,lower=45 if ins=='cello' else 48,upper=82)
            phrase_dynamic=1-.13*math.cos((bar%8)/7*math.pi*2)
            v=round((51 if ins in ('saxophone','cello','flute') else 57)*phrase_dynamic+rng.randrange(-5,4))
            note(0,p,start+offset*beat+rng.uniform(.008,.045),beats*beat*.95,v)
        last_bass=bass
    events.sort(key=lambda e:(e[0],e[1]))
    meta={'id':f'goyo-{idx:03d}','title':titles[variant],'instrument':ins,'genre':genre,
          'bpm':bpm,'duration':round(duration,2),'src':f'assets/audio/goyo-{idx:03d}.mp3',
          'description':f'{label}의 부드러운 선율로 채운 {GENRE_NAMES[genre]}',
          'composer':'고요 오리지널','production':'직접 구성한 선율 · 디지털 악기 편곡',
          'keyMidi':key,'meter':f'{meter}/4','seed':9473+idx*271}
    return events,channels,meta

class Fluid:
    def __init__(self):
        self.l=C.CDLL(ctypes.util.find_library('fluidsynth') or 'libfluidsynth.so.3')
        specs={
          'new_fluid_settings':(C.c_void_p,[]),
          'fluid_settings_setnum':(C.c_int,[C.c_void_p,C.c_char_p,C.c_double]),
          'fluid_settings_setint':(C.c_int,[C.c_void_p,C.c_char_p,C.c_int]),
          'new_fluid_synth':(C.c_void_p,[C.c_void_p]),
          'fluid_synth_sfload':(C.c_int,[C.c_void_p,C.c_char_p,C.c_int]),
          'fluid_synth_program_change':(C.c_int,[C.c_void_p,C.c_int,C.c_int]),
          'fluid_synth_cc':(C.c_int,[C.c_void_p,C.c_int,C.c_int,C.c_int]),
          'fluid_synth_noteon':(C.c_int,[C.c_void_p,C.c_int,C.c_int,C.c_int]),
          'fluid_synth_noteoff':(C.c_int,[C.c_void_p,C.c_int,C.c_int]),
          'fluid_synth_write_float':(C.c_int,[C.c_void_p,C.c_int,C.c_void_p,C.c_int,C.c_int,C.c_void_p,C.c_int,C.c_int]),
          'delete_fluid_synth':(None,[C.c_void_p]),
          'delete_fluid_settings':(None,[C.c_void_p])}
        for name,(ret,args) in specs.items():
            f=getattr(self.l,name);f.restype=ret;f.argtypes=args
        self.settings=self.l.new_fluid_settings()
        for key,val in [('synth.sample-rate',RATE),('synth.gain',.55),('synth.reverb.room-size',.72),
                        ('synth.reverb.damp',.6),('synth.reverb.width',85),('synth.reverb.level',.25)]:
            self.l.fluid_settings_setnum(self.settings,key.encode(),val)
        self.l.fluid_settings_setint(self.settings,b'synth.chorus.active',0)
        self.l.fluid_settings_setint(self.settings,b'synth.polyphony',128)
        self.synth=self.l.new_fluid_synth(self.settings)
        if self.l.fluid_synth_sfload(self.synth,SF2.encode(),1)<0:raise RuntimeError('SoundFont failed')
    def render(self,events,channels,duration):
        for i,p in enumerate(channels):
            self.l.fluid_synth_program_change(self.synth,i,p)
            self.l.fluid_synth_cc(self.synth,i,10,[62,75,52,64][i])
            self.l.fluid_synth_cc(self.synth,i,7,[94,68,36,47][i])
        result=np.zeros((int((duration+.1)*RATE),2),np.float32)
        pos=0
        for t,on,ch,p,v in events+[(duration,0,0,0,0)]:
            end=min(len(result),int(t*RATE))
            if end>pos:
                # Render directly to interleaved numpy storage.
                ptr=result[pos:].ctypes.data_as(C.c_void_p)
                self.l.fluid_synth_write_float(self.synth,end-pos,ptr,0,2,ptr,1,2)
                pos=end
            if on:self.l.fluid_synth_noteon(self.synth,ch,p,v)
            else:self.l.fluid_synth_noteoff(self.synth,ch,p)
        self.l.delete_fluid_synth(self.synth)
        self.l.delete_fluid_settings(self.settings)
        return result[:int(duration*RATE)]

def encode(idx,out):
    started=time.monotonic()
    out=pathlib.Path(out);events,channels,meta=composition(idx)
    data=Fluid().render(events,channels,meta['duration'])
    pcm=(np.clip(data,-1,1)*32767).astype('<i2')
    path=out/meta['src'];path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='goyo-render-') as tmp:
        wav=pathlib.Path(tmp)/'raw.wav'
        with wave.open(str(wav),'wb') as w:
            w.setparams((2,2,RATE,0,'NONE','not compressed'));w.writeframes(pcm.tobytes())
        duration=meta['duration']
        base=f'highpass=f=50,lowpass=f=5800,afade=t=in:st=0:d=3,afade=t=out:st={duration-6}:d=6'
        # Two-pass measured normalization avoids differing instrument loudness.
        scan=subprocess.run(['ffmpeg','-hide_banner','-nostats','-i',str(wav),'-af',base+',loudnorm=I=-23:TP=-4:LRA=7:print_format=json','-f','null','-'],capture_output=True,text=True,check=True)
        measurement=json.loads(scan.stderr[scan.stderr.rfind('{'):scan.stderr.rfind('}')+1])
        norm=('loudnorm=I=-23:TP=-4:LRA=7:linear=true:'+
              ':'.join(f'{a}={measurement[b]}' for a,b in [('measured_I','input_i'),('measured_TP','input_tp'),('measured_LRA','input_lra'),('measured_thresh','input_thresh'),('offset','target_offset')]))
        subprocess.run(['ffmpeg','-v','error','-y','-i',str(wav),'-af',base+','+norm,
          '-ar',str(RATE),'-c:a','libmp3lame','-b:a','80k','-write_xing','1',
          '-metadata',f'title={meta["title"]}','-metadata','artist=고요 오리지널',
          '-metadata','album=고요 · 밤을 위한 작은 선율',str(path)],check=True)
    probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(path)]))
    meta['duration']=round(float(probe['format']['duration']),3)
    meta['bytes']=path.stat().st_size
    meta['sha256']=hashlib.sha256(path.read_bytes()).hexdigest()
    verify=subprocess.run(['ffmpeg','-hide_banner','-nostats','-i',str(path),'-af','loudnorm=I=-23:TP=-4:LRA=7:print_format=json','-f','null','-'],capture_output=True,text=True,check=True)
    final=json.loads(verify.stderr[verify.stderr.rfind('{'):verify.stderr.rfind('}')+1])
    measured={'integratedLUFS':float(final['input_i']),'truePeakDbTP':float(final['input_tp']),
              'loudnessRangeLU':float(final['input_lra']),'sampleRate':RATE,'channels':2,
              'uniqueScoreHash':hashlib.sha256(json.dumps(events).encode()).hexdigest(),
              'renderSeconds':round(time.monotonic()-started,2)}
    assert 60<meta['duration']<=180,meta
    assert math.isfinite(measured['integratedLUFS']) and -25<measured['integratedLUFS']<-21,measured
    assert measured['truePeakDbTP']<-2.5,measured
    (out/f'{meta["id"]}.meta.json').write_text(json.dumps({'track':meta,'measurements':measured},ensure_ascii=False,indent=2))
    return meta,measured

def consolidate(out):
    rows=[json.loads(p.read_text()) for p in sorted(out.glob('goyo-*.meta.json'))]
    if not rows:return
    tracks=[r['track'] for r in rows]
    (out/'tracks.json').write_text(json.dumps(tracks,ensure_ascii=False,indent=2)+'\n')
    report={'catalogueCount':len(rows),'totalBytes':sum(t['bytes'] for t in tracks),
      'totalDurationSeconds':round(sum(t['duration'] for t in tracks),3),
      'minDurationSeconds':min(t['duration'] for t in tracks),
      'maxDurationSeconds':max(t['duration'] for t in tracks),
      'allFullFileDecodesPassed':all(r['measurements'].get('fullFileDecodePassed',False) for r in rows),
      'longInternalSilenceCount':sum(r['measurements'].get('longInternalSilenceCount',0) for r in rows),
      'totalEndSilenceTrimmedSeconds':round(sum(r['measurements'].get('endSilenceTrimmedSeconds',0) for r in rows),3),
      'uniqueAudioFiles':len({t['sha256'] for t in tracks}),
      'uniqueScores':len({r['measurements']['uniqueScoreHash'] for r in rows}),
      'allDurationWithin180Seconds':all(t['duration']<=180 for t in tracks),
      'integratedLUFSRange':[min(r['measurements']['integratedLUFS'] for r in rows),max(r['measurements']['integratedLUFS'] for r in rows)],
      'highestTruePeakDbTP':max(r['measurements']['truePeakDbTP'] for r in rows),
      'trackMeasurements':{r['track']['id']:r['measurements'] for r in rows}}
    (out/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')

def main():
    p=argparse.ArgumentParser();p.add_argument('--out',default='.');p.add_argument('--workers',type=int,default=4)
    p.add_argument('--only',nargs='+',type=int);p.add_argument('--skip-existing',action='store_true')
    args=p.parse_args();out=pathlib.Path(args.out).resolve();out.mkdir(parents=True,exist_ok=True)
    ids=args.only or list(range(1,57))
    if args.skip_existing:ids=[i for i in ids if not (out/f'goyo-{i:03d}.meta.json').exists()]
    if not pathlib.Path(SF2).exists():raise SystemExit('Install timgm6mb-soundfont or set GOYO_SOUNDFONT')
    with concurrent.futures.ProcessPoolExecutor(max_workers=args.workers) as pool:
        futures={pool.submit(encode,i,str(out)):i for i in ids}
        for future in concurrent.futures.as_completed(futures):
            meta,measure=future.result()
            print(f'{meta["id"]} {meta["title"]} {meta["duration"]:.1f}s {measure["integratedLUFS"]} LUFS {meta["bytes"]} bytes',flush=True)
    consolidate(out)
    print('Catalogue and report written.',flush=True)

if __name__=='__main__':main()
