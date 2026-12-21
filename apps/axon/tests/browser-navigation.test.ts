import { expect, it, vi } from 'vitest';
// @ts-expect-error The MV3 worker loads this JS module directly.
import { pathGuard } from '../extension/navigation.js';

const site = 'https://lab.test';
const start = site + '/query';
const end = site + '/result';
function setup() {
  const stop = vi.fn();
  const guard = pathGuard(site,'main',stop);
  const request = (url:string, extra:Record<string,unknown>={})=>guard.event('Network.requestWillBeSent',{
    type:'Document',frameId:'main',requestId:'r',loaderId:'l',request:{url,method:'GET'},...extra,
  });
  const commit = (url:string,loaderId='l')=>guard.event('Page.frameNavigated',{frame:{id:'main',loaderId,url}});
  const within = (url:string)=>guard.event('Page.navigatedWithinDocument',{frameId:'main',url});
  return {guard,stop,request,commit,within};
}

it('requires the whole chain and consumes the expected path once',()=>{
  const {guard,request,commit,stop}=setup();
  guard.begin(start);
  request(start);
  request(end,{redirectResponse:{url:start}});
  expect(guard.destination).toBeUndefined();
  commit(end);
  expect(guard.destination).toBe(end);
  expect(stop).not.toHaveBeenCalled();
  guard.finish();
  request(start);
  expect(stop).toHaveBeenCalledOnce();
});

it('allows an exact same-document destination and rejects a second route change',()=>{
  const {guard,within,stop}=setup();
  guard.begin(start);
  within(start);
  expect(guard.destination).toBe(start);
  within(end);
  expect(stop).toHaveBeenCalledOnce();
  expect(guard.active).toBe(false);
});

it.each(['foreign','competition','missing','post','loader','cancel','gap','other route','duplicate'])(
  'invalidates the entire path on %s',kind=>{
    const {guard,stop,request,commit,within}=setup();
    guard.begin(start);
    if(kind==='missing') commit(start);
    else if(kind==='other route') within(end);
    else if(kind==='post') request(start,{request:{method:'POST',url:start}});
    else {
      request(start);
      if(kind==='foreign') request(site+':444/path',{redirectResponse:{url:start}});
      if(kind==='competition') request(end,{requestId:'other'});
      if(kind==='loader') commit(start,'other');
      if(kind==='cancel') guard.event('Network.loadingFailed',{requestId:'r'});
      if(kind==='gap') request(end,{redirectResponse:{url:end}});
      if(kind==='duplicate') {commit(start);commit(start);}
    }
    expect(stop).toHaveBeenCalledOnce();
    expect(guard.destination).toBeUndefined();
    expect(guard.active).toBe(false);
  });

it('ignores child documents and rejects unapproved origins before arming',()=>{
  const {guard,stop,request}=setup();
  request('https://other.test/',{frameId:'child'});
  expect(stop).not.toHaveBeenCalled();
  for(const url of ['http://lab.test','https://other.lab.test','https://user@lab.test','blob:https://lab.test/id']) {
    expect(()=>guard.begin(url)).toThrow();
  }
  expect(guard.active).toBe(false);
});

it('allows a prevented link to stay in place but stops a late navigation',()=>{
  const {guard,request,stop}=setup();
  guard.begin(start);
  guard.prevented();
  expect(guard.active).toBe(false);
  expect(stop).not.toHaveBeenCalled();
  request(start);
  expect(stop).toHaveBeenCalledOnce();
});

it.each(['requested','network','spa'])('never drops %s evidence when the click was prevented',kind=>{
  const {guard,request,commit,within,stop}=setup();
  guard.begin(start);
  if(kind==='requested') guard.event('Page.frameRequestedNavigation',{frameId:'main',url:start});
  if(kind==='network') request(start);
  if(kind==='spa') within(start);
  guard.prevented();
  expect(guard.active).toBe(true);
  if(kind==='requested') request(start);
  if(kind!=='spa') commit(start);
  expect(guard.destination).toBe(start);
  expect(stop).not.toHaveBeenCalled();
});
