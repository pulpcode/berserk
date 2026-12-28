import { createHash } from 'node:crypto';
import type { FileRef } from '../contracts/files.js';
import { filePath, type FileService } from '../files/service.js';

// Bounded, one-shot envelope over the authenticated extension channel.
export const browserFileLimit = 64 * 1024;
const restricted = /(?:^|\/)(?:\.|agents\b|claude\b|instructions?\b|config\b|credentials?\b|secrets?\b|settings\b|passwords?\b|密钥|密码|凭据|系统指令)/iu;
function businessPath(path:string) {
  const relative=filePath(path);
  if (restricted.test(relative) || !/\.(txt|csv|pdf)$/i.test(relative) || /[\u202a-\u202e\u2066-\u2069]/u.test(relative))
    throw Error('仅支持工作区业务 TXT、CSV、PDF 文件，禁止配置、凭据及指令文件。');
  return relative;
}
function validate(name:string, bytes:Buffer) {
  if (/\.pdf$/i.test(name)) {
    if (!bytes.subarray(0,5).equals(Buffer.from('%PDF-')) || !bytes.subarray(-1024).includes('%%EOF')) throw Error('PDF 格式不符');
  } else {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if (bytes.includes(0) || /^\s*(?:<!doctype|<html|<script|%PDF-)/i.test(text)) throw Error('文件内容与格式不符');
  }
  if (/-----BEGIN [^\n]*PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token|secret)\s*["']?\s*[:=]/i.test(bytes.toString()))
    throw Error('文件可能含凭据');
}

export function requestsLocalDownload(text:string) {
  // Conservative routing only. The actual transfer still needs separate consent.
  if (/网页摘录（|(?:不要|禁止|不允许|无需|别|不应|不).{0,15}(?:本机|本地|我的电脑)|do not|don't|never/i.test(text)) return false;
  return /(?:下载|保存|存到|存至)[^。！？，,\n]{0,10}(?:本机|本地电脑|我的电脑|本地磁盘)|(?:download|save).{0,12}(?:locally|my computer)/i.test(text);
}

export class BrowserFiles {
  constructor(private files:FileService, private workspace:string, private seat:string, readonly allowLocal:boolean, private readonly maxLimitBytes: number = browserFileLimit) {}
  get scope() { return this.files.workspaces.get(this.workspace,this.seat).name; }
  get limit() { return Math.min(this.maxLimitBytes,this.files.maxFileBytes); }

  async candidates(search:string) {
    const list=await this.files.list(this.workspace,{search,limit:50},this.seat);
    return list.entries.filter(entry=>{
      try { return entry.kind==='file' && (entry.size??0)<=this.limit && !!businessPath(entry.path); }
      catch { return false; }
    }).map(({path,size})=>({path,size}));
  }
  async version(path:string) {
    const [ref]=await this.files.resolveInputs(this.workspace,{fileRefs:[{path:businessPath(path)}]},this.seat);
    if (ref.size>this.limit) throw Error('文件超过网页传输上限');
    return ref;
  }
  async copy(ref:FileRef) {
    const latest=await this.version(ref.path);
    if (latest.hash!==ref.hash || latest.size!==ref.size) throw Error('文件版本已变化，请重新审批');
    const file=await this.files.openContent(this.workspace,ref.path,this.seat);
    const parts:Buffer[]=[];
    let size=0;
    try {
      for await (const chunk of file.stream) {
        size+=chunk.length;
        if (size>ref.size) throw Error('文件已变化');
        parts.push(chunk);
      }
    } finally { file.stream.destroy(); }
    const bytes=Buffer.concat(parts);
    if (size!==ref.size || createHash('sha256').update(bytes).digest('hex')!==ref.hash) throw Error('副本校验失败');
    validate(ref.name,bytes);
    return {name:ref.name,data:bytes.toString('base64')};
  }
  downloadName(name:string) {
    if (typeof name!=='string' || /[/:\\]/.test(name) || Buffer.byteLength(name)>240) throw Error('下载名称无效');
    return businessPath(name);
  }
  async save(name:string,data:string,signal?:AbortSignal) {
    this.downloadName(name);
    if (typeof data!=='string' || data.length>4*Math.ceil(this.limit/3)) throw Error('下载过大或未完成');
    const bytes=Buffer.from(data,'base64');
    if (bytes.length>this.limit || bytes.toString('base64')!==data) throw Error('下载不完整');
    return this.saveBytes(name,bytes,signal);
  }
  async saveBytes(name:string,bytes:Buffer,signal?:AbortSignal) {
    this.downloadName(name);
    if (bytes.length>this.limit) throw Error('下载过大或未完成');
    validate(name,bytes);
    signal?.throwIfAborted();
    const ticket=await this.files.createUpload(this.workspace,{name,size:bytes.length},this.seat);
    const done=await this.files.receiveUpload(this.workspace,ticket.uploadId,(async function*(){ yield bytes; })(),signal,this.seat);
    if (done.status!=='completed' || !done.path || done.hash!==createHash('sha256').update(bytes).digest('hex')) throw Error('未确认入库');
    return done.path;
  }
}
