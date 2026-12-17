import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { Workspace } from '../contracts/index';
import { useHandoffActions, workStateLabel, type AssignmentDraft } from './HandoffActions';
import { AssignmentAttachments, HandoffFiles, WorkFilePicker } from './HandoffFiles';
import type { TestSeat } from './Seats';

export function WorkAssignmentDrawer({ id, workspace, seats, seatId, maxFiles, close, openWork, refreshActivity }: {
  id: string;
  workspace: Workspace;
  seats: TestSeat[];
  seatId: string;
  maxFiles: number;
  close: () => void;
  openWork: (workItemId?: string) => void;
  refreshActivity: () => Promise<void>;
}) {
  const drawerRef = useRef<HTMLElement>(null);
  const { drafts, updateDrafts, action, confirmOpen, setConfirmOpen, needsQuery, queriedMissing, busy, error, notice, setNotice,
    foreignPending, queryAction, prepare, finishAction, dismissCompleted } = useHandoffActions({
    workspaceId: workspace.id,
    async onReceipt() {
      await refreshActivity().catch(() => {});
    },
  });

  useEffect(() => {
    drawerRef.current?.focus();
  }, [confirmOpen]);

  const otherSeats = seats.filter(seat => seat.id !== seatId);
  const seatName = (targetId: string) => seats.find(seat => seat.id === targetId)?.name || targetId;
  const savedAssignment = drafts.assignments[workspace.id];
  const defaultAssignee = otherSeats[0]?.id || '';
  const assignment: AssignmentDraft = {
    title: savedAssignment?.title || '',
    goal: savedAssignment?.goal || '',
    assigneeSeatId: otherSeats.some(seat => seat.id === savedAssignment?.assigneeSeatId) ? savedAssignment!.assigneeSeatId : defaultAssignee,
    paths: savedAssignment?.paths || [],
  };

  const changeAssignment = (value: Partial<AssignmentDraft>) => updateDrafts(current => ({
    ...current,
    assignments: { ...current.assignments, [workspace.id]: { ...assignment, ...value } },
  }));

  const heading = confirmOpen && action ? (action.status === 'committed' ? '操作已完成' : '确认交接内容') : '分派工作';

  return <aside ref={drawerRef} id={id} tabIndex={-1} className="chat-right-drawer work-assign-drawer" aria-label="分派工作" onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
    <header className="chat-drawer-header">
      <div className="chat-drawer-heading">
        <h2>{heading}</h2>
        <p className="chat-drawer-subtitle" title={workspace.name}>{workspace.name}</p>
      </div>
      <button type="button" className="icon-button" aria-label="关闭分派工作" title="关闭分派工作" onClick={close}><X size={18} aria-hidden="true" /></button>
    </header>
    <div className="chat-drawer-body">
      {foreignPending && <div className="work-pending" role="status">
        <span>另有一项交接操作待核对，请前往工作待办处理。</span>
        <button type="button" data-leaves-chat onClick={() => { close(); openWork(); }}>打开工作待办</button>
      </div>}
      {!foreignPending && !confirmOpen && drafts.pending && <div className="work-pending" role="status">
        <span>{needsQuery ? '有一项操作需要查询结果。' : '有一项操作尚待核对。'}</span>
        <div className="work-pending-actions">
          <button type="button" disabled={busy} onClick={() => void queryAction()}>查询结果</button>
          {action && <button type="button" onClick={() => setConfirmOpen(true)}>继续确认</button>}
          {queriedMissing && <>
            <button type="button" disabled={busy} onClick={() => void prepare(drafts.pending!.input, drafts.pending!.input)}>重试原准备请求</button>
            <button type="button" disabled={busy} onClick={dismissCompleted}>放弃未成功的准备</button>
          </>}
        </div>
      </div>}
      {notice && !confirmOpen && <p className="resource-success" role="status">{notice}</p>}
      {confirmOpen && action ? <div className="work-confirmation">
        <h3>{action.title}</h3>
        {action.kind === 'assign' && <AssignmentAttachments files={action.files} />}
        <p>{action.description}</p>
        <p className="work-confirmation-route">{seatName(action.creatorSeatId)} → {seatName(action.assigneeSeatId)}</p>
        {action.kind !== 'assign' && <HandoffFiles files={action.files} />}
        {action.files.length > 0 && <p className="resource-help">这里展示的是已保存的副本。原文件后续修改不会改变本次内容。</p>}
        {error && <p className="resource-error" role="alert">{error}</p>}
        {action.receipt ? <>
          <p className="resource-success" role="status">已完成：{workStateLabel[action.receipt.state]}</p>
          <div className="resource-actions">
            <button type="button" data-leaves-chat className="primary-action" onClick={() => { const workItemId = action.receipt!.workItemId; dismissCompleted(); close(); openWork(workItemId); }}>查看工作</button>
            <button type="button" onClick={() => { dismissCompleted(); setNotice(''); }}>继续分派</button>
            <button type="button" onClick={() => { dismissCompleted(); close(); }}>留在当前对话</button>
          </div>
        </> : needsQuery ? <div className="resource-actions">
          <button type="button" disabled={busy} onClick={() => void queryAction()}>查询结果</button>
        </div> : action.status !== 'prepared' ? <>
          <p role="status">{action.status === 'expired' ? '本次准备已失效，请重新准备并确认。' : '本次准备已取消。'}</p>
          <button type="button" onClick={dismissCompleted}>返回编辑</button>
        </> : <div className="resource-actions">
          <button type="button" disabled={busy} onClick={() => void finishAction(true)}>取消本次操作</button>
          <button type="button" disabled={busy} className="primary-action" onClick={() => void finishAction()}>{busy ? '处理中…' : '确认执行交接'}</button>
        </div>}
      </div> : <form key={workspace.id} className="work-form" onSubmit={event => {
        event.preventDefault();
        if (workspace.taskSpaceId && assignment.assigneeSeatId) {
          void prepare({
            kind: 'assign',
            taskSpaceId: workspace.taskSpaceId,
            payload: { workspaceId: workspace.id, title: assignment.title.trim(), goal: assignment.goal.trim(), assigneeSeatId: assignment.assigneeSeatId, inputPaths: assignment.paths },
          });
        }
      }}>
        <p className="resource-help">在当前对话旁直接整理工作目标并附带项目文件，完成后仍留在对话中。</p>
        <label>工作标题<input required maxLength={120} value={assignment.title} onChange={event => changeAssignment({ title: event.target.value })} placeholder="例如：编制处置方案" /></label>
        <label>工作目标<textarea required maxLength={12000} rows={5} value={assignment.goal} onChange={event => changeAssignment({ goal: event.target.value })} placeholder="说明具体任务要求、依据与交付期望…" /></label>
        <label>接收席位<select value={assignment.assigneeSeatId} disabled={!otherSeats.length} onChange={event => changeAssignment({ assigneeSeatId: event.target.value })}>
          {otherSeats.length ? otherSeats.map(seat => <option key={seat.id} value={seat.id}>{seat.name}</option>) : <option value="">暂无其他席位</option>}
        </select></label>
        <WorkFilePicker key={workspace.id} workspaceId={workspace.id} selected={assignment.paths} onChange={paths => changeAssignment({ paths })} multiple maxFiles={maxFiles} />
        {error && <p className="resource-error" role="alert">{error}</p>}
        <div className="work-assign-footer">
          <button type="submit" className="primary-action" disabled={busy || !assignment.title.trim() || !assignment.goal.trim() || !assignment.assigneeSeatId || !workspace.taskSpaceId || Boolean(drafts.pending)}>核对分派内容</button>
        </div>
      </form>}
    </div>
  </aside>;
}
