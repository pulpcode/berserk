import { useCallback, useEffect, useState } from 'react';
import { Download, FolderOpen, Puzzle, RefreshCw } from 'lucide-react';
import { useApi } from './api';
import { randomUUID } from './random-uuid';
import './browser-install.css';

type Connection = { version?: string; capabilities?: { snapshot?: boolean; act?: boolean }; status:string };
export type ExtensionPackage = { version:string; path:string };
export type ExtensionPackageState = { pkg?: ExtensionPackage; error?: string };

export async function fetchExtensionPackage(request: typeof fetch, signal: AbortSignal): Promise<ExtensionPackageState> {
  try {
    const response = await request('/api/extensions/chrome/version', { signal });
    if (response.status === 404) return {};
    const data = await response.json().catch(() => null) as (Partial<ExtensionPackage> & { error?: { message?: string } }) | null;
    if (!response.ok) {
      return { error: data?.error?.message || `暂时无法获取扩展安装包（${response.status}）。` };
    }
    if (typeof data?.version === 'string' && /^\d+(\.\d+){1,3}$/.test(data.version) && data.path === '/api/extensions/chrome/axon-' + data.version + '.zip') {
      return { pkg: { version: data.version, path: data.path } };
    }
    return { error: '扩展版本信息格式异常，请稍后重试。' };
  } catch (error) {
    if (signal.aborted) return {};
    return { error: error instanceof Error && error.message ? error.message : '暂时无法获取扩展安装包，请稍后重试。' };
  }
}

export function BrowserInstall({ select }: { select?:()=>void }) {
  const { headers, request } = useApi();
  const viewId = headers['x-axon-view'];
  const [pkg,setPackage] = useState<ExtensionPackage>();
  const [pkgError,setPkgError] = useState<string>();
  const [reply,setReply] = useState<Connection>();
  const [attempt,retry] = useState(0);
  const [copy,setCopy] = useState('');
  const detect = useCallback(()=>{
    setReply(undefined);
    retry(n=>n+1);
  },[]);
  useEffect(()=>{
    const visible = () => { if (!document.hidden) detect(); };
    window.addEventListener('focus',detect);
    document.addEventListener('visibilitychange',visible);
    return ()=>{
      window.removeEventListener('focus',detect);
      document.removeEventListener('visibilitychange',visible);
    };
  },[detect]);
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    void fetchExtensionPackage(request, signal).then(next => {
      if (signal.aborted) return;
      setPackage(next.pkg);
      setPkgError(next.error);
    });
    const id = randomUUID();
    const timer = window.setTimeout(()=>setReply({status:'unavailable'}),2500);
    window.addEventListener('message',event=>{
      if (event.source!==window || event.origin!==location.origin || event.data?.id!==id || event.data.type!=='axon-browser-response') return;
      clearTimeout(timer);
      setReply(event.data);
    },{signal});
    window.postMessage({type:'axon-browser-request',action:'ping',id,viewId,sessionId:''},location.origin);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[attempt,request,viewId]);
  const connected=reply?.status==='ok';
  const outdated=connected && pkg && reply.version!==pkg.version;
  const limited=connected && (!reply.capabilities?.snapshot || !reply.capabilities.act);
  return <section className="settings-content browser-install">
    <h3>Axon 浏览器扩展</h3>
    <div role="status"><Puzzle size={17}/>{!reply?'检测中…':!connected?'未连接，请检查扩展是否启用':outdated?'版本不匹配，请更新':limited?'已连接，操作能力受限':'已连接'}
      {connected && typeof reply.version==='string' && <small>v{reply.version}</small>}</div>
    {connected && !outdated && select && <button type="button" onClick={select}>选择网页</button>}
    <ol>
      <li><FolderOpen size={18}/><div>下载并解压到固定目录，保留文件夹。
        {pkg?<a download href={pkg.path}><Download size={15}/>下载内网 ZIP · v{pkg.version}</a>:<p role={pkgError?'alert':undefined}>{pkgError || '如无下载链接，请联系管理员检查工作台访问地址。'}</p>}</div></li>
      <li><Puzzle size={18}/><div>在 Chrome 地址栏打开 <code>chrome://extensions</code>
        {typeof navigator.clipboard?.writeText === "function" && <button type="button" onClick={()=>void navigator.clipboard.writeText('chrome://extensions').then(()=>setCopy('已复制'),()=>setCopy('请手动复制'))}>{copy||'复制地址'}</button>}
        <p>开启「开发者模式」，点击「加载已解压的扩展程序」，选择含 manifest.json 的目录。若策略禁止，请联系管理员。</p></div></li>
      <li><RefreshCw size={18}/><div>更新时覆盖原目录，在扩展卡片上点「重新加载」。返回此页检测，必要时刷新工作台。</div></li>
    </ol>
    <p>安装不会自动读取网页。授权后，网页内容可能发送给模型并存入会话。观察或操作时 Chrome 会显示调试提示，可随时停止或撤销操作许可。站点权限可在扩展管理页收回。</p>
    <footer><button type="button" onClick={detect}>重新检测</button><button type="button" onClick={()=>location.reload()}>刷新工作台</button></footer>
  </section>;
}
