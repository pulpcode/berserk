"""Run with python3 navigation-score.py navigation-events.json."""
import sys,json
from collections import defaultdict
a=json.load(open(sys.argv[1]))
def events(r,kind):
 return [e for e in r['events'] if e['kind']==kind]
def url(e):return e.get('url')
def main(r):return [e for e in events(r,'request') if e['main']]
def shape(r):
 return [[e['kind'],url(e),e.get('gesture'),e.get('initiator'),e.get('reason'),e.get('type'),e.get('flags')] for e in r['events'] if e['kind'] in ['request','intent','onCommitted','commit','puppet']]
out={}
for extra in [False,True]:
 rows=[r for r in a['rows'] if r['extra']==extra]
 assert len(rows)==80 and len(set((r['name'],r['round']) for r in rows))==80
 scores=defaultdict(list)
 for r in rows:
  n=r['name']
  def add(key,value):scores[key].append(bool(value))
  add('reached',not r.get('error'))
  q=main(r)
  server=r['requests']
  truth=list(map(url,server))
  if n in ['same','cross','post','host','client','meta','direct','manual','typedProxy','script','race','sameDest']:
   same=[(url(e),e['method']) for e in q]==[(url(e),e['method']) for e in server]
   add('network',same and len(q)>0)
   if n in ['same','cross','post','host']:
    add('http',same and len(q)>=3 and len(set(e['requestId'] for e in q))==1 and [e.get('redirect') for e in q[1:]]==truth[:-1] and [e.get('status') for e in q[1:]]==dict(same=[302,307],cross=[301,303,308],post=[307,303,308],host=[302,303,308])[n])
    res=events(r,'response')
    add('pp',res and res[-1]['chain']+[url(res[-1])]==truth)
    if extra:add('flag',any('server_redirect' in e.get('flags',[]) for e in events(r,'onCommitted')))
    if n!='same':
     add('tabSeesForeign',any(url(e)==truth[1] for e in events(r,'tab')))
     if extra:add('webSeesForeign',any(url(e)==truth[1] for e in r['events'] if e['kind'].startswith('on')))
    if n=='post':add('postSent',[e['method'] for e in server]==['POST','POST','GET','GET'])
   if n in ['client','meta']:
    add('client',len(q)==2 and len(set(e['requestId'] for e in q))==2 and list(map(url,events(r,'commit')))==truth)
    add('clientFinalChainEmpty',not events(r,'response')[-1]['chain'])
  if n in ['manual','sameDest']:
   agent=next(t for t in rows if t['round']==r['round'] and t['name']=='direct')
   add(n+'LikeAgent',shape(r)==shape(agent))
   add(n+'Clicks',r['clicks'].strip()==('go:true' if n=='manual' else 'go:true other:true'))
  if n=='race':add('competition',len(q)==2 and bool(events(r,'failed')) and r['final'].endswith('/manual'))
  if n in ['spa','hash','stateOnly']:
   add(n+'CDP',len(events(r,'within'))>=1)
   add(n+'Tabs',any(url(e) or e.get('status')=='loading' for e in events(r,'tab')))
   if extra:add(n+'Web',bool(events(r,'onReferenceFragmentUpdated' if n=='hash' else 'onHistoryStateUpdated')))
  if n=='iframe':add('childSeparated',not q and len(events(r,'request'))>=3)
  if n in ['lateAttach','idleSame']:
   add('recoveredPrevious',bool(q) and list(map(url,q))==truth)
   if extra:add('previousRedirectFlag',any('server_redirect' in e.get('flags',[]) for e in events(r,'onCommitted')))
  if n=='idleRoundTrip':add('tabIdle',any(url(e)==truth[0] for e in events(r,'tab')))
  if n=='back':add('history',r['final'].endswith('/start/back') and any(url(e)==r['final'] for e in events(r,'puppet')))
 out['webNavigation' if extra else 'base']={k:[sum(v),len(v)] for k,v in scores.items()}
print(json.dumps(out,indent=2))
