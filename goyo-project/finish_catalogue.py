#!/usr/bin/env python3
"""Trim only end silence; independently check every encoded MP3 in full."""
import argparse, concurrent.futures, hashlib, json, pathlib, re, subprocess

def inspect(path):
    p=subprocess.run(['ffmpeg','-hide_banner','-nostats','-i',str(path),'-af',
      'silencedetect=noise=-60dB:d=1.5,volumedetect','-f','null','-'],capture_output=True,text=True,check=True)
    s=p.stderr
    starts=[float(x) for x in re.findall(r'silence_start: ([\d.]+)',s)]
    ends=[(float(a),float(b)) for a,b in re.findall(r'silence_end: ([\d.]+) \| silence_duration: ([\d.]+)',s)]
    silence=[{'start':a,'end':b,'seconds':d} for a,(b,d) in zip(starts,ends)]
    volume=float(re.findall(r'max_volume: ([\-\d.]+) dB',s)[-1])
    mean=float(re.findall(r'mean_volume: ([\-\d.]+) dB',s)[-1])
    duration=float(subprocess.check_output(['ffprobe','-v','error','-show_entries','format=duration','-of','default=nw=1:nk=1',str(path)]))
    return duration,silence,volume,mean

def finish(meta_path):
    row=json.loads(meta_path.read_text());t=row['track'];m=row['measurements']
    audio=meta_path.parent/t['src']
    duration,silence,peak,mean=inspect(audio)
    trimmed=0
    if silence and duration-silence[-1]['end']<.15 and silence[-1]['seconds']>1.2:
        stop=silence[-1]['start']+.8
        temp=audio.with_suffix('.trim.mp3')
        subprocess.run(['ffmpeg','-v','error','-y','-i',str(audio),'-t',str(stop),'-c','copy',str(temp)],check=True)
        temp.replace(audio)
        newdur,silence,peak,mean=inspect(audio)
        trimmed=duration-newdur;duration=newdur
    internal=[s for s in silence if s['start']>3 and duration-s['end']>1.5]
    assert not any(s['seconds']>3 for s in internal), (t['id'],internal)
    assert duration<=180 and duration>60
    assert peak<-2.5 and mean>-45,(peak,mean)
    t['duration']=round(duration,3);t['bytes']=audio.stat().st_size
    t['sha256']=hashlib.sha256(audio.read_bytes()).hexdigest()
    m.update({'endSilenceTrimmedSeconds':round(trimmed,3),'fullFileDecodePassed':True,
      'decodedPeakDbFS':peak,'decodedMeanDbFS':mean,'longInternalSilenceCount':len(internal),
      'silenceThresholdDb':-60,'remainingSilenceSegments':silence})
    meta_path.write_text(json.dumps(row,ensure_ascii=False,indent=2)+'\n')
    return t['id'],round(trimmed,2)

def main(out,workers=4):
    out=pathlib.Path(out)
    paths=sorted(out.glob('goyo-*.meta.json'))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        for i,secs in pool.map(finish,paths):print(f'{i} end silence trimmed: {secs:.2f}s',flush=True)
    from generate_music import consolidate
    consolidate(out)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--out',default='.');p.add_argument('--workers',type=int,default=4)
    a=p.parse_args();main(a.out,a.workers)
