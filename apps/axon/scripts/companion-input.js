// Fixed operations only. Resolve the retained node in Puppeteer's isolated world.
// Raw current values and form context stay inside the driver.
export function inputDriver(page, signal, options = {}) {
  const allowSameOriginNewTab = options.allowSameOriginNewTab === true;
  const world = page.mainFrame().isolatedRealm();
  async function handle(key) {
    signal.throwIfAborted();
    return key ? world.adoptBackendNode(key) : world.evaluateHandle(() => document.scrollingElement);
  }

  async function inspect(key, command, report) {
    const el = await handle(key);
    try {
      const outcome = await el.evaluate((node, {kind,value,key:press,allowSameOriginNewTab:allowBlank}) => {
        const form = node.form || node.closest('form');
        const dialog = node.closest('dialog,[role=dialog],[role=alertdialog]');
        const region = dialog || form || node.closest('[role=group],fieldset,tr,li');
        const type = node.getAttribute('role') || node.type;
        const submits = Boolean(form && (node.type === 'submit' || kind === 'press' && press === 'Enter'));
        const password = form?.querySelector('input[type=password]');
        // Only a user-facing caption can justify automatic approval. Keep all
        // signals for risk checks, including conflicting metadata and button values.
        const aria = node.getAttribute('aria-label')?.trim();
        const visible = node.matches('input[type=button],input[type=submit],input[type=reset]') ? node.value.trim()
          : node.matches('select') || node.isContentEditable || kind === 'scroll' ? '' : node.innerText?.trim();
        const associated = node.labels?.[0]?.innerText?.trim();
        const caption = visible || associated || aria || '';
        const label = [visible,associated,aria,node.placeholder,node.name,node.id].filter(Boolean).join(' ').slice(0,512);
        const surrounding = (region?.innerText || '').slice(0,1024);
        const formLabel = [form?.name,form?.id,form?.getAttribute('aria-label'),form?.querySelector('legend,h1,h2,h3')?.innerText].join(' ');
        const context = [label, formLabel, dialog || !form || submits ? surrounding : '', node.autocomplete, form?.action, node.formAction].join(' ');
        const upload=node.matches('input[type=file]');
        const download=node.matches('a[download]');
        if ((kind==='upload')!==upload || (kind==='download')!==download) return;
        if (!download && /下载|导出|download|export|上传|upload/i.test(label) && !upload) return;
        if (form && (submits || upload) && (new URL(node.getAttribute('formaction') || form.action,document.baseURI).origin!==location.origin ||
            /下载|导出|download|export/i.test(formLabel))) return;
        if (upload && (node.webkitdirectory || node.multiple || node.files.length)) return;
        if (download && (!/^[^/\\:]+\.(txt|csv|pdf)$/i.test(node.download) ||
            !/^https?:$/.test(node.protocol) || node.username || node.password || node.hasAttribute('onclick'))) return;
        if (!node.isConnected || node.matches(':disabled,[readonly],input[type=password],[autocomplete*="password" i],[autocomplete*="one-time-code" i],[autocomplete*="cc-" i]') ||
            node.closest('[inert],[aria-disabled=true]') || (password && (submits || Array.from(form.querySelectorAll('input[type=password]')).some(p => p.value) || form.querySelector('[autocomplete=username],[autocomplete=current-password]'))) ||
            /password|passcode|one.time|otp|login|sign.in|oauth|authorize|payment|cvv|密码|登录|验证码|支付|付款|转账|账户安全|第三方授权|密钥|银行卡/i.test(context)) return;
        const link = node.closest('a[href]');
        const target = link?.getAttribute('target') ?? document.querySelector('base[target]')?.target;
        const isBlankTarget = Boolean(target && target.toLowerCase() !== '_self');
        if (link) {
          if (!/^https?:$/.test(link.protocol) || link.username || link.password) return { blockedReason: 'protected_link' };
          if (link.origin !== location.origin) return { blockedReason: 'cross_origin_link' };
          if (isBlankTarget && !allowBlank) return { blockedReason: 'new_tab_link' };
        }
        if (node.matches('option') || node.closest('select') && !node.matches('select')) return;
        const toggle = ['checkbox','radio','switch'].includes(type);
        let desired = value;
        let mode = kind;
        if (kind === 'set') {
          if (toggle) {
            if (typeof value !== 'boolean' || (type === 'radio' && !value) ||
                !(node instanceof HTMLInputElement) && !['true','false'].includes(node.getAttribute('aria-checked'))) return;
            mode = 'toggle';
          } else if (node.matches('select:not([multiple])') && typeof value === 'string') {
            const matches = Array.from(node.options).filter(o => o.value === value || o.label.trim() === value);
            if (matches.length !== 1 || matches[0].matches(':disabled') ||
                Array.from(node.options).filter(o => o.value === matches[0].value).length !== 1) return;
            desired = matches[0].value;
            mode = 'select';
          } else if (node.matches('input[type=number]') && typeof value === 'string') {
            // Reject invalid or lossy values without mutating the live field.
            const copy = node.cloneNode();
            copy.value = value;
            if (copy.value !== value || !copy.validity.valid) return;
            mode = 'text';
          } else if (typeof value === 'string' && (node.isContentEditable ||
              node.matches('textarea,input:not([type]),input[type=text],input[type=search]'))) mode = 'text';
          else return;
        } else if (toggle && (kind === 'click' || kind === 'press' && press === 'Space')) return;
        if (kind === 'scroll' && node.scrollHeight <= node.clientHeight) return;
        const state = mode === 'toggle' ? (node.indeterminate ? null : node.checked ?? (node.getAttribute('aria-checked') === 'true'))
          : node.isContentEditable ? node.innerText : node.value;
        const submit = submits ||
          /提交|发送|保存|删除|发布|审批|自动保存|submit|send|save|delete|publish|approve/i.test(label + ' ' + (dialog?.innerText || (!form ? surrounding : ''))) || /自动保存|autosave/i.test(surrounding);
        const search = node.closest('[role=search]');
        const filter = search && !form && !dialog && mode === 'select' &&
          /日期|时次|筛选|\b(?:date|filter)\b/i.test(caption) && search.querySelector('button[type=button]') &&
          !/保存|提交|删除|发送|发布|save|submit|delete/i.test(search.innerText);
        const routine = filter || kind === 'scroll' || kind === 'hover' ||
          !dialog && !form && (kind === 'click' && /查询|筛选|翻页|下一页|上一页|菜单|详情|\b(?:query|search|next page|previous page|date picker)\b/i.test(caption)
          || kind === 'press' && ['Tab','ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(press));
        const risk = upload || download ? 'uncertain' : submit ? 'commit' : routine ? 'routine' : 'uncertain';
        // Private IDs in Puppeteer's isolated realm also distinguish two files
        // with identical names. Never forward field values or IDs to Pi.
        const fileIds = globalThis.__axonFiles ??= new WeakMap();
        const fields = Array.from(form?.elements || search?.querySelectorAll('input,select,textarea') || []).filter(f=>f.type !== 'password')
          .map(f=>[f.name,f.type,f.value,f.checked,f.disabled,Array.from(f.files || [], file=>{
            if (!fileIds.has(file)) fileIds.set(file,crypto.randomUUID());
            return fileIds.get(file);
          })]);
        const prior = JSON.stringify([location.href,link?.href,form?.action,form?.method,context,caption.slice(0,512),fields,state,desired,type,node.outerHTML.slice(0,1024),
          document.activeElement?.id,node.scrollTop,risk]);
        const destination = link && mode === 'click' && risk === 'routine' && !link.hasAttribute('download') &&
          link.href !== location.href ? link.href : undefined;
        return {
          prior,desired,mode,risk,destination,
          sameOriginBlankTarget: Boolean(link && isBlankTarget && allowBlank),
          name:download?node.download:undefined,href:download?node.href:undefined,met:kind === 'set' && state === desired,
        };
      }, { ...command, allowSameOriginNewTab });
      if (outcome && 'blockedReason' in outcome) {
        report?.(outcome.blockedReason);
        return undefined;
      }
      return outcome;
    } finally { await el.dispose(); }
  }

  async function dispatch(key, command, plan, guard, upload, navigation, scrolled) {
    const el = await handle(key);
    try {
      await guard();
      const verified = await inspect(key,command);
      if (!verified || verified.prior !== plan.prior) return {stale:true};
      if (scrolled && !await el.isIntersectingViewport()) return {stale:true};
      signal.throwIfAborted();
      if (plan.mode === 'upload') {
        if (!upload || upload.data.length>4*Math.ceil(command.limit/3)) throw Error();
        return await el.evaluate((node,file)=>{
          if (!node.isConnected || !node.matches('input[type=file]:enabled') || node.files.length) return {stale:true};
          const bytes=Uint8Array.from(atob(file.data), c=>c.charCodeAt(0));
          const transfer=new DataTransfer();
          const type=/\.pdf$/i.test(file.name)?'application/pdf':/\.csv$/i.test(file.name)?'text/csv':'text/plain';
          transfer.items.add(new File([bytes],file.name,{type}));
          node.files=transfer.files;
          const selected=node.files[0]?.name===file.name && node.files[0]?.size===bytes.length;
          if (!selected) throw Error();
          node.dispatchEvent(new Event('input',{bubbles:true}));
          node.dispatchEvent(new Event('change',{bubbles:true}));
          return {selected};
        },upload);
      }
      if (plan.mode === 'download') {
        const data=await el.evaluate(async(node,{href,limit,name})=>{
          if (!node.isConnected || node.href!==href || node.origin!==location.origin || node.download!==name) throw Error();
          const r=await fetch(href,{credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)});
          if (r.status!==200 || !r.body || Number(r.headers.get('content-length'))>limit) throw Error();
          const reader=r.body.getReader();
          let raw='';
          while (true) {
            const {value,done}=await reader.read();
            if (done) break;
            if (raw.length+value.length>limit) {await reader.cancel();throw Error();}
            for(let i=0;i<value.length;i+=4096) raw+=String.fromCharCode(...value.subarray(i,i+4096));
          }
          if (/\.pdf$/i.test(name)) {
            if (!raw.startsWith('%PDF-') || !raw.slice(-1024).includes('%%EOF')) throw Error();
          } else {
            new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));
            if (raw.includes(String.fromCharCode(0)) || /^\s*(?:<!doctype|<html|<script|%PDF-)/i.test(raw)) throw Error();
          }
          return btoa(raw);
        },{href:plan.href,name:plan.name,limit:command.limit});
        return {data};
      }
      if (verified.destination !== plan.destination) return {stale:true};
      let restoreTarget;
      if (plan.sameOriginBlankTarget && (plan.mode === 'click' || plan.mode === 'toggle')) {
        restoreTarget = await el.evaluateHandle(node => {
          const link = node.closest('a[href]');
          if (!link) return () => {};
          const hadTarget = link.hasAttribute('target');
          const prevTarget = link.getAttribute('target');
          link.setAttribute('target', '_self');
          return () => {
            if (!link.isConnected) return;
            if (hadTarget && prevTarget !== null) link.setAttribute('target', prevTarget);
            else link.removeAttribute('target');
          };
        });
      }
      try {
        if (verified.destination && navigation) {
          // Inspect only this trusted click in Puppeteer's isolated realm. A lost
          // context during a real navigation is not evidence of cancellation.
          const probe = await el.evaluateHandle(node => {
            let event;
            const capture = e => { if (e.isTrusted) event = e; };
            node.addEventListener('click',capture,true);
            return () => {
              node.removeEventListener('click',capture,true);
              return event?.defaultPrevented === true;
            };
          });
          try {
            signal.throwIfAborted();
            navigation.begin(verified.destination);
            await el.click();
          } finally {
            const prevented = await probe.evaluate(read => read()).catch(()=>false);
            await probe.dispose();
            if (prevented) navigation.prevented();
          }
          return;
        }
        if (plan.mode === 'toggle' || plan.mode === 'click') await el.click();
        else if (plan.mode === 'select') await el.select(plan.desired);
        else if (plan.mode === 'press') await el.press(command.key);
        else if (plan.mode === 'hover') await el.hover();
        else if (plan.mode === 'scroll') {
          const position = await el.evaluate((node,dir) => {
            const before = node.scrollTop;
            node.scrollBy({top: Math.round(node.clientHeight * .8) * (dir === 'up' ? -1 : 1),behavior:'instant'});
            const top = node.scrollTop;
            return {before,top,atStart:top <= 1,atEnd:top + node.clientHeight >= node.scrollHeight - 1};
          },command.direction);
          return position;
        } else if (plan.mode === 'text') {
          await el.focus();
          await el.evaluate(node => {
            if (!node.matches(':focus')) throw Error();
            if (node.isContentEditable) {
              const range = document.createRange();
              range.selectNodeContents(node);
              const selection = getSelection();
              selection.removeAllRanges();
              selection.addRange(range);
            } else node.select();
          });
          signal.throwIfAborted();
          if (plan.desired) await page.keyboard.sendCharacter(plan.desired);
          else await page.keyboard.press('Backspace');
        } else throw Error();
      } finally {
        if (restoreTarget) {
          await restoreTarget.evaluate(restore => restore()).catch(() => {});
          await restoreTarget.dispose().catch(() => {});
        }
      }
    } finally { await el.dispose(); }
  }
  async function waitForResult() {
    const busy = () => world.evaluate(() => Boolean(document.querySelector('[aria-busy=true]')));
    for (let i=0;i<30;i++) {
      signal.throwIfAborted();
      if (!await busy()) return true;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    return false;
  }
  async function scrollIntoView(key) {
    const el = await handle(key);
    try {
      signal.throwIfAborted();
      await el.scrollIntoView();
      // Let scroll handlers and layout run before revalidating the original reference.
      const stable = await el.evaluate(node => new Promise(resolve => {
        let frame, previous;
        const timeout = setTimeout(() => { cancelAnimationFrame(frame); resolve(false); }, 800);
        function check() {
          const box = node.getBoundingClientRect();
          if (!node.isConnected || previous && ['x','y','width','height'].every(k => previous[k] === box[k])) {
            clearTimeout(timeout);
            resolve(node.isConnected);
            return;
          }
          previous = box;
          frame = requestAnimationFrame(check);
        }
        frame = requestAnimationFrame(check);
      }));
      signal.throwIfAborted();
      if (!stable) throw Error('滚入后目标未稳定');
    } finally { await el.dispose(); }
  }
  return {inspect, dispatch, waitForResult, scrollIntoView};
}
