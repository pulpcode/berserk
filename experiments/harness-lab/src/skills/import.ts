import { crc32 } from 'node:zlib';
import { fromBufferPromise } from 'yauzl';
import type { SkillFileInput, SkillImportPreview } from '../contracts/skills.js';
import { RequestError } from '../contracts/errors.js';
import { packageContent, skillLimits, skillPath } from './package.js';
const rejected=(message:string)=>new RequestError('SKILL_IMPORT_INVALID',message);
/** Walk validated member metadata and inflate bytes only when requested by the caller. */
export async function visitZip(bytes: Buffer, visit: (path: string, size: number, read: () => Promise<Buffer>) => void | Promise<void>, signal?: AbortSignal) {
  if (bytes.length > skillLimits.archiveBytes) throw rejected('ZIP 超过大小限制。');
  const zip = await fromBufferPromise(bytes, { decodeStrings: true, validateEntrySizes: true, strictFileNames: true })
    .catch(() => { throw rejected('ZIP无法解析。'); });
  const paths = new Set<string>();
  let expanded = 0, fileCount = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      signal?.throwIfAborted();
      if (paths.size >= skillLimits.files * 4) throw rejected('ZIP目录项超限。');
      const directory = entry.fileName.endsWith('/');
      const path = skillPath(directory ? entry.fileName.slice(0, -1) : entry.fileName);
      const normalized = path.toLowerCase();
      if (paths.has(normalized)) throw rejected('ZIP含重复路径。');
      paths.add(normalized);
      const type = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (type !== 0 && type !== 0x8000 && !(type === 0x4000 && directory)) throw rejected('ZIP不允许链接或特殊文件。');
      if (entry.generalPurposeBitFlag & 1) throw rejected('不支持加密ZIP。');
      if (directory) continue;
      expanded += entry.uncompressedSize;
      if (++fileCount > skillLimits.files || entry.uncompressedSize > skillLimits.resourceBytes || expanded > skillLimits.expandedBytes)
        throw rejected('ZIP展开内容超过Axon平台限制。');
      await visit(path, entry.uncompressedSize, async () => {
        const stream = await zip.openReadStreamPromise(entry);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const data of stream) {
          signal?.throwIfAborted();
          size += data.length;
          if (size > entry.uncompressedSize) throw rejected('ZIP实际展开字节超限。');
          chunks.push(data);
        }
        const content = Buffer.concat(chunks);
        if (size !== entry.uncompressedSize || crc32(content) !== entry.crc32) throw rejected('ZIP文件校验和不匹配。');
        return content;
      });
    }
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof RequestError) throw rejected(error.message);
    throw rejected('ZIP损坏或解压失败。');
  } finally {
    zip.close();
  }
}
export async function previewSkillImport(name:string,bytes:Buffer):Promise<SkillImportPreview> {
  if(!name||name.length>240||bytes.length>skillLimits.archiveBytes)throw rejected('上传超过Axon平台限制。');
  let files:SkillFileInput[];let wrapper:string|undefined;const warnings:string[]=[];
  if(/\.zip$/i.test(name)){
    files=[];
    await visitZip(bytes, async (path, _size, read) => { files.push({ path, contentBase64: (await read()).toString('base64') }); });
    const roots=files.filter(f=>/(^|\/)SKILL\.md$/.test(f.path));
    if(roots.length!==1)throw rejected('ZIP须只包含一个技能根，请拆分技能后上传。');
    const segments=roots[0].path.split('/');
    if(segments.length>2)throw rejected('ZIP包装层级过深，请保留根目录或单层包装。');
    if(segments.length===2){wrapper=segments[0];if(files.some(f=>!f.path.startsWith(wrapper+'/')))throw rejected('ZIP含技能根以外的文件。');files=files.map(f=>({...f,path:f.path.slice(wrapper!.length+1)}));}
  }else if(/\.md$/i.test(name)){
    files=[{path:'SKILL.md',contentBase64:bytes.toString('base64')}];if(name!=='SKILL.md')warnings.push('此Markdown上传适配将文件保存为SKILL.md，正文不变。');
  }else throw rejected('只支持单个Markdown或单技能ZIP上传。');
  const parsed=packageContent(files);
  if(wrapper&&parsed.content.name&&wrapper!==parsed.content.name)parsed.validation.issues.push({code:'ROOT_NAME_MISMATCH',severity:'error',path:'SKILL.md',message:'ZIP技能目录名与name不一致，请修正后重新打包。'});
  parsed.validation.valid=!parsed.validation.issues.some(i=>i.severity==='error');
  return{files,packageDigest:parsed.packageDigest,name:parsed.content.name,description:parsed.content.description,validation:parsed.validation,wrapper,warnings};
}
