"""Chaxini public Yahoo league adapter. Run: pip install -r requirements.txt; python server.py.
Only reads public pages; never asks for Yahoo credentials or performs roster transactions.
"""
import concurrent.futures, datetime as dt, json, os, re, threading, time, uuid, traceback
from pathlib import Path
from urllib.parse import urlparse, parse_qs, urlencode
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from lxml import html
CATALOG_SCHEMA = 2
ROOT=Path(__file__).resolve().parent
CACHE=ROOT/'cache';CACHE.mkdir(exist_ok=True)
LOCK=threading.Lock()
ALIASES={'NOP':'NO','NY':'NYK','GS':'GSW','SA':'SAS','UTAH':'UTA','WSH':'WAS','PHO':'PHX'}
def canon(x):return ALIASES.get(x,x)
def now():return dt.datetime.now(dt.timezone.utc).isoformat()
def season():
 d=dt.datetime.now(dt.timezone.utc);return d.year if d.month>=8 else d.year-1
def get(url):
 req=Request(url,headers={'User-Agent':'Mozilla/5.0 (compatible; Chaxini public league reader)'})
 with urlopen(req,timeout=30) as r:
  if urlparse(r.url).hostname not in {'basketball.fantasysports.yahoo.com','site.api.espn.com'}:raise ValueError('Kaynak giriş veya yönlendirme istiyor. Yalnızca herkese açık ligler okunabilir.')
  raw=r.read(8_000_000)
 return raw.decode('utf-8','replace')
def text(n):return ' '.join(n.text_content().split())
def roster_slot(value):
    return re.sub(r'\s+', '', value).upper()

def inactive_slot(slot):
    return roster_slot(slot) in {'IL','IL+','IR','IR+','NA'}

def num(v):
 try:return float(v.replace('%',''))
 except (ValueError,AttributeError):return None
def identity(cell):
 a=cell.xpath('.//a[@data-ys-playerid and @title]')
 if not a:return None
 a=a[0];label=text(a);sub=cell.xpath('.//div[contains(@class,"ysf-player-name")]//span[contains(@class,"Fz-xxs")]')
 m=re.search(r'\b([A-Z]{2,4})\s*-\s*([A-Z,]+)',' '.join(text(x) for x in sub) if sub else text(cell))
 status=cell.xpath('.//*[contains(concat(" ",normalize-space(@class)," ")," injury-status ")]')
 if not status:status=cell.xpath('.//span[contains(@class,"player-status")]//abbr')
 # Yahoo uses an abbreviation element or a specific status label, not notes text.
 st=''
 for el in cell.xpath('.//*[@title or @class]'):
  c=el.get('class','');v=text(el)
  if ('status' in c or 'injury' in c) and v in {'O','Q','P','GTD','D','INJ','IL','NA','OFS','SUSP'}:st=v;break
 return {'id':a.get('data-ys-playerid'),'name':label,'nba':canon(m.group(1)) if m else '', 'positions':m.group(2).split(',') if m else [],'injury':st,'newsUrl':f'https://sports.yahoo.com/nba/players/{a.get("data-ys-playerid")}/news'}
def player_columns(table):
 # Yahoo may insert optional columns such as position rank.
 headers = table.xpath('./thead/tr[last()]/*[self::th or self::td]')
 sort_keys = {
  '0':'gp', 'OR':'preRank', 'AR':'rank', 'R_PO':'rosteredPct', 'MPG':'mpg',
  '4':'fgm', '5':'fg', '7':'ftm', '8':'ft', '10':'threes', '12':'pts',
  '15':'reb', '16':'ast', '17':'stl', '18':'blk', '19':'to'
 }
 labels = {
  'ROSTERSTATUS':'availability', 'GP':'gp', 'PRESEASON':'preRank',
  'CURRENT':'rank', 'ROS':'rosteredPct', 'MPG':'mpg', 'FGMA':'fgm',
  'FG':'fg', 'FTMA':'ftm', 'FT':'ft', '3PTM':'threes', 'PTS':'pts',
  'REB':'reb', 'AST':'ast', 'ST':'stl', 'STL':'stl', 'BLK':'blk', 'TO':'to'
 }
 columns = {}
 index = 0
 for header in headers:
  links = header.xpath('.//a[@href]')
  sorts = [parse_qs(urlparse(link.get('href')).query).get('sort', [''])[0] for link in links]
  key = next((sort_keys[value] for value in sorts if value in sort_keys), None)
  if key is None:
   label = re.sub(r'[^A-Z0-9]', '', text(header).upper())
   key = labels.get(label)
  if key:
   columns[key] = index
  index += int(header.get('colspan', '1'))
 required = set(labels.values())
 if not required.issubset(columns):
  raise ValueError('Yahoo oyuncu istatistik sütunları okunamadı. Eksik alanlar: ' +
                   ', '.join(sorted(required - columns.keys())))
 return columns

def parse_players(source):
 document = html.fromstring(source)
 result = []
 for table in document.xpath('//table'):
  rows = table.xpath('./tbody/tr[td[contains(concat(" ",normalize-space(@class)," ")," player ")]] | ./tr[td[contains(concat(" ",normalize-space(@class)," ")," player ")]]')
  if not rows:
   continue
  columns = player_columns(table)
  for row in rows:
   cells = row.xpath('./td')
   player = identity(row.xpath('./td[contains(concat(" ",normalize-space(@class)," ")," player ")]')[0])
   if not player:
    continue
   if len(cells) <= max(columns.values()):
    raise ValueError('Yahoo oyuncu satırı eksik. Ligi tekrar yenile.')
   values = {key:text(cells[index]) for key,index in columns.items()}
   player.update({key:num(values[key]) for key in ('gp','preRank','rank','rosteredPct')})
   minutes = re.fullmatch(r'(\d+):(\d{2})', values['mpg'])
   player['mpg'] = int(minutes[1]) + int(minutes[2])/60 if minutes else None
   invalid_games = player['gp'] is None and values['gp'] not in {'', '-', '–', '—'}
   missing_minutes = (player['gp'] or 0) > 0 and player['mpg'] is None
   if invalid_games or missing_minutes:
    raise ValueError('Yahoo oyuncusunun maç veya dakika verisi okunamadı: ' + player['name'])
   stats = {}
   for key in ('fgm','ftm'):
    pair = values[key].split('/')
    if len(pair) != 2 and (player['gp'] or 0) > 0:
     raise ValueError('Yahoo şut istatistikleri okunamadı: ' + player['name'])
    stats[key] = num(pair[0])
    stats[key.replace('m','a')] = num(pair[1]) if len(pair) == 2 else None
   for key in ('fg','ft','threes','pts','reb','ast','stl','blk','to'):
    stats[key] = num(values[key])
   player['seasonTotals'] = dict(stats)
   player['stats'] = {key:(value if key in {'fg','ft'} else value/player['gp']
                          if value is not None and player['gp'] else None)
                      for key,value in stats.items()}
   availability = values['availability']
   player['_availability'] = 'FA' if availability == 'FA' else 'W' if re.match(r'^W\b', availability) else 'owned'
   result.append(player)
 return result

def parse_rosters(source,league):
 d=html.fromstring(source);teams=[];lineups={}
 for t in d.xpath('//table[starts-with(@id,"Tst-team-")]'):
  tid=t.get('id').split('-')[-1];prev=t.getprevious();links=prev.xpath('.//a') if prev is not None else []
  name=text(links[0]) if links else 'Takım '+tid;ids=[];slots=[];line={}
  for row in t.xpath('.//tr[td]'):
   cells=row.xpath('./td');p=identity(cells[-1]);slot=text(cells[0])
   if p:ids.append(p['id']);line[p['id']]={'slot':slot,**p}
   if roster_slot(slot) != 'BN' and not inactive_slot(slot):slots.append(slot)
  teams.append({'id':tid,'name':name,'playerIds':ids,'slots':slots});lineups[tid]=line
 if not teams:raise ValueError('Kadro verisi okunamadı. Lig özel olabilir veya Yahoo sayfa düzeni değişmiş olabilir.')
 return teams,lineups

def team_games():
 obj=json.loads(get('https://site.api.espn.com/apis/v2/sports/basketball/nba/standings'));out={}
 if int(obj.get('season',{}).get('year',season()+1))!=season()+1:raise ValueError('NBA sezonu uyuşmuyor')
 for conf in obj.get('children',[]):
  for e in conf.get('standings',{}).get('entries',[]):
   ss={s['name']:s['value'] for s in e.get('stats',[]) if 'value' in s};gp=ss.get('gamesPlayed',ss.get('wins',0)+ss.get('losses',0));out[canon(e['team']['abbreviation'])]=int(gp)
 if len(out)<30:raise ValueError('NBA takım maç sayıları eksik')
 return out

def fetch_catalog(lid):
 allp={};base=f'https://basketball.fantasysports.yahoo.com/nba/{lid}/players?status=ALL&pos=P&stat1=S_S_{season()}&sort=AR&sdir=1&count='
 # Bounded pagination; require an empty page rather than silently accepting a partial pool.
 complete=False
 for block in range(0,1000,100):
  offsets=list(range(block,block+100,25))
  with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:pages=list(pool.map(lambda offset:parse_players(get(base+str(offset))),offsets))
  for page in pages:
   for p in page:allp[p['id']]=p
  if any(len(page)<25 for page in pages):complete=True;break
 if not allp or not complete:raise ValueError('Oyuncu havuzu tamamlanamadı; eksik havuzla öneri üretilmedi.')
 return list(allp.values())

TREND_LIMIT = 15
TREND_URL = 'https://basketball.fantasysports.yahoo.com/nba/buzzindex'
TREND_SORTS = {'adds': 'BI_A', 'drops': 'BI_D'}
TREND_LOCK = threading.Lock()
TREND_CACHE = None
DAILY_STATS_LOCK = threading.Lock()
DAILY_STATS_WORKER = concurrent.futures.ThreadPoolExecutor(max_workers=1)
DAILY_STATS_JOB = None


def read_trends(source, metric):
 document = html.fromstring(source)
 sort_code = TREND_SORTS[metric]
 for table in document.xpath('//table[thead]'):
  columns = {}
  source_date = None
  column = 0
  for header in table.xpath('./thead/tr[last()]/th'):
   for link in header.xpath('.//a[@href]'):
    query = parse_qs(urlparse(link.get('href')).query)
    if query.get('sort', [''])[0] == sort_code:
     columns[metric] = column
     source_date = query.get('date', [''])[0]
    if 'player' in header.get('class', '').split() or text(link) == 'Player':
     columns['player'] = column
   column += int(header.get('colspan', '1'))
  if not {'player', metric}.issubset(columns):
   continue
  if not source_date or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', source_date):
   raise ValueError('Yahoo işlem tarihi okunamadı.')
  players = {}
  for row in table.xpath('./tbody/tr[td] | ./tr[td]'):
   cells = row.xpath('./td')
   if len(cells) <= max(columns.values()):
    continue
   player = identity(cells[columns['player']])
   if not player:
    continue
   count = re.sub(r'[,\s]', '', text(cells[columns[metric]]))
   if not count.isdecimal():
    raise ValueError('Yahoo işlem sayısı okunamadı.')
   players[player['id']] = {**player, 'count': int(count)}
  if not players:
   raise ValueError('Yahoo işlem listesi okunamadı.')
  ranked = sorted(players.values(), key=lambda player: -player['count'])
  return source_date, [player for player in ranked if player['count'] > 0][:TREND_LIMIT]
 raise ValueError('Yahoo işlem tablosu bulunamadı.')


def daily_trends(force=False):
 global TREND_CACHE
 with TREND_LOCK:
  if TREND_CACHE and not force:
   saved_at, payload = TREND_CACHE
   if time.monotonic() - saved_at < 60:
    return payload
  params = {'date': '', 'pos': 'ALL', 'src': 'combined', 'bimtab': 'ALL',
            'trendtab': 'O', 'sort': TREND_SORTS['adds'], 'sdir': '1'}
  source_date, adds = read_trends(get(TREND_URL + '?' + urlencode(params)), 'adds')
  params.update(date=source_date, sort=TREND_SORTS['drops'])
  dropped_date, drops = read_trends(get(TREND_URL + '?' + urlencode(params)), 'drops')
  if dropped_date != source_date:
   raise ValueError('Yahoo ekleme ve bırakma listelerinin tarihleri eşleşmedi.')
  payload = {'date': source_date, 'updatedAt': now(), 'adds': adds, 'drops': drops}
  TREND_CACHE = time.monotonic(), payload
  return payload


def daily_league_rosters(league_id):
 source = get(f'https://basketball.fantasysports.yahoo.com/nba/{league_id}/startingrosters')
 teams, _ = parse_rosters(source, league_id)
 owners = {
  player_id: team['name']
  for team in teams
  for player_id in team['playerIds']
 }
 if not owners:
  raise ValueError('Yahoo ligindeki oyuncu kadroları okunamadı.')
 return {'id': league_id, 'owners': owners}



def daily_catalog():
 season_year = season()
 paths = [CACHE / f'catalog-{season_year}.json', CACHE / f'daily-catalog-{season_year}.json']
 for path in sorted(paths, key=lambda candidate: candidate.stat().st_mtime if candidate.exists() else 0, reverse=True):
  if path.exists() and time.time() - path.stat().st_mtime < 1800:
   data = json.loads(path.read_text())
   if data.get('schemaVersion') == CATALOG_SCHEMA and data.get('players'):
    return data
 return None


def load_daily_catalog():
 season_year = season()
 league = os.getenv('DAILY_STATS_LEAGUE', '212112')
 if not re.fullmatch(r'\d{1,10}', league):
  raise ValueError('Günlük oyuncu istatistikleri için geçerli lig numarası gerekli.')
 players = fetch_catalog(league)
 data = {'schemaVersion': CATALOG_SCHEMA, 'season': season_year, 'updatedAt': now(), 'players': players}
 atomic(CACHE / f'daily-catalog-{season_year}.json', data)
 return data


def daily_stats(ids, retry=False):
 global DAILY_STATS_JOB
 with DAILY_STATS_LOCK:
  data = daily_catalog()
  if data is None:
   if DAILY_STATS_JOB is not None and DAILY_STATS_JOB.done():
    error = DAILY_STATS_JOB.exception()
    if error and not retry:
     raise ValueError('Oyuncu istatistikleri Yahoo’dan alınamadı.') from error
    DAILY_STATS_JOB = None
   if DAILY_STATS_JOB is None:
    DAILY_STATS_JOB = DAILY_STATS_WORKER.submit(load_daily_catalog)
   return None
 players = data['players']
 teams = {player['nba'] for player in players if player['id'] in ids and player.get('nba')}
 return {'updatedAt': data['updatedAt'], 'players': [
  player for player in players
  if player['id'] in ids or player.get('nba') in teams and player.get('injury')
 ]}


def atomic(path,obj):
 tmp=path.with_suffix('.tmp');tmp.write_text(json.dumps(obj,ensure_ascii=False));tmp.replace(path)
def refresh(lid):
 global MATCHUP_GENERATION
 if not re.fullmatch(r'\d{1,10}',lid):raise ValueError('Geçersiz lig numarası')
 teams,lineups=parse_rosters(get(f'https://basketball.fantasysports.yahoo.com/nba/{lid}/startingrosters'),lid)
 players=fetch_catalog(lid);available={p['id']:p.pop('_availability') for p in players};warnings=[]
 try:games=team_games()
 except Exception as e:games={};warnings.append('NBA takım maç sayıları alınamadı. %45 şartı doğrulanamayan oyuncular önerilmez.')
 byid={p['id']:p for p in players}
 for team in teams:
  for pid,metadata in lineups[team['id']].items():
   if pid not in byid:byid[pid]={**metadata,'stats':{},'gp':None,'mpg':None,'rank':None,'preRank':None,'rosteredPct':None}
   available[pid]='owned'
 for p in byid.values():
  gp=games.get(p['nba']);p['teamGp']=gp;p['participation']=p['gp']/gp if gp and p.get('gp') is not None and p['gp']<=gp else None
 stamp=now();catalog={'schemaVersion':CATALOG_SCHEMA,'season':season(),'updatedAt':stamp,'players':list(byid.values()),'teamGames':games,'sources':['Yahoo season totals and per-appearance minutes','ESPN NBA standings'],'warnings':warnings,'dailyAddsAvailable':False}
 league={'id':lid,'name':'Yahoo ligi '+lid,'updatedAt':stamp,'teams':teams,'availability':available,'lineups':{k:{pid:v['slot'] for pid,v in line.items()} for k,line in lineups.items()},'publicOnly':True}
 title=html.fromstring(get(f'https://basketball.fantasysports.yahoo.com/nba/{lid}')).xpath('string(//title)');league['name']=title.split('|')[0].strip() or league['name']
 with LOCK:atomic(CACHE/f'catalog-{season()}.json',catalog);atomic(CACHE/f'league-{lid}.json',league)
 with MATCHUP_LOCK:
  MATCHUP_GENERATION += 1
  for key in list(MATCHUPS):
   if key[0] == lid:del MATCHUPS[key]
 return {'catalog':catalog,'league':league}
# Long Yahoo downloads run outside HTTP requests. Clients poll a short job endpoint.
JOBS={}
JOB_LOCK=threading.Lock()
REFRESH_LOCK=threading.Lock()
def run_job(token,lid):
 try:
  with REFRESH_LOCK:result=refresh(lid)
  with JOB_LOCK:JOBS[token].update(state='done',result=result,finished=time.time())
 except Exception as e:
  traceback.print_exc()
  with JOB_LOCK:JOBS[token].update(state='error',error=str(e),finished=time.time())
def start_job(lid):
 with JOB_LOCK:
  for token,job in list(JOBS.items()):
   if job.get('finished',time.time())<time.time()-600:del JOBS[token]
  for token,job in JOBS.items():
   if job['lid']==lid and job['state']=='loading':return token
  if sum(j['state']=='loading' for j in JOBS.values())>=8:raise ValueError('Sunucu meşgul. Biraz sonra tekrar dene.')
  token=uuid.uuid4().hex;JOBS[token]={'lid':lid,'state':'loading'}
 threading.Thread(target=run_job,args=(token,lid),daemon=True).start()
 return token
GAME_STATUS={}
GAME_STATUS_LOCK=threading.Lock()
def game_status(date):
 if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',date):raise ValueError('Geçersiz tarih')
 dt.date.fromisoformat(date)
 with GAME_STATUS_LOCK:
  cached=GAME_STATUS.get(date)
  if cached and time.time()-cached['fetched']<60:return cached['payload']
 obj=json.loads(get('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates='+date.replace('-','')))
 states={}
 for event in obj.get('events',[]):
  state=event.get('status',{}).get('type',{}).get('state','unknown')
  for comp in event.get('competitions',[]):
   for competitor in comp.get('competitors',[]):
    nba=canon(competitor.get('team',{}).get('abbreviation',''))
    if nba:states[nba]=state
 payload={'date':date,'states':states,'updatedAt':now()}
 with GAME_STATUS_LOCK:
  GAME_STATUS.clear();GAME_STATUS[date]={'fetched':time.time(),'payload':payload}
 return payload

MATCHUPS = {}
MATCHUP_LOCK = threading.Lock()
MATCHUP_GENERATION = 0

def parse_matchup(source, league, team, week):
    document = html.fromstring(source)
    selected_weeks = document.xpath('//select/option[@selected]/@value')
    if not any(parse_qs(urlparse(link).query).get('week') == [week] for link in selected_weeks):
        raise ValueError('Yahoo eşleşme haftası doğrulanamadı.')

    required = {'FG%', 'FT%', '3PTM', 'PTS', 'REB', 'AST', 'ST', 'BLK', 'TO'}
    for table in document.xpath('//table[thead and tbody]'):
        headers = {text(cell) for cell in table.xpath('./thead/tr/th')}
        if not required.issubset(headers):
            continue
        teams = []
        for row in table.xpath('./tbody/tr'):
            for href in row.xpath('./td[1]//a/@href'):
                match = re.fullmatch(rf'/nba/{league}/(\d+)/?', urlparse(href).path)
                if match:
                    teams.append(match[1])
                    break
        if len(teams) == 2 and len(set(teams)) == 2 and team in teams:
            opponent = next(other for other in teams if other != team)
            break
    else:
        raise ValueError('Yahoo haftalık rakibi bulunamadı.')

    dates = set()
    for href in document.xpath('//a[contains(@href,"date=")]/@href'):
        link = urlparse(href)
        query = parse_qs(link.query)
        date = query.get('date', [''])[0]
        if (link.path == f'/nba/{league}/matchup' and query.get('week') == [week]
                and {query.get('mid1', [''])[0], query.get('mid2', [''])[0]} == set(teams)
                and re.fullmatch(r'\d{4}-\d{2}-\d{2}', date)):
            dates.add(date)
    if not dates:
        raise ValueError('Yahoo eşleşme tarihleri bulunamadı.')
    totals = {}
    stat_columns = {'FGM/A*':'fgm', 'FTM/A*':'ftm', '3PTM':'threes', 'PTS':'pts',
                    'REB':'reb', 'AST':'ast', 'ST':'stl', 'BLK':'blk', 'TO':'to'}
    headers = [text(cell) for cell in table.xpath('./thead/tr/th')]
    for row in table.xpath('./tbody/tr'):
        cells = row.xpath('./td')
        ids = [re.fullmatch(rf'/nba/{league}/(\d+)/?', urlparse(href).path)
               for href in cells[0].xpath('.//a/@href')]
        ids = [match[1] for match in ids if match]
        if not ids or ids[0] not in teams:
            continue
        values = {}
        for label, key in stat_columns.items():
            if label not in headers:
                raise ValueError('Yahoo haftalık toplam istatistikleri eksik.')
            raw = text(cells[headers.index(label)]).replace(',', '')
            if key in {'fgm','ftm'}:
                pair = raw.split('/') if '/' in raw else ['0', '0'] if raw in {'-', '—', ''} else []
                if len(pair) != 2:
                    raise ValueError('Yahoo haftalık şut toplamı okunamadı.')
                values[key], values[key.replace('m','a')] = [num(value) for value in pair]
            else:
                values[key] = 0 if raw in {'-', '—', ''} else num(raw)
        if any(value is None for value in values.values()):
            raise ValueError('Yahoo haftalık toplamı okunamadı.')
        values['fg'] = values['fgm'] / values['fga'] if values['fga'] else None
        values['ft'] = values['ftm'] / values['fta'] if values['fta'] else None
        totals[ids[0]] = values
    if set(totals) != set(teams):
        raise ValueError('Yahoo iki takımın haftalık toplamları doğrulanamadı.')
    return {'team': team, 'opponent': opponent, 'week': int(week),
            'start': min(dates), 'end': max(dates), 'dates': sorted(dates),
            'actualTotals': totals}

def parse_daily_matchup(source, league, teams, week, date):
    document = html.fromstring(source)
    expected = {'week': [week], 'date': [date], 'mid1': [teams[0]], 'mid2': [teams[1]]}
    for href in document.xpath('//link[@rel="canonical"]/@href'):
        url = urlparse(href)
        query = parse_qs(url.query)
        if url.path == f'/nba/{league}/matchup' and all(query.get(k) == v for k, v in expected.items()):
            break
    else:
        raise ValueError('Yahoo günlük eşleşme sayfası doğrulanamadı.')

    for table in document.xpath('//table[thead and tbody]'):
        headers = [text(cell) for cell in table.xpath('./thead/tr/th')]
        player_columns = [i for i, label in enumerate(headers) if i > 0 and label == 'Player' and headers[i-1] == 'Pos']
        if len(player_columns) == 2:
            break
    else:
        raise ValueError('Yahoo günlük kadro tablosu okunamadı.')

    lineups = {team: [] for team in teams}
    for row in table.xpath('./tbody/tr[td]'):
        cells = row.xpath('./td')
        for team, column in zip(teams, player_columns):
            if column >= len(cells):
                continue
            player = identity(cells[column])
            if not player:
                continue
            slot = text(cells[column-1])
            if not slot:
                raise ValueError('Yahoo günlük kadro yuvası okunamadı.')
            games = cells[column].xpath('.//span[contains(concat(" ",normalize-space(@class)," ")," ysf-game-status ")]/a')
            upcoming = any(re.match(r'^\d{1,2}:\d{2}\s*[ap]m\b', text(game), re.I) for game in games)
            stats_cells = cells[column+1:column+10]
            played = any(re.fullmatch(r'\d+(?:\.\d+)?|\.\d+', text(cell)) for cell in stats_cells)
            lineups[team].append({'id': player['id'], 'slot': slot,
                                  'injury': player['injury'], 'upcoming': upcoming, 'played': played})
    return lineups

def parse_current_roster(source, league, team):
    document = html.fromstring(source)
    canonical = document.xpath('//link[@rel="canonical"]/@href')
    if not any(urlparse(url).path.rstrip('/') == f'/nba/{league}/{team}' for url in canonical):
        raise ValueError('Yahoo takım sayfası doğrulanamadı.')
    rows = document.xpath('//table[contains(concat(" ",normalize-space(@class)," ")," ysf-rosterswapper ")]/tbody/tr[td]')
    lineup, slots = {}, []
    for row in rows:
        cells = row.xpath('./td')
        if len(cells) < 2:
            continue
        slot = text(cells[0])
        if not slot:
            continue
        player = identity(cells[1])
        if player:
            lineup[player['id']] = {'slot': slot, 'injury': player['injury']}
        if roster_slot(slot) != 'BN' and not inactive_slot(slot):
            slots.append(slot)
    if not lineup or not slots:
        raise ValueError('Yahoo güncel kadrosu okunamadı.')
    return {'lineup': lineup, 'slots': slots}

def projection_catalog(league):
    path = CACHE / f'catalog-{season()}.json'
    with LOCK:
        cached = json.loads(path.read_text()) if path.exists() else {}
    if (cached.get('schemaVersion') == CATALOG_SCHEMA and cached.get('players')
            and time.time() - path.stat().st_mtime < 300):
        return cached
    players = fetch_catalog(league)
    games = team_games()
    for player in players:
        player['teamGp'] = games.get(player['nba'])
        player.pop('_availability', None)
    result = {'schemaVersion': CATALOG_SCHEMA, 'season': season(), 'updatedAt': now(),
              'players': players, 'teamGames': games}
    with LOCK:
        atomic(path, result)
    return result


def league_matchup(league, team, week):
    if not (re.fullmatch(r'\d{1,10}', league) and re.fullmatch(r'\d{1,4}', team)
            and re.fullmatch(r'\d{1,2}', week) and 1 <= int(week) <= 52):
        raise ValueError('Geçersiz lig, takım veya hafta.')
    key = (league, team, week)
    with MATCHUP_LOCK:
        cached = MATCHUPS.get(key)
        if cached and time.monotonic() - cached[0] < 60:
            return cached[1]
        generation = MATCHUP_GENERATION
    url = f'https://basketball.fantasysports.yahoo.com/nba/{league}/matchup?date=totals&week={week}&mid1={team}'
    result = parse_matchup(get(url), league, team, week)
    teams = (team, result['opponent'])
    with concurrent.futures.ThreadPoolExecutor(max_workers=9) as pool:
        catalog_job = pool.submit(projection_catalog, league)
        roster_pages = {tid: pool.submit(get, f'https://basketball.fantasysports.yahoo.com/nba/{league}/{tid}') for tid in teams}
        daily_pages = {day: pool.submit(get, f'https://basketball.fantasysports.yahoo.com/nba/{league}/matchup?week={week}&mid1={team}&mid2={teams[1]}&date={day}') for day in result['dates']}
        result['rosters'] = {tid: parse_current_roster(page.result(), league, tid) for tid, page in roster_pages.items()}
        result['dailyLineups'] = {day: parse_daily_matchup(page.result(), league, teams, week, day) for day, page in daily_pages.items()}
        result['catalog'] = catalog_job.result()
        result['gamesPlayed'] = {
            tid: sum(1 for lineups in result['dailyLineups'].values() for row in lineups[tid]
                     if row['played'] and roster_slot(row['slot']) != 'BN' and not inactive_slot(row['slot']))
            for tid in teams
        }
    with MATCHUP_LOCK:
        if generation != MATCHUP_GENERATION:
            return result
        MATCHUPS.pop(key, None)
        MATCHUPS[key] = (time.monotonic(), result)
        if len(MATCHUPS) > 128:
            MATCHUPS.pop(next(iter(MATCHUPS)))
    return result

class Handler(SimpleHTTPRequestHandler):
 def __init__(self,*a,**kw):super().__init__(*a,directory=str(ROOT),**kw)
 def end_headers(self):
  origin=self.headers.get('Origin','');allowed=os.getenv('ALLOWED_ORIGIN','')
  if origin and origin in [allowed,'http://localhost:8000','http://127.0.0.1:8000']:self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Vary','Origin')
  super().end_headers()
 def do_GET(self):
  u=urlparse(self.path)
  if u.path=='/api/matchup':
   params = parse_qs(u.query)
   try:
    self.reply(200, league_matchup(*(params.get(key, [''])[0] for key in ('id','team','week'))))
   except Exception as e:
    self.reply(502, {'error': str(e)})
   return
  if u.path == '/api/daily-trends':
   try:
    force = parse_qs(u.query).get('refresh') == ['1']
    self.reply(200, daily_trends(force))
   except Exception as exc:
    self.reply(502, {'error': str(exc)})
   return
  if u.path == '/api/daily-league':
   league_id = parse_qs(u.query).get('id', [''])[0]
   if not re.fullmatch(r'\d{1,10}', league_id):
    self.reply(400, {'error': 'Geçerli Yahoo NBA lig bağlantısı gir.'})
    return
   try:
    self.reply(200, daily_league_rosters(league_id))
   except Exception:
    self.reply(502, {'error': 'Yahoo lig kadroları alınamadı.'})
   return
  if u.path == '/api/daily-stats':
   params = parse_qs(u.query)
   ids = params.get('ids', [''])[0].split(',')
   if len(ids) > TREND_LIMIT * 2 or any(not re.fullmatch(r'\d{1,10}', player_id) for player_id in ids):
    self.reply(400, {'error': 'Geçersiz oyuncu listesi.'})
    return
   try:
    result = daily_stats(set(ids), params.get('retry') == ['1'])
    self.reply(200, result) if result is not None else self.reply(202, {'state': 'loading'})
   except Exception as exc:
    self.reply(502, {'error': str(exc)})
   return
  if u.path=='/api/game-status':
   try:self.reply(200,game_status(parse_qs(u.query).get('date',[''])[0]))
   except Exception as e:self.reply(502,{'error':str(e)})
   return
  if u.path=='/api/league':
   lid=parse_qs(u.query).get('id',[''])[0]
   force=parse_qs(u.query).get('refresh',['0'])[0]=='1'
   async_mode=parse_qs(u.query).get('async',['0'])[0]=='1'
   token=parse_qs(u.query).get('job',[''])[0]
   try:
    if not re.fullmatch(r'\d{1,10}',lid):raise ValueError('Geçerli Yahoo NBA lig bağlantısı gir.')
    if token:
     with JOB_LOCK:job=dict(JOBS.get(token,{}))
     if not job or job['lid']!=lid:self.reply(404,{'error':'Yükleme işlemi bulunamadı; sunucu yeniden başlamış olabilir. Tekrar yenile.'});return
     if job['state']=='done':self.reply(200,job['result'])
     elif job['state']=='error':self.reply(502,{'error':job['error']})
     else:self.reply(202,{'job':token,'state':'loading'})
     return
    if async_mode:
     token=start_job(lid);self.reply(202,{'job':token,'state':'loading'});return
    path=CACHE/f'league-{lid}.json';cp=CACHE/f'catalog-{season()}.json'
    cached_catalog = json.loads(cp.read_text()) if cp.exists() else {}
    if not force and path.exists() and cp.exists() and cached_catalog.get('schemaVersion') == CATALOG_SCHEMA and time.time()-path.stat().st_mtime<900 and time.time()-cp.stat().st_mtime<900:
     result={'league':json.loads(path.read_text()),'catalog':cached_catalog}
    else:result=refresh(lid)
    self.reply(200,result)
   except (BrokenPipeError,ConnectionResetError):return
   except Exception as e:
    traceback.print_exc();self.reply(502,{'error':str(e)})
  elif u.path.startswith('/cache/') or u.path.endswith(('.py','.txt')) and u.path!='/KURULUM.txt':self.send_error(404)
  else:super().do_GET()
 def reply(self,status,obj):
  b=json.dumps(obj,ensure_ascii=False).encode()
  try:
   self.send_response(status);self.send_header('Content-Type','application/json; charset=utf-8');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
  except (BrokenPipeError,ConnectionResetError):
   self.close_connection=True

if __name__=='__main__':
 import argparse
 parser=argparse.ArgumentParser();parser.add_argument('--snapshot',help='Download a public league snapshot');args=parser.parse_args()
 if args.snapshot:
  result=refresh(args.snapshot);(ROOT/'team-snapshot.json').write_text(json.dumps(result,ensure_ascii=False));print('Snapshot:',len(result['catalog']['players']),'players;',len(result['league']['teams']),'teams')
 else:
  port=int(os.getenv('PORT','8000'));print(f'Chaxini: http://localhost:{port}',flush=True);ThreadingHTTPServer(('0.0.0.0',port),Handler).serve_forever()
