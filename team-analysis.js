(()=>{'use strict';
const el=id=>document.getElementById(id),E=window.TeamEngine,labels={pts:'Sayı',threes:'Üçlük',reb:'Ribaund',ast:'Asist',stl:'Top çalma',blk:'Blok',to:'Top kaybı ↓',fg:'FG%',ft:'FT%'};
const cols=[['gp','GP'],['mpg','ORT. DK'],['rank','Sıra'],['fg','FG%'],['ft','FT%'],['threes','ORT. 3PTM'],['pts','ORT. PTS'],['reb','ORT. REB'],['ast','ORT. AST'],['stl','ORT. ST'],['blk','ORT. BLK'],['to','ORT. TO']];
let catalog=null,league=null,locks=new Set(),state={team:'',query:'',list:'roster',sort:'pts'},busy=false;
let saved;try{saved=JSON.parse(localStorage.getItem('chaxini-team-state')||'null')}catch{}
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format=(x,pct=false)=>Number.isFinite(x)?pct?(x*100).toFixed(1)+'%':Number.isInteger(x)?String(x):x.toFixed(1):'—';
const cache={async get(key){try{return await new Promise(resolve=>{const r=indexedDB.open('chaxini-players',1);r.onupgradeneeded=()=>r.result.createObjectStore('data');r.onerror=()=>resolve(null);r.onsuccess=()=>{const db=r.result,q=db.transaction('data').objectStore('data').get(key);q.onsuccess=()=>{resolve(q.result);db.close()};q.onerror=()=>{resolve(null);db.close()}}})}catch{return null}},async put(key,value){try{await new Promise(resolve=>{const r=indexedDB.open('chaxini-players',1);r.onupgradeneeded=()=>r.result.createObjectStore('data');r.onerror=()=>resolve();r.onsuccess=()=>{const db=r.result,t=db.transaction('data','readwrite');t.objectStore('data').put(value,key);t.oncomplete=()=>{db.close();resolve()};t.onerror=()=>{db.close();resolve()}}})}catch{}}};
function status(t){el('teamStatus').textContent=t;el('effLeagueStatus').textContent=t}
let liveDay={date:'',states:null,checkedAt:0},dayLoading=false;
async function updateDayStatus(){
 if(dayLoading||liveDay.date===today()&&Date.now()-liveDay.checkedAt<60000)return;dayLoading=true;
 const date=today(),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),15000);
 try{const r=await fetch(`${apiBase}/api/game-status?date=${date}`,{cache:'no-store',signal:controller.signal});if(!r.ok)throw Error('status');const payload=await r.json();if(payload.date!==date||!payload.states)throw Error('status');liveDay={date,states:payload.states,checkedAt:Date.now()}}catch{liveDay={date,states:null,checkedAt:Date.now()}}finally{clearTimeout(timer);dayLoading=false;if(catalog)drawEfficiency()}
}
function schedule(){return Object.fromEntries(data.teams.map(t=>[t,[...new Set(data.weeks.flatMap(w=>w.games[t].map(g=>g.date)))].sort()]))}
function roster(t=league?.teams.find(t=>t.id===state.team)){return (t?.playerIds||[]).map(id=>{const p=catalog.players.find(x=>x.id===id);return p?{...p,slot:league.lineups?.[t.id]?.[id]||'BN'}:null}).filter(p=>p&&E.inScope(p))}
function persist(){try{localStorage.setItem('chaxini-team-state',JSON.stringify({team:state.team,locks:[...locks]}))}catch{}}
async function accept(payload,fromSnapshot=false){
 if(!payload?.catalog?.players?.length||!payload?.league?.teams?.length)throw Error('Geçerli lig ve oyuncu verisi bulunamadı.');
 catalog={...payload.catalog,players:payload.catalog.players.map(E.normalize)};league=payload.league;matchupRequests.clear();el('leagueUrl').value='https://basketball.fantasysports.yahoo.com/nba/'+league.id;
 await cache.put('catalog-'+catalog.season,catalog);await cache.put('league-'+league.id,league);await cache.put('lastLeague',league.id);
 if(!league.teams.some(t=>t.id===state.team))state.team=league.teams.some(t=>t.id===saved?.team)?saved.team:league.teams[0].id;
 locks=new Set(saved?.locks||[]);el('myTeam').innerHTML=league.teams.map(t=>`<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');el('myTeam').value=state.team;el('teamWorkspace').hidden=false;
 el('effTeam').innerHTML=el('myTeam').innerHTML;el('effTeam').value=state.team;
 el('effLeague').textContent=league.name;el('effSetup').hidden=true;el('effWorkspace').hidden=false;
 const stamp=new Date(league.updatedAt).toLocaleString(window.ChaxiniI18n?.locale()||'tr-TR');status(`${league.name} · ${league.teams.length} takım · ${catalog.players.length} oyuncu · ${stamp}${fromSnapshot?' · Kayıtlı kopya':''}`);
 el('catalogStamp').textContent=`Oyuncu istatistikleri: ${new Date(catalog.updatedAt).toLocaleString(window.ChaxiniI18n?.locale()||'tr-TR')} · Ortalamalar oyuncunun süre aldığı maçlardan hesaplanır. FG/FT yüzdeleri isabet/deneme oranıdır. Yahoo sırası kaynak sıralamasıdır. Günlük eklenme yüzdesi kaynaktan alınamadı; öneri puanında kullanılmıyor.`;
 render();
}
function leagueId(url){let u;try{u=new URL(url)}catch{throw Error('Tam Yahoo NBA lig bağlantısını yapıştır.')}if(u.protocol!=='https:'||u.hostname!=='basketball.fantasysports.yahoo.com')throw Error('Yalnızca https://basketball.fantasysports.yahoo.com/nba/… bağlantıları kabul edilir.');const m=u.pathname.match(/^\/nba\/(\d+)(?:\/|$)/);if(!m)throw Error('Lig numarası bağlantıda bulunamadı.');return m[1]}
async function loadLeague(activeLeagueId){if(busy)return;let id;try{id=activeLeagueId||leagueId(el('leagueUrl').value.trim())}catch(e){status(e.message);return}busy=true;el('loadLeague').disabled=el('effRefreshLeague').disabled=true;status('Lig kadroları ve oyuncu havuzu yükleniyor… İlk yükleme birkaç dakika sürebilir.');try{
 const base=apiBase;if(base&&!/^https:\/\//.test(base)&&!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base))throw Error('Veri servisi adresi HTTPS olmalı.');try{localStorage.setItem('chaxini-team-api',base)}catch{}
 const deadline=Date.now()+480000;let job='',payload;
 while(true){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),90000);let response;
  try{response=await fetch(`${base}/api/league?id=${encodeURIComponent(id)}&refresh=1&async=1${job?'&job='+encodeURIComponent(job):''}`,{signal:controller.signal,cache:'no-store'});payload=await response.json()}finally{clearTimeout(timer)}
  if(!response.ok)throw Error(payload.error||`Veri servisi yanıtı: ${response.status}`);
  if(response.status!==202){await accept(payload);break}
  if(!payload.job)throw Error('Sunucu yükleme numarasını döndürmedi.');job=payload.job;
  if(Date.now()>deadline)throw Error('Yahoo verilerinin indirilmesi beklenenden uzun sürdü. Biraz sonra tekrar yenile.');
  status('Yahoo verileri sunucuda indiriliyor… Tamamlandığında kadro otomatik güncellenecek.');
  await new Promise(resolve=>setTimeout(resolve,2500));
 }

 }catch(e){const l=await cache.get('league-'+id),c=l?await cache.get('catalog-'+(new Date().getMonth()>=7?new Date().getFullYear():new Date().getFullYear()-1)):null;
 if(l&&c){await accept({league:l,catalog:c},true);status(el('teamStatus').textContent+' · Yenileme başarısız; son kayıt gösteriliyor. '+(e.name==='AbortError'?'Sunucu yanıtı zaman aşımına uğradı; biraz sonra tekrar dene.':e.message))}else status('Lig yüklenemedi. GitHub Pages üzerinde canlı yükleme için veri servisi bağlantısı gerekir. Kayıtlı örnek ligi açabilir veya bağlantı ayarını yapabilirsin. '+(e.name==='AbortError'?'İstek zaman aşımına uğradı.':e.message));
 }finally{busy=false;el('loadLeague').disabled=el('effRefreshLeague').disabled=false}}
function needs(){const a=[...document.querySelectorAll('#needs input:checked')].map(e=>e.value);return a.length?a:['pts']}
function badge(p){const c=colors[p.nba]||'#506070';return `<span class="monogram" style="--tc:${esc(c)}" title="${esc(names[p.nba]||p.nba)}">${esc(p.nba||'?')}</span>`}
function playerName(p){return `<div class="ta-player">${badge(p)}<div><strong>${esc(p.name)}</strong><small>${esc(p.positions.join(' / '))}${p.slot?' · '+esc(p.slot):''}${p.injury?' · <b class="ta-injury">'+esc(p.injury)+'</b>':''}</small></div></div>`}
function playerRows(players){return `<table class="ta-stats"><thead><tr><th>OYUNCU</th>${cols.map(([k,v])=>`<th>${v}</th>`).join('')}<th>KATILIM</th><th>KORU</th></tr></thead><tbody>${players.map(p=>`<tr><td>${playerName(p)}</td>${cols.map(([k])=>`<td>${format(['gp','mpg','rank'].includes(k)?p[k]:p.stats?.[k],k==='fg'||k==='ft')}</td>`).join('')}<td title="Oyuncu GP / NBA takımının tamamlanan maçları">${format(p.participation,true)}</td><td>${state.list==='roster'?`<input type="checkbox" data-lock="${esc(p.id)}" ${locks.has(p.id)||E.protectedPlayer(p,new Set())?'checked':''} ${E.protectedPlayer(p,new Set())?'disabled':''} aria-label="${esc(p.name)} kadroda koru">`:'—'}</td></tr>`).join('')}</tbody></table>`}
function render(){if(!catalog||!league||!window.data&&typeof data==='undefined')return;
 let list=state.list==='roster'?roster():state.list==='available'?catalog.players.filter(p=>['FA','W'].includes(league.availability[p.id])):catalog.players;
 list=list.filter(E.inScope).filter(p=>`${p.name} ${p.nba} ${p.positions.join(' ')}`.toLocaleLowerCase('tr').includes(state.query.toLocaleLowerCase('tr'))).sort((a,b)=>{const value=p=>['rank','mpg'].includes(state.sort)?p[state.sort]:p.stats?.[state.sort];const av=value(a),bv=value(b);if(!Number.isFinite(av))return Number.isFinite(bv)?1:0;if(!Number.isFinite(bv))return -1;return (['rank','to'].includes(state.sort)?av-bv:bv-av)||(a.rank??9999)-(b.rank??9999)});
 el('playerTable').innerHTML=playerRows(list);el('playerCount').textContent=`${list.length} oyuncu`;
 el('poolNote').textContent=state.list==='available'?'FA: serbest oyuncu. W: waiver sürecinde; hemen alınabileceği varsayılmaz.':'İstatistikler ortak oyuncu havuzundan gelir; lig değişince oyuncunun ortalaması değil, kadro ve müsaitlik bilgisi değişir.';
 drawRecommendations();drawEfficiency();persist();
}
function rotationContext(player, players) {
 const statusCodes = {Q:'Q', QUESTIONABLE:'Q', D:'D', DOUBTFUL:'D', P:'P', PROBABLE:'P', O:'O', OUT:'O'};
 const teammates = players.filter(teammate => {
  const injury = String(teammate.injury || '').trim().toUpperCase();
  return teammate.id !== player.id && player.nba && teammate.nba === player.nba &&
   Object.hasOwn(statusCodes, injury) && teammate.positions.some(position => player.positions.includes(position));
 }).slice(0, 3);
 return teammates.length ? `<details><summary>Rotasyon bilgisi</summary>${teammates.map(teammate => {
  const code = statusCodes[String(teammate.injury).trim().toUpperCase()];
  return `<div>${esc(teammate.name)} (<span class="ta-rec-injury">${code}</span>)</div>`;
 }).join('')}</details>` : '';
}
function drawRecommendations() {
 const categories = needs();
 const recommendations = E.recommend(catalog.players, league.availability, roster(), categories, el('includeWaiver').checked);
 const container = el('recommendations');
 if (!recommendations.length) {
  container.innerHTML = '<p class="ta-empty">Seçilen kategorilerde katılım, dakika ve sağlık koşullarını karşılayan müsait oyuncu bulunamadı.</p>';
  return;
 }
 const columns = [
  ['ÖNERİ', (_, index) => index + 1],
  ...categories.map(category => [labels[category], player => format(player.stats[category], category === 'fg' || category === 'ft')]),
  ['ORT. DK', player => format(player.mpg)],
  ['MAÇ', player => `${player.gp}/${player.teamGp}`]
 ];
 const headers = columns.map(([label]) => `<th scope="col">${label}</th>`).join('');
 const rows = recommendations.map(({player}, index) => {
  const values = columns.map(([label, value]) => `<td><span class="ta-rec-label" aria-hidden="true">${label}</span>${value(player, index)}</td>`).join('');
  const context = rotationContext(player, catalog.players);
  return `<tr role="row">
   <td class="ta-rec-player-cell">${playerName(player)}</td>${values}
   <td class="ta-rec-context"><a href="${esc(player.newsUrl)}" target="_blank" rel="noopener noreferrer">Yahoo oyuncu haberleri ↗</a>${context}</td>
  </tr>`;
 }).join('');
 container.innerHTML = `<div class="ta-recommend-wrap"><table class="ta-stats ta-recommend-table" role="table" aria-label="Oyuncu önerileri">
  <thead><tr role="row"><th scope="col">OYUNCU</th>${headers}<th scope="col">BİLGİ</th></tr></thead>
  <tbody role="rowgroup">${rows}</tbody></table></div>`;
}
const matchupRequests = new Map();
function getMatchup(week, team) {
 const id = league.id;
 const key = `${id}/${week.number}/${team.id}`;
 const cached = matchupRequests.get(key);
 if (cached && (cached.pending || Date.now() - cached.checkedAt < 60000)) return cached;
 const entry = {pending: true, checkedAt: Date.now(), data: null};
 matchupRequests.set(key, entry);
 if (matchupRequests.size > 64) matchupRequests.delete(matchupRequests.keys().next().value);
 const params = new URLSearchParams({id, team: team.id, week: week.number});
 const controller = new AbortController();
 const timer = setTimeout(() => controller.abort(), 180000);
 fetch(`${apiBase}/api/matchup?${params}`, {cache: 'no-store', signal: controller.signal})
  .then(async response => {
   if (!response.ok) return;
   const match = await response.json();
   const verifiedDays = match.dates?.length && match.dates.every(day =>
    Array.isArray(match.dailyLineups?.[day]?.[team.id]) && Array.isArray(match.dailyLineups?.[day]?.[match.opponent]));
   if (match.team === team.id && match.week === week.number && match.start === week.start && match.end === week.end &&
       match.rosters?.[team.id]?.lineup && match.rosters?.[match.opponent]?.lineup &&
       match.actualTotals?.[team.id] && match.actualTotals?.[match.opponent] && match.catalog?.players?.length && verifiedDays) {
    entry.data = match;
   }
  }).catch(() => {}).finally(() => {
   clearTimeout(timer);
   entry.pending = false;
   entry.checkedAt = Date.now();
   if (catalog && league.id === id && state.team === team.id) drawEfficiency();
  });
 return entry;
}

function currentRoster(yahooRoster, playersById) {
 return Object.entries(yahooRoster.lineup).map(([id, {slot, injury}]) => ({
  ...(playersById.get(id) || {id, stats: {}}), slot, injury
 }));
}

function statText(value, category) {
 return format(value, category === 'fg' || category === 'ft');
}

function efficiencyTable(baseline, own, opponent, rival, score, actual, playedGames) {
 const cell = (label, value, className='') => `<td role="cell" class="${className}"><span class="ta-eff-label" aria-hidden="true">${label}</span>${value}</td>`;
 const blank = '<td class="ta-eff-empty"></td>';
 const stats = values => E.cats.map(category => cell(labels[category], statText(values[category], category))).join('');
 const dailyRows = baseline.days.map(day => `<tr role="row"><td class="ta-eff-day">${fmt(day.date, {weekday:'short',day:'numeric',month:'short'})}</td>
  ${cell('MAÇI OLAN',day.scheduled)}${cell('OYNATILABİLEN',day.players.length)}${cell('YEDEKTE KALAN',day.benched)}${stats(day.stats)}${blank}</tr>`).join('');
 const sumRow = (title, games, values, name='') => `<tr role="row" class="ta-week-total">
  <td class="ta-eff-day"><strong>${title}</strong>${name ? `<small data-no-translate>${esc(name)}</small>` : ''}</td>
  ${blank}${cell('OYNATILABİLEN',games,'ta-eff-games')}${blank}${stats(values)}${blank}</tr>`;
 const scoreCells = E.cats.map(category => {
  const result = score.outcomes[category];
  const icon = result === 1 ? '↑' : result === -1 ? '↓' : '—';
  const title = result === 1 ? 'Takımın önde' : result === -1 ? 'Rakip önde' : result === 0 ? 'Berabere' : 'Veri yok';
  const color = result === 1 ? 'positive' : result === -1 ? 'negative' : '';
  return cell(labels[category], `<span class="${color}" title="${title}">${icon}</span>`);
 }).join('');
 return `<table class="ta-stats ta-eff-table" role="table"><thead><tr role="row"><th>GÜN</th><th>MAÇI OLAN</th><th>OYNATILABİLEN</th><th>YEDEKTE KALAN</th>
  ${E.cats.map(category => `<th>${labels[category]}</th>`).join('')}<th>TAHMİNİ SKOR</th></tr></thead>
  <tbody role="rowgroup">${dailyRows}${sumRow('Oynanan maçlar', playedGames, actual)}${sumRow('Takım toplamı', baseline.games + playedGames, own)}
  <tr role="row" class="ta-match-arrows"><td class="ta-eff-empty" colspan="4"></td>${scoreCells}
  ${cell('TAHMİNİ SKOR', score.known ? `${score.wins}-${score.losses}` : '—', 'ta-match-score')}</tr>
  ${sumRow('Rakip toplamı', opponent.games, opponent.stats, rival.name)}</tbody></table>`;
}

function matchupSuggestions(category, groups, own, opponent, score) {
 if (score.outcomes[category] === 1) return '<p class="ta-empty">Bu kategoride takımın zaten önde.</p>';
 if (!groups.length) return '<p class="ta-empty">Bu kategori %4,75 fark sınırında değil veya karşılaştırma verisi eksik.</p>';
 const {options} = groups[0];
 const playerCard = (label, player) => `<div><span class="ta-match-pair-label">${label}</span>${playerName(player)}</div>`;
 return `<section class="ta-match-category"><h3>${labels[category]}</h3>
  ${options.length ? `<ul>${options.map(({add, drop, value, score: projected, projected: updated, delta, addGames, dropGames}) => `<li>
   <div class="ta-match-pair">${playerCard('Ekle',add)}${playerCard('Bırak',drop)}</div>
   <div class="ta-match-effect"><strong>${labels[category]}</strong> <strong>${statText(add.stats[category],category)}</strong>
    · <span>Takım tahmini</span> ${statText(own[category],category)} → <strong>${statText(value,category)}</strong>
    · <span>Rakip</span> ${statText(opponent[category],category)} · <span>Tahmini skor</span> <b>${projected.wins}-${projected.losses}</b></div>
   <p class="ta-swap-games"><span>Eklenen oyuncunun kalan katkısı</span> ${addGames} <span>maç</span> · <span>Bırakılan oyuncudan vazgeçilen</span> ${dropGames ?? '—'} <span>maç</span></p>
   <div class="ta-swap-stats"><table><thead><tr><th>İstatistik</th><th>Önce</th><th>Sonra</th><th>Değişim</th></tr></thead><tbody>${E.cats.map(key => {
    const change = delta[key];
    const beneficial = key === 'to' ? change < 0 : change > 0;
    const percentage = key === 'fg' || key === 'ft';
    const difference = Number.isFinite(change) ? (change > 0 ? '+' : '') + (change * (percentage ? 100 : 1)).toFixed(1) + (percentage ? ' pp' : '') : '—';
    return `<tr><td>${key === category ? `<strong>${labels[key]}</strong>` : labels[key]}</td><td>${statText(own[key],key)}</td><td>${statText(updated[key],key)}</td><td class="${change === 0 ? '' : beneficial ? 'positive' : 'negative'}">${difference}</td></tr>`;
   }).join('')}</tbody></table></div>
  </li>`).join('')}</ul>` : '<p>Bu kategori için uygun oyuncu bulunamadı.</p>'}
 </section>`;
}

let matchupCategory = 'threes';
function drawEfficiency() {
 if (el('efficiencyPage').hidden || typeof data === 'undefined' || !data || !league) return;
 const team = league.teams.find(item => item.id === state.team);
 if (!team) return;
 const selected = el('effDate').value;
 const current = today();
 const date = selected < current ? current : selected;
 const week = data.weeks.find(item => date >= item.start && date <= item.end);
 if (!week) {
  el('effSummary').textContent = 'Seçilen tarih kayıtlı NBA takviminin dışında.';
  el('effDays').innerHTML = '';
  el('effPlans').innerHTML = '';
  el('effPickers').hidden = true;
  return;
 }
 const match = getMatchup(week, team);
 const rival = match.data && league.teams.find(item => item.id === match.data.opponent);
 if (!rival) {
  el('effSummary').textContent = match.pending ? 'Yahoo eşleşmesi ve güncel kadrolar yükleniyor…' : 'Yahoo eşleşmesi veya güncel kadrolar doğrulanamadı.';
  el('effDays').innerHTML = '';
  el('effPlans').innerHTML = '';
  el('effPickers').hidden = true;
  return;
 }
 const dates = match.data.dates.filter(day => day >= date);
 const games = schedule();
 for (const nba of Object.keys(games)) {
  games[nba] = games[nba].filter(day => day !== current || (liveDay.date === current && liveDay.states?.[nba] === 'pre'));
 }
 const yahooOwn = match.data.rosters[team.id];
 const yahooRival = match.data.rosters[rival.id];
 const projectionPlayers = match.data.catalog.players.map(E.normalize);
 const playersById = new Map(projectionPlayers.map(player => [player.id, player]));
 const players = currentRoster(yahooOwn, playersById);
 const rivalPlayers = currentRoster(yahooRival, playersById);
 const slots = yahooOwn.slots;
 const assignments = teamId => Object.fromEntries(dates.map(day => [day, match.data.dailyLineups[day][teamId]]));
 const baseline = E.assignedTotals(players, dates, assignments(team.id));
 const actual = match.data.actualTotals[team.id];
 const own = E.combineStats(actual, E.estimate(baseline.days.flatMap(day => day.players)));
 const projection = E.assignedTotals(rivalPlayers, dates, assignments(rival.id));
 const opponent = {games: projection.games + match.data.gamesPlayed[rival.id],
  stats: E.combineStats(match.data.actualTotals[rival.id], E.estimate(projection.days.flatMap(day => day.players)))};
 const score = E.matchupScore(own, opponent.stats);
 const availability = {...league.availability};
 for (const id of [...Object.keys(yahooOwn.lineup), ...Object.keys(yahooRival.lineup)]) availability[id] = 'owned';
 const groups = E.matchupUpgrades({roster: players, players: projectionPlayers, availability,
  slots, dates, schedule: games, locks, own, opponent: opponent.stats, selectedCategory: matchupCategory, baselineDays: baseline.days, actual});
 el('effSummary').textContent = `${week.number}. hafta · ${fmt(date)} – ${fmt(week.end)} · Oynanan maçlar + kalan maçların tahmini`;
 if (dates.includes(current) && !(liveDay.date === current && liveDay.states)) {
  el('effSummary').textContent += ' · Bugünkü takviye maçları ESPN maç durumu alındığında değerlendirilir.';
 }
 el('effDays').innerHTML = efficiencyTable(baseline, own, opponent, rival, score, actual, match.data.gamesPlayed[team.id]);
 el('effPickers').hidden = false;
 el('effPlans').innerHTML = matchupSuggestions(matchupCategory, groups, own, opponent.stats, score);
 if (!dayLoading && dates.includes(current) && (liveDay.date !== current || Date.now() - liveDay.checkedAt >= 60000)) updateDayStatus();
}

el('loadLeague').onclick=()=>loadLeague();
el('effRefreshLeague').onclick=()=>{if(league)loadLeague(league.id)};el('myTeam').onchange=el('effTeam').onchange=event=>{state.team=event.target.value;el('myTeam').value=el('effTeam').value=state.team;render()};el('taSearch').oninput=()=>{state.query=el('taSearch').value;render()};el('taSort').onchange=()=>{state.sort=el('taSort').value;render()};el('taList').onchange=()=>{state.list=el('taList').value;render()};el('needs').innerHTML=Object.entries(labels).map(([k,v])=>`<label><input type="checkbox" value="${k}" ${k==='threes'?'checked':''}>${v}</label>`).join('');el('needs').onchange=()=>render();el('includeWaiver').onchange=()=>drawRecommendations();el('effDate').value=today();el('effDate').onchange=()=>{drawEfficiency();updateDayStatus()};
el('effCategories').innerHTML = E.cats.map(category => `<label><input type="radio" name="matchup-category" value="${category}" ${category===matchupCategory?'checked':''}>${labels[category]}</label>`).join('');
el('effCategories').onchange = event => {if(event.target.checked){matchupCategory=event.target.value;drawEfficiency()}};
el('playerTable').onclick=e=>{const id=e.target.dataset.lock;if(id){e.target.checked?locks.add(id):locks.delete(id);drawEfficiency();persist()}};
el('sampleLeague').onclick=async()=>{try{await accept(await (await fetch('./team-snapshot.json')).json(),true)}catch(e){status('Kayıtlı lig kopyası açılamadı: '+e.message)}};
let apiBase=location.hostname==='tankosedag.github.io'?'https://chaxini-fantasy-basketbol-takvim.onrender.com':'';try{apiBase=(localStorage.getItem('chaxini-team-api')||apiBase).trim().replace(/\/$/,'')}catch{}
const dailyStatsColumns = [
 ['mpg', 'DK'], ['pts', 'PTS'], ['reb', 'REB'], ['ast', 'AST'], ['threes', '3PTM'],
 ['stl', 'ST'], ['blk', 'BLK'], ['to', 'TO'], ['fg', 'FG%'], ['ft', 'FT%']
];
let dailyPayload = null;
let dailyPlayers = [];
let dailyLoading = false;
let dailyCheckedAt = 0;
let dailyLeagueId = '';
let dailyLeagueOwners = null;
let dailyLeagueLoading = false;

try {
 dailyLeagueId = localStorage.getItem('chaxini-daily-league') || '';
 if (dailyLeagueId) el('dailyLeagueUrl').value = 'https://basketball.fantasysports.yahoo.com/nba/' + dailyLeagueId;
} catch {}

function dailyLeagueStatus(message) {
 const status = el('dailyLeagueStatus');
 status.hidden = !message;
 status.textContent = message;
}

async function loadDailyLeague(id) {
 if (dailyLeagueLoading) return;
 dailyLeagueLoading = true;
 el('dailyLeagueLoad').disabled = true;
 dailyLeagueOwners = null;
 if (dailyPayload) renderDaily();
 dailyLeagueStatus('Yahoo lig kadroları yükleniyor…');
 try {
  const {payload} = await fetchDaily('/api/daily-league?' + new URLSearchParams({id}));
  if (payload.id !== id || !payload.owners || !Object.keys(payload.owners).length) {
   throw Error('Yahoo lig kadroları alınamadı.');
  }
  dailyLeagueId = id;
  dailyLeagueOwners = payload.owners;
  try { localStorage.setItem('chaxini-daily-league', id); } catch {}
  dailyLeagueStatus('Lig kadroları güncellendi.');
 } catch {
  dailyLeagueStatus('Yahoo lig kadroları alınamadı. Lig bağlantısını ve erişimini kontrol et.');
 } finally {
  dailyLeagueLoading = false;
  el('dailyLeagueLoad').disabled = false;
  if (dailyPayload) renderDaily();
 }
}


function renderDailyList(metric, target, countLabel) {
 const number = new Intl.NumberFormat(window.ChaxiniI18n?.locale() || 'tr-TR');
 const byId = new Map(dailyPlayers.map(player => [player.id, player]));
 el(target).innerHTML = dailyPayload[metric].map((trend, index) => {
  const stats = byId.get(trend.id);
  const player = {...trend, nba: trend.nba || stats?.nba,
   positions: trend.positions.length ? trend.positions : stats?.positions || [],
   injury: trend.injury || stats?.injury};
  const owner = dailyLeagueOwners?.[trend.id];
  const leagueStatus = dailyLeagueOwners
   ? `<p class="daily-league-owner"><span>Lig durumu</span> · ${owner ? `<span data-no-translate>${esc(owner)}</span>` : '<span>Boşta</span>'}</p>`
   : '';
  const averages = dailyStatsColumns.map(([key, label]) => {
   const value = key === 'mpg' ? stats?.mpg : stats?.stats?.[key];
   const suffix = key === 'fg' || key === 'ft';
   return `<div><dt>${label}</dt><dd>${format(value, suffix)}</dd></div>`;
  }).join('');
  return `<li>
   <div class="daily-player">
    <span class="daily-rank">${index + 1}</span>
    ${playerName(player)}
    <div class="daily-count"><strong>${number.format(trend.count)}</strong><small>${countLabel}</small></div>
   </div>
   ${leagueStatus}
   <dl class="daily-stats">${averages}</dl>
   ${rotationContext(player, dailyPlayers)}
  </li>`;
 }).join('') || '<li>Bu tarih için işlem bulunamadı.</li>';
}

function renderDaily() {
 renderDailyList('adds', 'dailyAdds', 'Ekleme');
 renderDailyList('drops', 'dailyDrops', 'Bırakma');
}

async function fetchDaily(path) {
 const response = await fetch(apiBase + path, {cache: 'no-store', signal: AbortSignal.timeout(75000)});
 let payload;
 try { payload = await response.json(); }
 catch { throw Error('Günlük analiz sunucusu yanıt vermedi.'); }
 if (!response.ok) throw Error(payload.error || 'Yahoo verileri alınamadı.');
 return {payload, pending: response.status === 202};
}

function dailyStamp() {
 el('dailyStatus').innerHTML = `<span>Yahoo işlem tarihi</span> <b data-no-translate>${esc(fmt(dailyPayload.date, {day:'numeric', month:'long', year:'numeric'}))}</b> · <span>Son yenileme</span> <b data-no-translate>${esc(new Date(dailyPayload.updatedAt).toLocaleTimeString(window.ChaxiniI18n?.locale() || 'tr-TR', {hour:'2-digit', minute:'2-digit'}))}</b>`;
}

async function loadDaily(force = false) {
 if (dailyLoading) return;
 dailyLoading = true;
 el('dailyRefresh').disabled = true;
 el('dailyStatus').textContent = 'Yahoo işlem listeleri yükleniyor…';
 try {
  const {payload} = await fetchDaily('/api/daily-trends' + (force ? '?refresh=1' : ''));
  dailyPayload = payload;
  dailyCheckedAt = Date.now();
  renderDaily();
  el('dailyLists').hidden = false;
 } catch {
  el('dailyStatus').textContent = dailyPayload
   ? 'Yenileme başarısız. Son yüklenen işlem listeleri gösteriliyor.'
   : 'Yahoo işlem listeleri alınamadı. Yeniden dene.';
  dailyLoading = false;
  el('dailyRefresh').disabled = false;
  return;
 }
 try {
  const ids = [...new Set([...dailyPayload.adds, ...dailyPayload.drops].map(player => player.id))];
  if (ids.length) {
   const params = new URLSearchParams({ids: ids.join(',')});
   if (force) params.set('retry', '1');
   const deadline = Date.now() + 180000;
   while (true) {
    const {payload, pending} = await fetchDaily('/api/daily-stats?' + params);
    params.delete('retry');
    if (!pending) {
     dailyPlayers = payload.players.map(E.normalize);
     renderDaily();
     break;
    }
    if (Date.now() >= deadline) throw Error('Yahoo istatistikleri henüz hazır değil.');
    el('dailyStatus').textContent = 'İşlem listeleri hazır. Oyuncu istatistikleri ve rotasyon bilgisi yükleniyor…';
    await new Promise(resolve => setTimeout(resolve, 4000));
   }
  }
  dailyStamp();
 } catch {
  dailyStamp();
  const notice = document.createElement('span');
  notice.textContent = dailyPlayers.length
   ? ' · İstatistikler yenilenemedi. Son alınan değerler gösteriliyor.'
   : ' · Oyuncu istatistikleri ve rotasyon bilgisi alınamadı. Yeniden dene.';
  el('dailyStatus').append(notice);
 } finally {
  dailyLoading = false;
  el('dailyRefresh').disabled = false;
 }
}

el('dailyLeagueForm').onsubmit = event => {
 event.preventDefault();
 let id;
 try {
  id = leagueId(el('dailyLeagueUrl').value.trim());
  if (id.length > 10) throw Error('Geçerli Yahoo NBA lig bağlantısı gir.');
 } catch (error) {
  dailyLeagueStatus(error.message);
  return;
 }
 loadDailyLeague(id);
};
el('dailyRefresh').onclick = () => {
 if (dailyLeagueId) loadDailyLeague(dailyLeagueId);
 loadDaily(true);
};
function openDaily() {
 if (location.hash !== '#gunluk-analiz') return;
 if (dailyLeagueId && !dailyLeagueOwners) loadDailyLeague(dailyLeagueId);
 if (Date.now() - dailyCheckedAt >= 60000) loadDaily();
}
window.addEventListener('hashchange', openDaily);
window.addEventListener('chaxini-language', () => {
 if (dailyPayload) renderDaily();
});
openDaily();

(async()=>{const id=await cache.get('lastLeague');if(id){const l=await cache.get('league-'+id),c=l?await cache.get('catalog-'+(new Date().getMonth()>=7?new Date().getFullYear():new Date().getFullYear()-1)):null;if(l&&c){await accept({league:l,catalog:c},true);return}}try{await accept(await (await fetch('./team-snapshot.json')).json(),true)}catch{status('Kayıtlı veri açılamadı. Siteyi bir web sunucusu üzerinden aç.')}})();
window.addEventListener('chaxini-language',()=>{if(catalog)render()});
window.addEventListener('focus',()=>{if(catalog&&!el('efficiencyPage').hidden)updateDayStatus()});
window.addEventListener('hashchange',()=>{if(catalog&&(location.hash==='#takim-analizi'||location.hash==='#takim-verimlilestirme'))render()});
})();
