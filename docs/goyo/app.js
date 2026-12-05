import { OfflineStore } from './offline.js';
import { SleepPlayer } from './player.js';

const $ = id => document.getElementById(id);
const icon = (name, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt = seconds => `${Math.floor(Math.max(0,seconds)/60)}:${String(Math.floor(Math.max(0,seconds)%60)).padStart(2,'0')}`;
const mb = bytes => `${(bytes/1000000).toFixed(1)} MB`;
const genres = {jazz:'잔잔한 재즈',ballad:'서정적인 연주곡',lullaby:'포근한 자장가',classical:'고요한 클래식',ambient:'깊은 앰비언트'};
const genreIcons = {jazz:'wave',ballad:'heart',lullaby:'moon',classical:'note',ambient:'cloud'};
const STORAGE = 'goyo.settings.v1';
const CATALOGUE = 'goyo-selection-v2';
let saved = {};
try { saved = JSON.parse(localStorage.getItem(STORAGE) || '{}'); if (!saved || typeof saved !== 'object') saved = {}; } catch { saved = {}; }
let tracks = [], byId = new Map(), store, player, activeView = 'browse', activePlaylist = 'favorites';
let favorites = new Set(Array.isArray(saved.favorites) ? saved.favorites : []);
let selected = new Set(), playlists = Array.isArray(saved.playlists) ? saved.playlists.slice(0,30) : [];
let catalogueArchives = [], catalogueBackupSaved = true;
let selectedGenres = new Set(), search = '', fadeSeconds = [0,15,30,60].includes(saved.fadeSeconds) ? saved.fadeSeconds : 30;
let deferredInstall, toastTimeout, lastSave = 0, confirmCallback, pendingPlaylistIds = [], shellReady = false;
let resumePending = saved.last?.id ? saved.last : null;
let downloadRenderPending;

function trackIds(value) { return Array.isArray(value) ? [...new Set(value.filter(id=>typeof id==='string'&&id.length))] : []; }
function collectionSnapshot(value = {}) {
  const last=value.last&&typeof value.last.id==='string'&&value.last.id ? {id:value.last.id,time:Number.isFinite(value.last.time)?Math.max(0,value.last.time):0,ids:trackIds(value.last.ids||[value.last.id])} : null;
  return {catalogue:typeof value.catalogue==='string'?value.catalogue:'legacy',favorites:trackIds(value.favorites),playlists:(Array.isArray(value.playlists)?value.playlists:[]).filter(p=>p&&typeof p.name==='string'&&Array.isArray(p.ids)).map((p,i)=>({id:typeof p.id==='string'?p.id:`list-${i}`,name:p.name,ids:trackIds(p.ids)})),last};
}
function mergeArchives(...groups) {
  const seen=new Set(), result=[];
  for(const group of groups)for(const value of Array.isArray(group)?group:[]) {
    if(!value||typeof value!=='object'||!Array.isArray(value.favorites)||!Array.isArray(value.playlists))continue;
    const snapshot=collectionSnapshot(value),key=JSON.stringify(snapshot);
    if(seen.has(key))continue;seen.add(key);
    result.push({...snapshot,archivedAt:typeof value.archivedAt==='string'?value.archivedAt:new Date().toISOString()});
  }
  return result;
}
function migrateCollection(value, available, retainedArchives = []) {
  const snapshot=collectionSnapshot(value);
  const referenced=[...snapshot.favorites,...snapshot.playlists.flatMap(p=>p.ids),...(snapshot.last?[snapshot.last.id,...snapshot.last.ids]:[])];
  const hasMissing=referenced.some(id=>!available.has(id));
  const archives=mergeArchives(retainedArchives,value.catalogueArchives,hasMissing?[snapshot]:[]);
  const last=snapshot.last&&available.has(snapshot.last.id) ? {...snapshot.last,ids:snapshot.last.ids.filter(id=>available.has(id))} : null;
  if(last&&!last.ids.includes(last.id))last.ids.unshift(last.id);
  return {favorites:snapshot.favorites.filter(id=>available.has(id)),playlists:snapshot.playlists.slice(0,30).map(p=>({...p,name:p.name.slice(0,40),ids:p.ids.filter(id=>available.has(id))})),last,archives,hasMissing};
}
function currentLast(s=player?.snapshot()) { return s?.track ? {id:s.track.id,time:s.currentTime,ids:s.queue.map(t=>t.id)} : resumePending; }
function renderCatalogueNotice() {
  const notice=$('catalogueNotice');if(!notice)return;
  notice.hidden=!catalogueArchives.length;
  notice.textContent=catalogueBackupSaved?'음악 컬렉션이 새로워졌어요. 새 곡은 다시 저장해 주세요. 이전 목록은 백업에 보관했어요.':'이전 목록을 기기에 저장하지 못했어요. 사용 안내에서 백업 파일을 받아 주세요.';
  $('archiveBackupNote').hidden=!catalogueArchives.length;
}
function createBackup() {
  return {app:'goyo',version:2,catalogue:CATALOGUE,exportedAt:new Date().toISOString(),favorites:[...favorites],playlists,last:currentLast(),catalogueArchives};
}
function prepareBackup(value) {
  if(!value||value.app!=='goyo'||![1,2].includes(value.version)||!Array.isArray(value.favorites)||!Array.isArray(value.playlists))throw new Error('고요에서 내보낸 목록 파일을 선택해 주세요.');
  return {...migrateCollection(value,byId,catalogueArchives),restoreLast:Object.hasOwn(value,'last')};
}
function toast(text) { $('toast').textContent=text; $('toast').hidden=false; clearTimeout(toastTimeout); toastTimeout=setTimeout(()=>{$('toast').hidden=true;},4500); }
function persist() {
  const s = player?.snapshot();
  const value = {version:1,catalogue:CATALOGUE,favorites:[...favorites],playlists,catalogueArchives,fadeSeconds,volume:s?.volume ?? saved.volume ?? .4,shuffle:s?.shuffle ?? saved.shuffle ?? false,repeat:s?.repeat ?? saved.repeat ?? 'all',last:currentLast(s),timer:s?s.timer||null:saved.timer||null};
  try {localStorage.setItem(STORAGE,JSON.stringify(value));catalogueBackupSaved=true;} catch {catalogueBackupSaved=false;if(!saved.storageWarning){toast('설정을 저장하지 못했어요. 기기 저장공간을 확인해 주세요.');saved.storageWarning=true;}}
  renderCatalogueNotice();
}
function showDialog(id) {const d=$(id); if(d && !d.open)d.showModal();}
function confirmAction(title,text,callback) { $('confirmTitle').textContent=title;$('confirmText').textContent=text;confirmCallback=callback;showDialog('confirmDialog'); }
function getVisibleTracks() {
  let result = tracks;
  if(activeView==='mine') {
    const ids = activePlaylist==='favorites' ? [...favorites] : (playlists.find(p=>p.id===activePlaylist)?.ids || []);
    result=ids.map(id=>byId.get(id)).filter(Boolean);
  }
  if(activeView==='offline') result=result.filter(t=>store?.has(t.id));
  if(selectedGenres.size) result=result.filter(t=>selectedGenres.has(t.genre));
  if(search) result=result.filter(t=>`${t.title} ${t.composer} ${t.description} ${genres[t.genre]}`.toLowerCase().includes(search));
  return result;
}
function selectedTracks() {return [...selected].map(id=>byId.get(id)).filter(Boolean);}
function renderFilters() {
  const available = Object.entries(genres).filter(([id])=>tracks.some(t=>t.genre===id));
  $('genreFilters').innerHTML=`<button class="genre-filter ${selectedGenres.size?'':'active'}" data-genre="all" aria-pressed="${!selectedGenres.size}">${icon('note')}<span>모든 음악</span></button>`+available.map(([id,name])=>`<button class="genre-filter ${selectedGenres.has(id)?'active':''}" data-genre="${id}" aria-pressed="${selectedGenres.has(id)}">${icon(genreIcons[id])}<span>${name}</span></button>`).join('');
}
function resetFilters() {selectedGenres.clear();search='';$('searchInput').value='';renderFilters();renderTracks();}
function setView(view) {
  activeView=view;
  document.querySelectorAll('[data-view]').forEach(b=>{const on=b.dataset.view===view;b.classList.toggle('active',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  $('pageTitle').textContent={browse:'오늘 밤도, 편안히.',mine:'내 취향으로 채운 밤.',offline:'어디서든, 고요하게.'}[view];
  $('welcome').hidden=view!=='browse';$('playlistSection').hidden=view!=='mine';$('offlineSection').hidden=view!=='offline';
  $('catalogTitle').textContent={browse:'오늘은 어떤 소리인가요?',mine:'천천히, 내가 고른 음악만',offline:'기기에 저장한 음악'}[view];
  $('catalogSubtitle').textContent={browse:'음악 종류를 여러 개 골라 함께 들어보세요.',mine:'하트로 모으거나, 선택해서 목록을 만들어보세요.',offline:'저장한 곡은 인터넷 없이 재생할 수 있어요.'}[view];
  resetFilters();renderPlaylists();renderOffline();
  window.scrollTo({top:0,behavior:'instant'});
}
function updateSelection() {
  const n=selected.size;
  $('selectionBar').hidden=!n;$('selectedLabel').textContent=`${n}곡 선택`;$('selectionCount').textContent=n?`${n}곡 선택됨`:'';
  const visible=getVisibleTracks();$('selectAll').textContent=visible.length && visible.every(t=>selected.has(t.id))?'선택 해제':'전체 선택';
  document.querySelectorAll('.track-row').forEach(row=>{const check=row.querySelector('.track-select');check.checked=selected.has(row.dataset.track);row.classList.toggle('selected',check.checked);});
}
function renderTracks() {
  const visible=getVisibleTracks();$('resultCount').textContent=`${visible.length}곡`;
  $('playFiltered').disabled=!visible.length;$('shuffleFiltered').disabled=!visible.length;$('selectAll').disabled=!visible.length;
  if(!visible.length) {
    let heading='이 조합의 음악은 아직 없어요.',desc='음악 종류나 검색어를 조금 바꿔보세요.',button='<button class="outline-btn" data-empty="reset">필터 초기화</button>';
    if(!selectedGenres.size&&!search) {
      if(activeView==='mine'){heading=activePlaylist==='favorites'?'마음에 드는 음악을 모아보세요.':'이 목록에는 아직 곡이 없어요.';desc='곡 옆의 하트를 누르거나 선택한 곡으로 목록을 만들어보세요.';button='<button class="outline-btn" data-empty="browse">음악 둘러보기</button>';}
      if(activeView==='offline'){heading='아직 저장한 음악이 없어요.';desc='위의 전체 저장 버튼으로 인터넷 없는 밤을 준비하세요.';button='';}
    }
    $('trackList').innerHTML=`<div class="empty-state">${icon(activeView==='offline'?'download':'note')}<h3>${heading}</h3><p>${desc}</p>${button}</div>`;
  } else {
    $('trackList').innerHTML=visible.map(t=>`<div class="track-row ${selected.has(t.id)?'selected':''}" data-track="${t.id}"><input type="checkbox" class="track-select" data-id="${t.id}" aria-label="${escape(t.title)} 선택" ${selected.has(t.id)?'checked':''}><div class="track-main"><button class="track-cover genre-${t.genre}" data-play="${t.id}" aria-label="${escape(t.title)} 재생">${icon(genreIcons[t.genre],'cover-icon')}${icon('play','cover-play')}</button><div class="track-text"><button class="track-name" data-play="${t.id}" title="${escape(t.title)}">${escape(t.title)}</button><span class="track-sub" title="작곡 ${escape(t.composer)}">${escape(t.composer)}</span></div></div><span class="track-genre">${genres[t.genre]}</span><span class="track-duration">${fmt(t.duration)}</span><div class="track-actions"><button class="icon-btn ${favorites.has(t.id)?'liked':''}" data-favorite="${t.id}" aria-label="${escape(t.title)} 좋아요${favorites.has(t.id)?' 해제':''}" aria-pressed="${favorites.has(t.id)}">${icon('heart')}</button><button class="icon-btn ${store?.has(t.id)?'downloaded':''}" data-download="${t.id}" aria-label="${escape(t.title)} ${store?.has(t.id)?'저장됨 · 삭제':'오프라인 저장'}" title="${store?.has(t.id)?'기기 저장됨':'오프라인 저장'}">${icon(store?.has(t.id)?'check':'download')}</button></div></div>`).join('');
  }
  updateSelection();updateTrackPlaying();
}
function updateTrackPlaying() {
  const s=player?.snapshot();
  document.querySelectorAll('.track-row').forEach(row=>{const current=s?.track?.id===row.dataset.track;row.classList.toggle('current',current);const button=row.querySelector('.track-cover'),t=byId.get(row.dataset.track);const playing=current&&s.playing;button.innerHTML=playing?'<span class="playing-bars"><i></i><i></i><i></i></span>':`${icon(genreIcons[t.genre],'cover-icon')}${icon('play','cover-play')}`;button.setAttribute('aria-label',`${t.title} ${playing?'일시정지':'재생'}`);});
}
function toggleFavorite(id) {
  favorites.has(id)?favorites.delete(id):favorites.add(id);persist();$('navMineCount').textContent=favorites.size;
  renderPlaylists();renderTracks();renderPlayer(player.snapshot());
}
function renderPlaylists() {
  $('navMineCount').textContent=favorites.size;
  const all=[{id:'favorites',name:'좋아요한 음악',ids:[...favorites],fixed:true},...playlists];
  $('savedPlaylists').innerHTML=all.map(p=>`<article class="playlist-card ${activePlaylist===p.id?'active':''}"><button data-playlist="${escape(p.id)}"><h3>${escape(p.name)}</h3><p>${p.ids.length}곡 · ${Math.round(p.ids.reduce((sum,id)=>sum+(byId.get(id)?.duration||0),0)/60)}분</p></button>${p.fixed?'':`<button class="icon-btn remove-playlist" data-delete-playlist="${escape(p.id)}" aria-label="${escape(p.name)} 목록 삭제">${icon('close')}</button>`}</article>`).join('');
}
function openPlaylistForm() {
  const ids=[...selected];if(!ids.length){toast('먼저 곡 앞의 선택 버튼으로 음악을 골라주세요.');return;}
  if(playlists.length>=30){toast('플레이리스트는 최대 30개까지 저장할 수 있어요.');return;}
  pendingPlaylistIds=ids;$('playlistFormDescription').textContent=`선택한 ${ids.length}곡을 하나의 목록으로 저장해요.`;$('playlistName').value='';showDialog('playlistDialog');
}
async function playList(list,shuffle=false,startId=null) {
  if(!player||!list.length){toast('재생할 음악을 먼저 골라주세요.');return false;}
  if(!navigator.onLine){const usable=list.filter(t=>store.has(t.id));if(!usable.length){toast('인터넷이 없어요. 저장한 곡을 선택해 주세요.');return false;}if(usable.length!==list.length){toast(`저장된 ${usable.length}곡만 이어 들을게요.`);list=usable;}}
  resumePending=null;
  const success=await player.playQueue(list,startId,{shuffle,repeat:player.repeat});persist();return success;
}
async function togglePlayback() {
  if(!player)return;
  if(!player.track) {
    if(resumePending){const r=resumePending;const queue=(r.ids||[r.id]).map(id=>byId.get(id)).filter(Boolean);if(queue.length&&await playList(queue,!!saved.shuffle,r.id))player.seek(Math.min(r.time||0,(byId.get(r.id)?.duration||1)-1));}
    else await playList(getVisibleTracks().length?getVisibleTracks():tracks,player.shuffle);
  }else await player.toggle();
}
function renderPlayer(s) {
  const t=s.track;
  $('nowTitle').textContent=t?.title || (resumePending?`${byId.get(resumePending.id)?.title || '지난 음악'} 다시 듣기`:'오늘 밤의 첫 곡을 골라보세요');
  $('nowMeta').textContent=t?`${t.composer} · ${genres[t.genre]}${store.has(t.id)?' · 기기 저장됨':''}`:'작은 음악이 함께할게요.';
  $('nowTitle').title=$('nowTitle').textContent;$('nowMeta').title=$('nowMeta').textContent;
  $('playerArt').className=`mini-art genre-${t?.genre||'lullaby'}`;$('playerArt').innerHTML=icon(t?genreIcons[t.genre]:'moon');
  for(const id of ['playBtn','nightPlay']){$(id).innerHTML=s.state==='loading'?'<span class="loading-spinner" style="width:18px;height:18px;margin:0"></span>':icon(s.playing?'pause':'play');$(id).setAttribute('aria-label',s.playing?'일시정지':'재생');}
  $('nowFavorite').disabled=!t;$('nowFavorite').classList.toggle('liked',!!t&&favorites.has(t.id));$('nowFavorite').setAttribute('aria-pressed',String(!!t&&favorites.has(t.id)));
  $('shuffleBtn').classList.toggle('active',s.shuffle);$('shuffleBtn').setAttribute('aria-pressed',String(s.shuffle));$('shuffleBtn').setAttribute('aria-label',`무작위 재생 ${s.shuffle?'켜짐':'꺼짐'}`);
  $('repeatBtn').classList.toggle('active',s.repeat!=='off');$('repeatBtn').setAttribute('aria-label',{all:'전체 반복',one:'한 곡 반복',off:'반복 끄기'}[s.repeat]);$('repeatBtn').title={all:'전체 반복',one:'한 곡 반복',off:'반복 끄기'}[s.repeat];$('repeatOne').hidden=s.repeat!=='one';
  $('volume').value=Math.round(s.volume*100);$('nightVolume').value=Math.round(s.volume*100);
  $('nightTitle').textContent=t?.title||'고요한 밤을 준비해요';$('nightMeta').textContent=t?`${t.composer} · ${genres[t.genre]}`:'음악을 선택하고 편안히 쉬세요.';
  $('nightShuffle').classList.toggle('active',s.shuffle);$('nightShuffle').setAttribute('aria-pressed',String(s.shuffle));
  $('nightRepeat').classList.toggle('active',s.repeat!=='off');$('nightRepeat').setAttribute('aria-label',{all:'전체 반복',one:'한 곡 반복',off:'반복 끄기'}[s.repeat]);$('nightRepeatLabel').textContent={all:'전체 반복',one:'한 곡 반복',off:'반복 끄기'}[s.repeat];
  $('playerState').textContent=s.state==='loading'?'음악을 불러오는 중':s.playing?'재생 중':s.state==='error'?'재생 오류':t?'일시정지':'재생 준비';
  updateTrackPlaying();updateTime(s);if($('queueDialog').open)renderQueue(s);
}
function updateTime(s) {if(document.activeElement!==$('seekBar')){$('seekBar').max=s.duration||1;$('seekBar').value=s.currentTime||0;}$('currentTime').textContent=fmt(s.currentTime);$('duration').textContent=fmt(s.duration);$('seekBar').setAttribute('aria-valuetext',`${fmt(s.currentTime)} / ${fmt(s.duration)}`);if(Date.now()-lastSave>5000&&s.track){lastSave=Date.now();persist();}}
function renderTimer(s) {
  const timer=s.timer;const text=timer?`${Math.ceil(timer.remaining/60)}분 후 종료`:'타이머 꺼짐';
  $('timerSummary')?.remove();$('timerDetail').innerHTML=`${timer?fmt(timer.remaining)+' 후 종료':'타이머 꺼짐'}${icon('clock')}`;
  $('timerBadge').textContent=timer?`${Math.ceil(timer.remaining/60)}분`:'';$('timerBtn').classList.toggle('active',!!timer);
  $('nightTimer').textContent=timer?`${fmt(timer.remaining)} 후 조용히 종료`:'타이머 설정';
  $('timerDialogStatus').textContent=timer?`${fmt(timer.remaining)} 남음${timer.fadeSeconds?` · 마지막 ${timer.fadeSeconds}초 동안 소리가 줄어들어요.`:''}`:'타이머가 설정되지 않았어요.';
  document.querySelectorAll('[data-minutes]').forEach(b=>b.classList.toggle('active',!timer&&b.dataset.minutes==='0'));
}
function setTimer(minutes) {if(!player)return;if(minutes===0)player.clearTimer();else player.setTimer(minutes,fadeSeconds);persist();toast(minutes?`${minutes}분 후 ${fadeSeconds?'서서히 ':''}음악을 멈춥니다.`:'타이머를 해제했어요.');}
function cycleRepeat(){const s=player.snapshot();const next={all:'one',one:'off',off:'all'}[s.repeat];player.setRepeat(next);toast({all:'목록 전체를 반복합니다.',one:'현재 한 곡을 반복합니다.',off:'목록을 한 번 듣고 멈춥니다.'}[next]);}
function renderQueue(s=player?.snapshot()) {
  if(!s)return;$('queueInfo').textContent=`${s.queue.length}곡 · ${s.shuffle?'무작위':'목록 순서'} · ${{all:'전체 반복',one:'한 곡 반복',off:'반복 없음'}[s.repeat]}`;
  $('queueList').innerHTML=s.queue.length?s.queue.map((t,i)=>`<button class="queue-item ${i===s.queueIndex?'active':''}" data-queue="${t.id}"><span>${i===s.queueIndex?'♪ ':''}${escape(t.title)}<small class="queue-composer">${escape(t.composer)}</small></span><span>${fmt(t.duration)}</span></button>`).join(''):'<div class="empty-state"><h3>아직 재생 중인 목록이 없어요.</h3></div>';
}
function renderOffline(s=store?.snapshot()) {
  if(!s)return;$('navOfflineCount').textContent=s.storedCount;
  $('offlineDetail').textContent=`전체 ${tracks.length}곡 중 ${s.storedCount}곡 저장됨 · ${mb(s.storedBytes)}`;
  $('teaserSize').textContent=s.storedCount===tracks.length?`${tracks.length}곡 저장 완료 · ${mb(s.storedBytes)}`:`${tracks.length}곡 전체 약 ${mb(tracks.reduce((sum,t)=>sum+t.bytes,0))}`;
  for(const id of ['downloadAll','downloadAllHero']){$(id).disabled=s.downloading||s.storedCount===tracks.length;$(id).textContent=s.storedCount===tracks.length?'전체 음악 저장 완료':s.downloading?'음악 저장 중…':id==='downloadAll'?`${tracks.length}곡 모두 저장`:'전체 음악 저장';}
  $('downloadSelected').disabled=s.downloading;$('cancelDownload').hidden=!s.downloading;
  $('downloadProgress').hidden=!(s.downloading||s.total);
  $('downloadLabel').textContent=s.downloading?`${s.completed} / ${s.total}곡 저장 중 · ${mb(s.bytes)}`:s.cancelled?`저장 중단 · ${s.completed}곡 보관됨`:s.failed?`${s.completed}곡 저장 · ${s.failed}곡 다시 저장 필요`:`${s.completed}곡 저장 완료`;
  $('downloadBar').max=Math.max(1,s.total);$('downloadBar').value=s.completed;
  $('downloadResult').textContent=s.failed?(s.errors[0]?.message||'연결을 확인한 뒤 다시 저장해 주세요.'):s.cancelled?'저장한 곡은 남아 있어요. 다시 저장하면 이어서 진행합니다.':s.downloading?'화면을 열어두세요. 완료된 음악은 바로 오프라인에서 들을 수 있어요.':s.total?'이제 인터넷 없이도 저장한 음악을 들을 수 있어요.':'';
  $('shellState').textContent=shellReady?'앱 오프라인 실행 준비 완료':'앱 화면의 오프라인 준비 중 · 잠시 기다려주세요.';
  if(!s.supported){$('shellState').textContent='오프라인 저장을 지원하지 않는 환경이에요. Chrome 또는 Safari에서 열어주세요.';}
}
async function updateStorage() {
  if(!store)return;const e=await store.estimate();$('storageInfo').textContent=`음원 ${mb(e.appBytes)}${e.quota?` · 브라우저 저장 여유 ${mb(Math.max(0,e.quota-(e.usage||0)))}`:''}${e.persisted?' · 저장 유지 허용':''}`;
}
async function download(list) {
  if(!list.length){toast('저장할 곡을 먼저 선택해 주세요.');return;}
  if(store.downloading){toast('음악을 저장하고 있어요. 완료 후 다시 선택해 주세요.');return;}
  if(!navigator.onLine){toast('음악을 새로 저장하려면 인터넷 연결이 필요해요.');return;}
  try {const s=await store.download(list);if(!s.cancelled&&!s.failed)toast(`${s.completed}곡을 기기에 저장했어요.`);await updateStorage();renderTracks();renderOffline();}catch(e){toast(e.message);}
}
function updateConnection(){const online=navigator.onLine;$('connection').classList.toggle('offline',!online);$('connection').innerHTML=icon(online?'wifi':'download')+`<span>${online?'온라인':'오프라인'}</span>`;}
async function install() {
  if(location.origin==='https://jinwoo165.github.io'&&location.pathname.startsWith('/ddalkkak/goyo/')){
    if(!navigator.onLine){toast('고요를 별도로 설치하려면 인터넷에 연결해 주세요. 저장한 음악은 계속 들을 수 있어요.');return;}
    location.assign('https://jinwoo165.github.io/goyo/');
    return;
  }
  if(deferredInstall){await deferredInstall.prompt();deferredInstall=null;return;}
  showDialog('aboutDialog');$('installHelp').hidden=false;
  $('installHelp').textContent=/iPhone|iPad|iPod/.test(navigator.userAgent)?'Safari의 공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 선택하세요.':'Chrome 오른쪽 위 ⋮ 메뉴에서 ‘앱 설치’ 또는 ‘홈 화면에 추가’를 선택하세요. 앱 안의 브라우저라면 Chrome으로 먼저 여세요.';
  $('installHelp').scrollIntoView({block:'center'});
}

function bind() {
  document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>setView(b.dataset.view));
  document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>b.closest('dialog').close());
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}}));
  $('genreFilters').onclick=e=>{const b=e.target.closest('[data-genre]');if(!b)return;const k=b.dataset.genre;if(k==='all')selectedGenres.clear();else selectedGenres.has(k)?selectedGenres.delete(k):selectedGenres.add(k);renderFilters();renderTracks();};
  $('resetFilters').onclick=resetFilters;$('searchInput').oninput=e=>{search=e.target.value.trim().toLowerCase();renderTracks();};
  $('trackList').addEventListener('change',e=>{if(e.target.matches('.track-select')){const id=e.target.dataset.id;e.target.checked?selected.add(id):selected.delete(id);updateSelection();}});
  $('trackList').onclick=async e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.dataset.play){const id=b.dataset.play;if(player.track?.id===id)await player.toggle();else await playList(getVisibleTracks(),player.shuffle,id);}
    if(b.dataset.favorite)toggleFavorite(b.dataset.favorite);
    if(b.dataset.download){const t=byId.get(b.dataset.download);if(store.has(t.id)){confirmAction('기기에서 음원 삭제',`‘${t.title}’의 다운로드만 지웁니다. 좋아요와 목록은 유지돼요.`,async()=>{await store.remove(t.id);renderTracks();await updateStorage();toast('기기에 저장한 음원을 지웠어요.');});}else await download([t]);}
    if(b.dataset.empty){b.dataset.empty==='browse'?setView('browse'):resetFilters();}
  };
  $('selectAll').onclick=()=>{const list=getVisibleTracks();const clear=list.every(t=>selected.has(t.id));list.forEach(t=>clear?selected.delete(t.id):selected.add(t.id));updateSelection();};
  $('clearSelected').onclick=()=>{selected.clear();updateSelection();};
  $('playFiltered').onclick=()=>playList(getVisibleTracks(),false);$('shuffleFiltered').onclick=()=>playList(getVisibleTracks(),true);
  $('playSelected').onclick=()=>playList(selectedTracks(),false);$('shuffleSelected').onclick=()=>playList(selectedTracks(),true);
  $('savePlaylist').onclick=openPlaylistForm;$('saveSelected').onclick=openPlaylistForm;
  $('playlistForm').onsubmit=e=>{e.preventDefault();const name=$('playlistName').value.trim();if(!name){$('playlistName').focus();return;}const p={id:`pl-${Date.now()}-${Math.random().toString(36).slice(2,7)}`,name,ids:[...pendingPlaylistIds]};playlists.push(p);activePlaylist=p.id;persist();$('playlistDialog').close();selected.clear();setView('mine');toast(`‘${name}’ 목록을 저장했어요.`);};
  $('savedPlaylists').onclick=e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.playlist){activePlaylist=b.dataset.playlist;resetFilters();renderPlaylists();}if(b.dataset.deletePlaylist){const p=playlists.find(p=>p.id===b.dataset.deletePlaylist);confirmAction('플레이리스트 삭제',`‘${p.name}’ 목록을 삭제합니다. 다운로드한 음악은 남아 있어요.`,()=>{playlists=playlists.filter(x=>x.id!==p.id);if(activePlaylist===p.id)activePlaylist='favorites';persist();renderPlaylists();renderTracks();});}};
  for(const id of ['playBtn','nightPlay'])$(id).onclick=togglePlayback;
  for(const id of ['prevBtn','nightPrev'])$(id).onclick=()=>player.previous();
  for(const id of ['nextBtn','nightNext'])$(id).onclick=()=>player.next();
  for(const id of ['shuffleBtn','nightShuffle'])$(id).onclick=()=>{player.setShuffle(!player.shuffle);toast(player.shuffle?'지금 재생목록을 무작위로 이어 듣습니다.':'지금 재생목록의 순서대로 듣습니다.');};
  for(const id of ['repeatBtn','nightRepeat'])$(id).onclick=cycleRepeat;
  $('nowFavorite').onclick=()=>{if(player.track)toggleFavorite(player.track.id);};
  $('seekBar').onchange=e=>player.seek(Number(e.target.value));
  for(const id of ['volume','nightVolume'])$(id).oninput=e=>player.setVolume(Number(e.target.value)/100);
  $('nightBtn').onclick=$('playerArt').onclick=()=>showDialog('nightDialog');
  for(const id of ['timerBtn','timerDetail','nightTimer'])$(id).onclick=()=>{if($('nightDialog').open)$('nightDialog').close();renderTimer(player.snapshot());showDialog('timerDialog');};
  for(const id of ['queueBtn','nightQueue'])$(id).onclick=()=>{if($('nightDialog').open)$('nightDialog').close();renderQueue();showDialog('queueDialog');};
  document.querySelectorAll('[data-minutes]').forEach(b=>b.onclick=()=>{setTimer(Number(b.dataset.minutes));if(b.closest('#timerDialog'))$('timerDialog').close();});
  $('customTimerForm').onsubmit=e=>{e.preventDefault();const min=Number($('customMinutes').value);if(min>=1&&min<=720){setTimer(min);$('timerDialog').close();}};
  $('fadeSeconds').value=fadeSeconds;$('fadeSeconds').onchange=e=>{fadeSeconds=Number(e.target.value);if(player.timer)player.setTimer(Math.max(.001,(player.timer.deadline-Date.now())/60000),fadeSeconds);persist();};
  $('clearTimer').onclick=()=>{setTimer(0);$('timerDialog').close();};
  $('startNight').onclick=async()=>{const calm=tracks.filter(t=>['lullaby','ambient','ballad'].includes(t.genre));if(await playList(calm,true)){setTimer(45);showDialog('nightDialog');}};
  $('downloadAllHero').onclick=()=>{setView('offline');download(tracks);};$('downloadAll').onclick=()=>download(tracks);$('downloadSelected').onclick=()=>download(selectedTracks());$('cancelDownload').onclick=()=>store.cancel();
  $('persistBtn').onclick=async()=>{const result=await navigator.storage?.persist?.().catch(()=>false);toast(result?'기기에 저장한 음악을 유지하도록 허용됐어요.':'자동 유지가 허용되지 않았어요. 저장한 곡은 사용할 수 있지만 기기가 공간을 회수할 수 있어요.');updateStorage();};
  $('clearDownloads').onclick=()=>{confirmAction('저장한 음원 비우기','이 앱에 저장한 음원(교체 전 음악 포함)을 이 기기에서 지웁니다. 좋아요와 플레이리스트는 유지됩니다.',async()=>{await store.clear();renderTracks();renderOffline();await updateStorage();toast('저장한 음원을 비웠어요.');});};
  $('confirmAction').onclick=async()=>{const fn=confirmCallback;confirmCallback=null;$('confirmDialog').close();try{await fn?.();}catch(e){toast(e.message);}};
  for(const id of ['aboutBtn','mobileMore'])$(id).onclick=()=>showDialog('aboutDialog');
  $('installBtn').onclick=$('installDialogBtn').onclick=install;
  $('queueList').onclick=e=>{const b=e.target.closest('[data-queue]');if(b)playList(player.snapshot().queue,player.shuffle,b.dataset.queue);};
  $('exportSettings').onclick=()=>{persist();const blob=new Blob([JSON.stringify(createBackup(),null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='goyo-playlists.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);toast('이전 보관 목록을 포함한 백업 파일을 만들었어요.');};
  $('importSettings').onchange=async e=>{
    const file=e.target.files?.[0];if(!file)return;
    try {
      if(file.size>5000000)throw new Error('백업 파일이 너무 큽니다.');
      const incoming=prepareBackup(JSON.parse(await file.text()));
      const archiveMessage=incoming.hasMissing?' 현재 컬렉션에 없는 곡의 목록은 이전 백업에 보관합니다.':incoming.archives.length?' 이전 보관 목록도 함께 유지됩니다.':'';
      confirmAction('백업 목록 복원',`좋아요 ${incoming.favorites.length}곡, 플레이리스트 ${incoming.playlists.length}개로 현재 목록을 교체합니다.${archiveMessage}`,()=>{
        favorites=new Set(incoming.favorites);playlists=incoming.playlists.map((p,i)=>({...p,id:`restore-${Date.now()}-${i}`}));catalogueArchives=incoming.archives;
        if(incoming.restoreLast&&!player.track)resumePending=incoming.last;
        activePlaylist='favorites';persist();renderPlaylists();renderTracks();renderPlayer(player.snapshot());toast('내 음악 목록을 복원했어요.');
      });
    }catch(error){toast(error.message);}e.target.value='';
  };
  window.addEventListener('keydown',e=>{if(e.code==='Space'&&!/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName)&&!document.querySelector('dialog[open]')){e.preventDefault();togglePlayback();}});
}
async function init() {
  updateConnection();window.addEventListener('online',updateConnection);window.addEventListener('offline',updateConnection);
  window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferredInstall=e;});
  // A visible full player opens from the album cover on narrow screens.
  const tools=document.createElement('div');tools.className='night-extra';tools.innerHTML=`<div><button id="nightShuffle" class="icon-btn" aria-label="무작위 재생" aria-pressed="false">${icon('shuffle')}</button><button id="nightRepeat" class="text-button">${icon('repeat')}<span id="nightRepeatLabel">전체 반복</span></button><button id="nightQueue" class="icon-btn" aria-label="재생 대기목록">${icon('list')}</button></div><label for="nightVolume">${icon('volume')}<input id="nightVolume" type="range" min="0" max="100" value="40" aria-label="음악 음량"></label>`;$('nightTimer').before(tools);
  try {
    const r=await fetch('./tracks.json');if(!r.ok)throw new Error('목록 응답 오류');tracks=await r.json();if(!Array.isArray(tracks)||tracks.length<50||tracks.some(t=>!t||!t.id||!t.src||!t.title||!t.composer||!genres[t.genre]||!Number.isFinite(t.duration)||t.duration<=0||t.duration>180||!Number.isFinite(t.bytes)||t.bytes<=0))throw new Error('음악 목록 확인 실패');
    byId=new Map(tracks.map(t=>[t.id,t]));if(byId.size!==tracks.length)throw new Error('음악 목록 중복');
    const collection=migrateCollection(saved,byId);favorites=new Set(collection.favorites);playlists=collection.playlists;resumePending=collection.last;catalogueArchives=collection.archives;
    // The old snapshot and new active lists are saved in one atomic storage write.
    persist();
    store=new OfflineStore(tracks);player=new SleepPlayer({offlineStore:store,volume:Number.isFinite(saved.volume)?Math.max(0,Math.min(1,saved.volume)):.4});
    player.audio.id='audioPlayer';player.audio.hidden=true;player.audio.setAttribute('aria-hidden','true');document.body.append(player.audio);
    player.setShuffle(!!saved.shuffle);player.setRepeat(['off','all','one'].includes(saved.repeat)?saved.repeat:'all');
    bind();renderFilters();renderTracks();renderPlaylists();renderPlayer(player.snapshot());renderTimer(player.snapshot());
    $('librarySummary').textContent=`고요 셀렉션 ${tracks.length}곡 · 모두 3분 이내`;
    $('musicStoryTitle').textContent=`고요 셀렉션 ${tracks.length}곡의 음악 이야기`;$('helpDownloadAll').textContent=`${tracks.length}곡 모두 저장`;
    for(const type of ['state','track','duration'])player.addEventListener(type,e=>renderPlayer(e.detail));
    player.addEventListener('time',e=>updateTime(e.detail));player.addEventListener('timer',e=>renderTimer(e.detail));
    player.addEventListener('timerend',()=>{persist();toast('설정한 시간이 되어 음악을 멈췄어요. 편안한 밤 보내세요.');});
    player.addEventListener('settings',e=>{renderPlayer(e.detail);persist();});player.addEventListener('queue',e=>{if($('queueDialog').open)renderQueue(e.detail);});
    player.addEventListener('error',e=>{const message=e.detail.error?.message||'재생할 수 없습니다.';toast(message);if($('nightDialog').open)$('nightMeta').textContent=message;});
    store.addEventListener('progress',e=>renderOffline(e.detail));store.addEventListener('change',e=>{renderOffline(e.detail);clearTimeout(downloadRenderPending);downloadRenderPending=setTimeout(()=>renderTracks(),80);});
    store.addEventListener('error',e=>{renderOffline(e.detail);if(!e.detail.downloading)toast(e.detail.errors[0]?.message||'저장 상태를 확인하지 못했어요.');});
    await store.init().catch(()=>toast('기기 저장공간을 열지 못했어요. 온라인 재생은 사용할 수 있어요.'));renderOffline();await updateStorage();
    if(store.registration){
      const workerURL=new URL('sw.js',store.registration.scope).href;
      const checkShell=()=>{shellReady=store.registration.active?.state==='activated'&&navigator.serviceWorker.controller?.scriptURL===workerURL;renderOffline();};
      navigator.serviceWorker.addEventListener('controllerchange',checkShell);
      navigator.serviceWorker.ready.then(checkShell);checkShell();
      const showUpdate=()=>{if(store.registration.waiting){const b=document.createElement('button');b.className='text-button';b.textContent='새 버전 적용';b.onclick=()=>{if(player.snapshot().playing){toast('음악을 멈춘 뒤 새 버전을 적용해 주세요.');return;}store.registration.waiting.postMessage({type:'SKIP_WAITING'});navigator.serviceWorker.addEventListener('controllerchange',()=>location.reload(),{once:true});};if(!$('updateApp')){b.id='updateApp';$('storageInfo').after(b);}}};
      const watchWorker=()=>{store.registration.installing?.addEventListener('statechange',()=>{checkShell();showUpdate();});};
      showUpdate();watchWorker();store.registration.addEventListener('updatefound',watchWorker);
    }
    if(saved.timer?.deadline>Date.now())player.setTimer((saved.timer.deadline-Date.now())/60000,saved.timer.fadeSeconds??30);
    window.addEventListener('pagehide',persist);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){if(!store.downloading)void store.init({register:false}).catch(()=>{});updateConnection();}});
  } catch(error) {
    $('trackList').innerHTML=`<div class="empty-state">${icon('info')}<h3>음악 목록을 열지 못했어요.</h3><p>처음 방문이라면 인터넷을 연결하고 다시 열어주세요.</p><button class="outline-btn" id="retryApp">다시 열기</button></div>`;$('resultCount').textContent='불러오기 실패';$('retryApp').onclick=()=>location.reload();console.error('Goyo init:',error);
  }
}
init();
