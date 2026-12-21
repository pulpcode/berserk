import { isMapPopout } from './situation/popout-protocol';
import { LoadingIndicator } from './LoadingIndicator';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, CircleAlert, Eye, EyeOff, Info, Lock, UserRound } from 'lucide-react';
import type { AccountIdentity, AuthSession } from '../contracts/access';
import { isBusinessIdentity } from '../contracts/access';
import type { AppInfo } from '../contracts/index';
import { api, ApiContext, createApiClient } from './api';

export interface TestSeat { id: string; name: string }
export interface SeatView { identityKey: string; intelOnly?: boolean; identity?: AccountIdentity; logout?: () => void; logoutError?: string; active: boolean; seatId?: string; seats: TestSeat[]; switchSeat: (id: string) => void }

function Connecting({ error, retry }: { error: string; retry: () => void }) {
  return <main className="bootstrap-message">
    {error ? <><p role="alert">{error}</p><button onClick={retry}>重新连接</button></> :
      <LoadingIndicator label="正在连接工作台…" />}
  </main>;
}

/** Keep visited seats mounted: their streams, next-message drafts and late replies keep their owner. */
function TestSeats({ children }: { children: (view: SeatView) => ReactNode }) {
  const [info, setInfo] = useState<AppInfo>();
  const [selected, setSelected] = useState('');
  const [visited, setVisited] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    api<AppInfo>('/api/info').then(value => {
      if (!current) return;
      let saved = ''; try { saved = sessionStorage.getItem('axon.test-seat') || ''; } catch { /* In-memory selector remains usable. */ }
      if (isMapPopout()) {
        const requested = new URLSearchParams(location.search).get('seatId');
        if (requested && !value.testSeats?.some(item => item.id === requested)) {
          setError('地图对应的测试席位已不可用，请从主工作区重新打开。');
          return;
        }
        if (requested) {
          saved = requested;
          try { sessionStorage.setItem('axon.test-seat', requested); } catch { /* Use this seat in memory. */ }
        }
      }
      const seat = value.testSeats?.find(item => item.id === saved)?.id || value.defaultSeatId || value.testSeats?.[0]?.id || '';
      setInfo(value); setSelected(seat); setVisited([seat]); setError('');
    }).catch((reason: unknown) => { if (current) setError(reason instanceof Error ? reason.message : '无法读取服务信息。'); });
    return () => { current = false; };
  }, [reload]);
  const clients = useMemo(() => new Map((info?.testSeats || [{ id: '', name: '' }]).map(seat => [seat.id, createApiClient(seat.id || undefined)])), [info]);
  if (!info) return <Connecting error={error} retry={() => { setError(''); setReload(value => value + 1); }} />;
  const switchSeat = (id: string) => {
    if (!clients.has(id)) return;
    setSelected(id); setVisited(previous => previous.includes(id) ? previous : [...previous, id]);
    try { sessionStorage.setItem('axon.test-seat', id); } catch { /* Keep selection in memory. */ }
  };
  return visited.map(id => <div key={id} hidden={selected !== id} inert={selected !== id || undefined} data-seat={id || 'single'}><ApiContext.Provider value={clients.get(id)!}>{children({ identityKey: `test:${id}`, intelOnly: info.intelOnly, active: selected === id, seatId: id || undefined, seats: info.testSeats || [], switchSeat })}</ApiContext.Provider></div>);
}


function clearPrivateState() {
  try { for (const key of Object.keys(sessionStorage)) if (key.startsWith('berserk.') || key.startsWith('axon.')) sessionStorage.removeItem(key); } catch { /* unavailable storage */ }
}
export function Seats({children}:{children:(view:SeatView)=>ReactNode}) {
  const [state,setState]=useState<AuthSession>(); const [error,setError]=useState('');
  const [reload,setReload]=useState(0); const [busy,setBusy]=useState(false);
  const [loginChoice,setLoginChoice]=useState(''); const [password,setPassword]=useState(''); const [show,setShow]=useState(false);
  const [channel]=useState(()=>typeof BroadcastChannel==='undefined' ? undefined : new BroadcastChannel('axon-login'));
  useEffect(()=>{
    let current=true;
    api<AuthSession>('/api/auth/session').then(value=>{if(current){setState(value);setError('');}}).catch(()=>{if(current)setError('连接失败，请重试。');});
    return ()=>{current=false;};
  },[reload]);
  useEffect(()=>{
    if(!channel)return;
    const changed=()=>{clearPrivateState();setState(undefined);setPassword('');setReload(x=>x+1);};
    channel.addEventListener('message',changed);
    return ()=>channel.removeEventListener('message',changed);
  },[channel]);
  const client=useMemo(()=>state?.identity ? createApiClient(state.identity.seatId,state,()=>{clearPrivateState();setState(undefined);setPassword('');setReload(x=>x+1);}) : undefined,[state]);
  const loginUsers=state?.loginUsers ?? [];
  const selectedUser=loginUsers.find(user=>`account:${user.id}`===loginChoice);
  const selectedSeat=state?.loginSeats?.find(seat=>seat.id===loginChoice);
  const hasChoices=Boolean(state?.loginSeats?.length || loginUsers.length);
  useEffect(()=>()=>client?.dispose(),[client]);
  useEffect(()=>{
    if(!state?.identity)return;
    const path=isBusinessIdentity(state.identity) ? '/api/info' : '/api/admin/access';
    const verify=()=>{void client!.api(path).catch(()=>{});};
    window.addEventListener('focus',verify); return ()=>window.removeEventListener('focus',verify);
  },[client,state?.identity]);
  async function login() {
    if(!state?.csrf || busy || (!selectedSeat && !selectedUser))return;
    const selector=selectedUser ? {accountId:selectedUser.id} : {seatId:selectedSeat!.id};
    setBusy(true);setError('');
    try {
      // Another tab can replace the anonymous cookie while this form is open.
      // Read the CSRF token paired with the current cookie for this explicit submit.
      const current=await api<AuthSession>('/api/auth/session');
      if(!current.csrf)throw new Error('无法读取登录凭证，请重试。');
      const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json','x-csrf-token':current.csrf},body:JSON.stringify({...selector,password})});
      const body=await response.json(); if(!response.ok)throw new Error(body.error?.message || '登录未完成。');
      const signedIn=body as AuthSession;
      const directorPath=!signedIn.intelOnly && (location.pathname==='/director' || signedIn.identity?.controlScenarios===true);
      clearPrivateState();setPassword('');setState(signedIn);channel?.postMessage('changed');
      if (location.pathname !== '/browser-companion') history.replaceState(null,'',signedIn.identity && !isBusinessIdentity(signedIn.identity) ? '/capabilities' : directorPath?'/director':'/');
    } catch(error){setError(error instanceof Error ? error.message : '连接失败，请重试。');} finally{setBusy(false);}
  }
  async function logout() {
    if(location.pathname !== '/browser-companion' && !window.confirm(state?.identity && !isBusinessIdentity(state.identity) ? '退出登录？尚未保存的配置修改会清除，已保存的内容不受影响。' : '退出登录？本页尚未发送的文字和附件引用会清除，已保存的内容不受影响。'))return;
    try {const anonymous=await client!.api<AuthSession>('/api/auth/logout',{});client!.dispose();clearPrivateState();setPassword('');setState(anonymous);channel?.postMessage('changed');}
    catch(error){setError(error instanceof Error ? error.message : '退出失败，请重试。');}
  }
  if (!state) return <Connecting error={error} retry={() => { setError(''); setReload(value => value + 1); }} />;
  if(state.mode==='test')return <TestSeats>{children}</TestSeats>;
  if(state.identity && client)return <ApiContext.Provider key={state.viewId} value={client}>{children({identityKey:state.viewId || `login:${state.identity.userId}:${state.identity.seatId}`,active:true,intelOnly:state.intelOnly,identity:state.identity,seatId:state.identity.seatId,seats:state.seats || [],switchSeat:()=>{},logout:()=>void logout(),logoutError:error})}</ApiContext.Provider>;
  return <main className="login-page">
    <svg className="login-backdrop" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1">
        <circle cx="720" cy="450" r="290" opacity="0.06" />
        <circle cx="720" cy="450" r="430" opacity="0.045" strokeDasharray="4 8" />
        <circle cx="720" cy="450" r="590" opacity="0.035" />
        <path d="M -80 680 C 260 540, 440 240, 760 220 C 1060 200, 1220 380, 1520 260" opacity="0.06" />
        <path d="M -40 760 C 310 640, 520 340, 820 330 C 1100 320, 1270 500, 1520 410" opacity="0.04" />
      </g>
    </svg>
    <form className="login-card" onSubmit={e=>{e.preventDefault();void login();}} aria-busy={busy || undefined}>
      <header className="login-header">
        <img className="login-brand-mark" src="/brand/axon-app-icon.svg" width="52" height="52" alt=""/>
        <h1>登录 Axon</h1>
      </header>
      <div className="login-fields">
        <div className="login-field">
          <label htmlFor="login-seat">席位</label>
          <div className="login-control login-select">
            <UserRound className="login-field-icon" size={16} aria-hidden="true"/>
            <select id="login-seat" name="loginIdentity" autoComplete="username" data-empty={loginChoice ? undefined : 'true'} value={loginChoice} onChange={e=>{setLoginChoice(e.target.value);setPassword('');setShow(false);setError('');}} disabled={busy || !hasChoices} required>
              <option value="" disabled>{hasChoices?'请选择席位':'暂无可用席位'}</option>
              {state?.loginSeats?.map(seat=><option key={seat.id} value={seat.id}>{seat.name}</option>)}
              {loginUsers.map(user => <option key={`account:${user.id}`} value={`account:${user.id}`}>
                {loginUsers.length === 1 ? '管理员席' : user.name}
              </option>)}
            </select>
            <ChevronDown className="login-select-chevron" size={16} aria-hidden="true"/>
          </div>
          {!hasChoices && <p role="status" className="login-notice"><Info size={15} aria-hidden="true"/><span>暂无可用席位，请联系管理员。</span></p>}
        </div>
        <div className="login-field">
          <label htmlFor="login-password">密码</label>
          <div className="login-control login-password">
            <Lock className="login-field-icon" size={16} aria-hidden="true"/>
            <input id="login-password" name="password" type={show?'text':'password'} autoComplete="current-password" placeholder="请输入密码" aria-invalid={error ? 'true' : undefined} aria-describedby={error ? 'login-error' : undefined} value={password} onChange={e=>setPassword(e.target.value)} maxLength={256} disabled={busy} required/>
            <button type="button" className="icon-button login-visibility-toggle" aria-label={show?'隐藏密码':'显示密码'} title={show?'隐藏密码':'显示密码'} aria-controls="login-password" disabled={busy} onClick={()=>setShow(value=>!value)}>{show?<EyeOff size={17} aria-hidden="true"/>:<Eye size={17} aria-hidden="true"/>}</button>
          </div>
        </div>
      </div>
      {error && <p id="login-error" role="alert" className="resource-error login-error"><CircleAlert size={16} aria-hidden="true"/><span>{error}</span></p>}
      <button className="primary-action login-submit" disabled={busy || (!selectedSeat && !selectedUser) || !password} type="submit">{busy?<><span className="login-submit-spinner" aria-hidden="true"/>正在登录…</>:'登录'}</button>
    </form>
  </main>;
}
