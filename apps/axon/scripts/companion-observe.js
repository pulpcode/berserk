// Puppeteer lives on this side of the boundary. No AX object or page handle
// is retained by the tool protocol. Backend node IDs never leave the worker.
export function observationDriver(page, signal) {
  const frame = page.mainFrame();
  const world = frame.isolatedRealm();
  const field = /^(textbox|searchbox|combobox|spinbutton)$/;
  const sensitive = /密码|passphrase|password|passcode|one.time|otp|验证码|密码|口令|银行卡|信用卡|密钥|令牌|token|secret|cvv|cvc/i;

  async function capture() {
    signal.throwIfAborted();
    // Exclude the extension's stop/takeover group from model references.
    const controlsHost = await frame.$('html > [data-axon-run]');
    const controlsKey = await controlsHost?.backendNodeId();
    await controlsHost?.dispose();
    const root = await frame.accessibility.snapshot({ interestingOnly: false, includeIframes: false });
    if (!root) throw Error('observation_failed');
    const items = [], gaps = new Set();
    // Resolve only explicit editor/sensitive anchors, never every AX node.
    const anchors = await frame.$$('input[type=password], [autocomplete*=password], [autocomplete=one-time-code], [autocomplete^="cc-"], [contenteditable]:not([contenteditable=false])');
    const editors = new Set(), blocked = new Set(), scrollers = new Set();
    const regions = await frame.$$('[role=region],main,section[aria-label]');
    try {
      await Promise.all(regions.slice(0,12).map(async el=>{
        if (await el.evaluate(node=>node.scrollHeight>node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)))
          scrollers.add(await el.backendNodeId());
      }));
    } finally { await Promise.all(regions.map(el=>el.dispose())); }
    try {
      if (anchors.length > 32) throw Error('observation_failed');
      await Promise.all(anchors.map(async el => {
        const key = await el.backendNodeId();
        const editor = await el.evaluate(node => node.isContentEditable && !node.parentElement?.isContentEditable);
        (editor ? editors : blocked).add(key);
      }));
    } finally { await Promise.all(anchors.map(el => el.dispose())); }
    // Keep the filter fingerprint local. Manual changes invalidate old actions.
    const filters = await world.evaluate(()=>JSON.stringify(Array.from(
      document.querySelectorAll('[role=search] select,input[type=date]'),el=>[el.id,el.value])));
    const transfers = new Map();
    const controls = await frame.$$('input[type=file],a[download]');
    try {
      await Promise.all(controls.slice(0,32).map(async el=>{
        transfers.set(await el.backendNodeId(), await el.evaluate(n=>n.matches('a')?'download':'upload'));
      }));
    } finally { await Promise.all(controls.map(el=>el.dispose())); }
    // A non-modal ARIA dialog can be a persistent search area. Only an
    // actual modal should suppress the rest of the document.
    const modalKeys = new Set();
    const modals = await frame.$$('dialog:modal,[aria-modal="true" i],[role=alertdialog]');
    try {
      for (const el of modals) modalKeys.add(await el.backendNodeId());
    } finally { await Promise.all(modals.map(el=>el.dispose())); }
    let dialog, visited = 0;
    function visit(node, group, modal, disabled, depth) {
      if (depth > 96 || ++visited > 50000 || items.length >= 4096) { gaps.add('结构过大'); return; }
      const key = node.backendNodeId;
      if (controlsKey && key === controlsKey) return;
      let role = node.role.toLowerCase();
      if (/iframe|webarea/.test(role) && depth) { gaps.add('子框架未采集'); return; }
      if (role === 'canvas') gaps.add('画布未采集');
      if (blocked.has(key) || (field.test(role) && sensitive.test(node.name))) {
        gaps.add('敏感字段已省略');
        return;
      }
      if (transfers.has(key)) {
        items.push({key,role:transfers.get(key),name:node.name||'',group,modal,states:[],disabled:disabled||node.disabled,priority:1});
        return;
      }
      if (editors.has(key)) role = 'editor';
      if (/^(dialog|alertdialog)$/.test(role) && modalKeys.has(key)) dialog = modal = key;
      if (/^(form|group|region|navigation|row|listitem|dialog|alertdialog|listbox|menu|table|grid)$/.test(role)) {
        const title = role === 'row' ? node.children?.find(c => /^(rowheader|cell|gridcell)$/.test(c.role))?.name : node.name;
        group = { key, role, title: title || '', parent: group };
      }
      disabled ||= Boolean(node.disabled);
      if (scrollers.has(key)) items.push({key,role:'region',name:node.name || '',group,modal,states:[],disabled,priority:0});
      const calendar = /^(cell|gridcell)$/.test(role) && /^(?:[1-9]|[12]\d|3[01])$/.test(node.name?.trim());
      if (key && (calendar || /^(button|link|textbox|searchbox|spinbutton|combobox|checkbox|radio|switch|slider|option|tab|menuitem|image|editor)$/.test(role))) {
        const states = ['checked','expanded','selected','busy','pressed','focused','readonly','required']
          .filter(k => node[k] !== undefined && (node[k] !== false || ['checked','expanded','selected','pressed'].includes(k))).map(k => k + '=' + node[k]);
        if (disabled) states.push('disabled');
        if (role === 'slider' && typeof node.value === 'number') states.push('value=' + node.value);
        items.push({key, filters, role, name: role === 'editor' ? '' : node.name || '', group, modal, states,
          disabled: disabled || node.readonly, priority: modal ? 3 : calendar || role === 'option' ? 2 : node.focused ? 1 : 0});
        if (field.test(role) || role === 'editor') return;
      }
      for (const child of node.children || []) visit(child, group, modal, disabled, depth + 1);
    }
    visit(root, {key:0, role:'page', title:''}, undefined, false, 0);
    signal.throwIfAborted();
    if (dialog) gaps.add('仅弹窗');
    if (gaps.has('结构过大') && !dialog) gaps.add('仅部分覆盖');
    return { items: dialog ? items.filter(item => item.modal === dialog) : items, gaps: [...gaps] };
  }

  async function check(key) {
    signal.throwIfAborted();
    const el = await world.adoptBackendNode(key);
    try {
      return await el.evaluate(node => {
        if (!(node instanceof Element) || !node.isConnected || node.matches(':disabled,[readonly]') ||
            node.closest('[inert],[aria-disabled=true]')) return 'stale_ref';
        const visibility = {checkOpacity:true,checkVisibilityCSS:true};
        if (!node.checkVisibility(visibility)) {
          // A custom checkbox may paint via an overlapping sibling label.
          const label = node.nextElementSibling;
          if (!node.matches('input[type=checkbox],input[type=radio]') || !label?.matches('label') ||
              !label.checkVisibility(visibility) || (label.control && label.control !== node)) return 'stale_ref';
          const a = node.getBoundingClientRect(), b = label.getBoundingClientRect();
          if (a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top) return 'stale_ref';
        }
        const box = node.getBoundingClientRect();
        const x = (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2;
        const y = (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2;
        if (box.height && box.top >= innerHeight) return 'below_viewport';
        if (box.height && box.bottom <= 0) return 'above_viewport';
        if (!box.width || !box.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 'outside_viewport';
        let hit = document.elementFromPoint(x,y);
        while (hit?.shadowRoot) {
          const child = hit.shadowRoot.elementFromPoint(x,y);
          if (!child || child === hit) break;
          hit = child;
        }
        return hit && node.contains(hit) ? 'ok' : 'obscured';
      });
    } finally { await el.dispose(); }
  }
  return {capture, check};
}
