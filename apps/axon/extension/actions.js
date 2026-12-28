/* global chrome */
// A plan and its target live only for this attachment. No command is replayed.
export function browserActions(observer, driver, foreground, signal, navigation, localDownload) {
  let pending, paused = false;
  const consumed = new Set();
  const unknown = {dispatch:'unknown',effect:'unverified',postcondition:'not_checked',evidence:'派发情况未知，已暂停，请人工核对'};
  const notSent = evidence => ({dispatch:'not_sent',effect:'unverified',postcondition:'not_checked',evidence});
  async function inspect(command, report) {
    await foreground();
    if (paused || signal.aborted) return;
    const target = command.kind === 'scroll' && !command.ref ? {key:0,label:'页面'} :
      await observer.resolve(command.ref,command.kind,report);
    if (!target) return;
    const plan = await driver.inspect(target.key,command,report);
    if (!plan || (target.offscreen && (plan.mode !== 'click' || plan.risk === 'commit'))) {
      if (target.offscreen) report?.(target.offscreen);
      return;
    }
    await foreground();
    return {target,plan};
  }
  async function observe(receipt) {
    try {
      await foreground();
      const observation = await observer.observe(undefined,true);
      await foreground();
      return {...receipt,observation};
    } catch {
      paused = true;
      return {...receipt,observation:'观察失败，已暂停'};
    }
  }
  async function prepare(command) {
    pending = undefined;
    if (paused || !command || !command.id || consumed.has(command.id)) return {blocked:'执行已暂停或请求重复'};
    consumed.add(command.id);
    let status;
    const result = await inspect(command, reason => { status = reason; });
    if (!result) {
      const blocked = status === 'above_viewport' ? '目标在当前视口上方，未派发。'
        : status === 'below_viewport' ? '目标在当前视口下方，未派发。'
        : status === 'outside_viewport' ? '目标不在视口内，未派发。'
        : status === 'obscured' ? '目标被遮挡，未执行。请核对弹窗或滚动位置。'
        : status === 'cross_origin_link' ? '目标链接指向跨来源站点，当前策略禁止助手自动跨站跳转；请由用户人工接管打开。'
        : status === 'new_tab_link' ? '目标链接会打开新标签页，当前模式仅支持在当前页内跳转；请由用户人工点击或切换页面。'
        : '目标受保护、已变化或类型不匹配。原生选项请对下拉框使用 browser_set。';
      return {blocked,receipt:await observe(notSent('未通过目标检查'))};
    }
    if (command.kind==='download' && command.destination==='local') {
      const allowed = localDownload ? await localDownload.allowed() : await chrome.permissions.contains({permissions:['downloads']});
      if (!allowed) return {blocked: localDownload?.deniedReason || '请在网站许可窗口启用本机下载后重试，不会改存工作区。'};
    }
    const token = crypto.randomUUID();
    pending = {...result,command,token};
    return {token, willScroll:!!result.target.offscreen, name:result.plan.name, target:result.target.label, risk:result.plan.risk, met:result.plan.met};
  }
  async function execute(token,upload) {
    const entry = pending;
    if (!entry || entry.token !== token || paused) return notSent('审批已失效或请求重复');
    pending = undefined;
    const {target,plan,command} = entry;
    const current = await inspect(command);
    if (!current || current.target.key !== target.key || current.target.offscreen !== target.offscreen || plan.prior !== current.plan.prior) {
      return observe(notSent('目标或业务前提已变化，审批失效'));
    }
    if (plan.met) return observe({dispatch:'not_sent',effect:'unchanged',postcondition:'met',evidence:'目标状态已满足'});
    const scrollAttempted = !!target.offscreen;
    if (scrollAttempted) {
      let aligned;
      try {
        await foreground();
        await driver.scrollIntoView(target.key);
        aligned = await inspect(command);
      } catch { /* The node or attachment may have disappeared during scrolling. */ }
      if (!aligned || aligned.target.offscreen || aligned.target.key !== target.key || aligned.plan.prior !== plan.prior) {
        return observe({...notSent('已尝试滚入，目标或业务前提无法复核，未点击'),scrollAttempted});
      }
    }
    observer.clear();
    let position;
    try {
      position = await driver.dispatch(target.key,command,plan,foreground,upload,navigation,scrollAttempted);
      if (navigation?.active) await navigation.settle();
    } catch {
      if (navigation?.active) navigation.interrupt();
      paused = true;
      return unknown;
    }
    if (position?.stale) return observe({...notSent('派发前目标已变化'),scrollAttempted});
    const receipt = {scrollAttempted,dispatch:'sent',effect:'unverified',postcondition:'not_checked',evidence:scrollAttempted ? '已滚入目标并派发点击，业务结果未核验' : '已派发，业务结果未核验'};
    try {
      await foreground();
      if (command.kind === 'set') {
        const after = await driver.inspect(target.key,command);
        if (after?.met) Object.assign(receipt,{effect:'changed',postcondition:'met',evidence:'控件状态已核对'});
        else {
          paused = true;
          Object.assign(receipt,{postcondition:after ? 'unmet' : 'not_checked',evidence:'输入未完整核验，已暂停'});
        }
      }
      if (['click','press','set'].includes(command.kind) && driver.waitForResult && !await driver.waitForResult()) {
        paused = true;
        receipt.pending = true;
        receipt.evidence = '页面仍在加载，结果未知，已暂停。请勿使用旧数据或重复操作';
      }
      if (command.kind==='upload') {
        receipt.evidence='附件已选择，网站接收及提交状态请读取页面核对';
        receipt.postcondition='met';
      } else if (command.kind==='download') {
        if (command.destination==='local') {
          await foreground();
          if (localDownload) {
            receipt.evidence = await localDownload.save(plan.name, position.data, signal);
            receipt.postcondition = 'met';
          } else {
            const id=await chrome.downloads.download({url:'data:application/octet-stream;base64,'+position.data,
              filename:plan.name,conflictAction:'uniquify',saveAs:false});
            for (let i=0;i<30;i++) {
              signal.throwIfAborted();
              const [item]=await chrome.downloads.search({id});
              if (!item || item.state==='interrupted') throw Error();
              if (item.state==='complete' && item.exists && item.fileSize===atob(position.data).length) {
                receipt.evidence='本机下载完成 '+item.filename.split(/[\\/]/).pop();
                receipt.postcondition='met';
                break;
              }
              await new Promise(resolve=>setTimeout(resolve,100));
            }
            if (receipt.postcondition!=='met') throw Error();
          }
        } else receipt.data=position.data;
      } else if (command.kind === 'scroll') {
        const {before,top,atStart,atEnd} = position;
        const delta = top - before;
        const boundary = atStart && atEnd ? '无滚动空间' : atStart ? '已到顶部' : atEnd ? '已到底部' : '未到边界';
        receipt.effect = delta ? 'changed' : 'unchanged';
        receipt.evidence = (command.ref ? '容器' : '页面') + (command.direction === 'up' ? '向上' : '向下') +
          '，位置 ' + before + ' → ' + top + ' px，实际位移 ' + delta + ' px，' + boundary + (delta ? '' : '，本次未移动');
      }
      if (plan.risk === 'commit' && receipt.postcondition !== 'met') {
        paused = true;
        receipt.evidence += '，可能已提交，请人工核对';
      }
    } catch { paused = true; return unknown; }
    return observe(receipt);
  }
  return {prepare,execute};
}
