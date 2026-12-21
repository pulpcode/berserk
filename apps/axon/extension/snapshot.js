const bytes = text => new TextEncoder().encode(text).length;
const clean = text => String(text || '').replace(/[\s\p{Cc}\p{Cf}]+/gu,' ')
  .replace(/https?:\/\/\S+|\S+@\S+|(?:\d[ -]?){6,}|[a-z0-9_-]{24,}/gi,'…')
  .replace(/(?:密码|验证码|密钥|口令|password|passcode|token|secret|otp|cvv).*/i,'…').trim().slice(0,72);

function actions(item) {
  if (item.disabled) return '';
  if (item.role === 'upload' || item.role === 'download') return item.role;
  if (item.role === 'region') return 'scroll';
  if (item.role === 'image') return 'hover';
  if (item.role === 'slider') return 'press';
  if (/^(checkbox|switch|radio)$/.test(item.role)) return 'set';
  if (/^(textbox|editor|searchbox|spinbutton|slider)$/.test(item.role)) return 'set press click';
  if (/^(combobox)$/.test(item.role)) return 'set click';
  return 'click';
}
function context(item) {
  return JSON.stringify([item.key, item.filters, item.role, item.name, item.group, item.states, item.disabled]);
}
function title(group) {
  return [group.role, clean(group.title)].filter(Boolean).join(' ');
}

// One instance per attached turn. Only the current generation can be resolved.
export function snapshots(driver, signal) {
  let generation = 0, serial = 0, region = 0;
  const refs = new Map(), groups = new Map();
  function clear() { generation++; refs.clear(); groups.clear(); }
  signal.addEventListener('abort', clear, {once:true});

  async function observe(scope, compact = false) {
    signal.throwIfAborted();
    const requested = scope && groups.get(scope);
    clear();
    if (scope && !requested) throw Error('stale_ref');
    const current = generation;
    const {items, gaps} = await driver.capture();
    if (current !== generation || signal.aborted) throw Error('stale_ref');
    const rows = items.filter(item => !scope || JSON.stringify(item.group) === requested);
    if (scope && !rows.length) throw Error('stale_ref');
    const counts = new Map();
    const ordinal = new Map();
    const identity = row => JSON.stringify([title(row.group), row.role, clean(row.name)]);
    // Focus affects display priority, never the document order of similar controls.
    for (const row of rows) {
      const key = identity(row);
      const index = (counts.get(key) || 0) + 1;
      counts.set(key, index);
      ordinal.set(row, index);
    }
    const ordered = rows.sort((a,b) => b.priority - a.priority);
    let text = 's' + current, shown = 0, last;
    const omitted = new Map();
    const local = compact && ordered.length <= 12;
    for (const row of ordered) {
      const group = JSON.stringify(row.group);
      const heading = group === last ? '' : '\n' + title(row.group);
      const duplicate = counts.get(identity(row)) > 1;
      const index = ordinal.get(row);
      const ambiguous = duplicate && /^(button|link|menuitem|tab|option)$/.test(row.role);
      const action = ambiguous ? '' : actions(row);
      const id = action ? 'e' + (serial + 1) : '';
      const line = [id, clean(row.name), row.role, ...row.states, ambiguous ? '同名待核对' : duplicate ? '同类序号' + index : '',
        action && '[' + action + ']'].filter(Boolean).join(' ');
      if (shown >= 40 || bytes(text + heading + '\n' + line) > (local ? 1600 : 5500)) {
        omitted.set(group,row.group);
        continue;
      }
      shown++;
      last = group;
      text += heading + '\n' + line;
      if (id) {
        serial++;
        refs.set(id,{ key:row.key, signature:context(row), label:[title(row.group), clean(row.name), row.role, id].join(' '), action, position:items.indexOf(row) });
      }
    }
    if (!shown) text += '\n当前区域无控件';
    text += '\n覆盖 ' + shown + '/' + rows.length + (gaps.length ? ' · ' + gaps.join(' · ') : '');
    if (omitted.size) {
      text += ' · 省略 ' + (rows.length-shown);
      if (!scope && new Set(rows.map(r => r.group.key)).size > 1) {
        for (const [signature, group] of omitted) {
          const code = 'g' + ++region;
          const line = '\n' + code + ' ' + title(group);
          if (bytes(text + line) > 6144) break;
          groups.set(code,signature);
          text += line;
        }
      } else text += ' · 无更小稳定分组';
    }
    return text;
  }

  async function verify(id, action) {
    const ref = refs.get(id);
    if (!ref || signal.aborted || !ref.action.split(' ').includes(action)) return 'stale_ref';
    try {
      const {items} = await driver.capture();
      const row = items[ref.position];
      if (!row || context(row) !== ref.signature) return 'stale_ref';
      const result = await driver.check(ref.key);
      return refs.get(id) === ref && !signal.aborted ? result : 'stale_ref';
    } catch { return 'stale_ref'; }
  }
  async function resolve(id, action, report) {
    const ref = refs.get(id);
    const status = await verify(id,action);
    if (ref && action === 'click' && ['above_viewport','below_viewport'].includes(status)) {
      return {key:ref.key,label:ref.label,offscreen:status};
    }
    if (!ref || status !== 'ok') {
      report?.(status);
      return;
    }
    return {key:ref.key,label:ref.label};
  }
  return {observe, verify, resolve, clear};
}
