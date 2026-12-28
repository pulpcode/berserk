import { ConfirmDialog } from './annotations/ConfirmDialog';
import { usePromptSuggestion, usePromptSuggestionPreference } from './usePromptSuggestion';
import { PromptSuggestion } from './PromptSuggestion';
import { useWorkActivity, useWorkActivityPreference } from './useWorkActivity';
import { WorkActivityPanel } from './WorkActivityPanel';
import { QuoteProvider, QuoteReferenceList } from './QuoteReferences';
import { hasIntent, hasSelections, isManagementSkill, type DraftAuthoringIntent } from './useComposerSelections';
import type { AuthoringReceipt } from '../contracts/authoring';
import { CapabilityManagement } from './CapabilityManagement';
import { SkillManagement } from './SkillLibrary';
import { LoadingIndicator } from './LoadingIndicator';
import { MapReferenceChips } from './MapReferenceChips';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { ArrowDown, ArrowUp, ArrowUpRight, BookOpen, Check, CircleAlert, Clapperboard, Cpu, FolderOpen, Globe, Layers, LayoutDashboard, ListTodo, Map as MapIcon, Workflow, Menu, MessageSquare, Plus, Square, SquarePen } from 'lucide-react';
import type { ConnectorSummary } from '../contracts/connectors';
import type { SkillInfo, WorkspaceResources } from '../contracts/index';
import { InputQueue } from './InputQueue';
import { hasWebQuote } from '../contracts/quotes';
import { WebSelection } from './WebSelection';
import { CompanionChooser, CompanionHeader, useCompanionSession } from './CompanionSession';
import { useHandoffTarget } from './WorkbenchHandoff';
import { BrowserReference } from './BrowserReference';
import { useChat } from './useChat';
import { delegatableAgentsPath, useApi } from './api';
import { InformationCenter } from './InformationCenter';
import { Workbench } from './Workbench';
import { TaskInformation } from './TaskInformation';
import { TaskAssessments } from './ContinuousAssessments';
import type { ContinuousAccess } from '../contracts/continuous';
import { TaskHome } from './TaskHome';
import { TaskRecentAnalysis } from './TaskProgress';
import { useInformationQuery } from './information-ui';
import type { BackgroundAction, InformationCapabilities } from '../contracts/background';
import type { DelegatableAgent, SessionSnapshot } from '../contracts/index';
import { useInstructions } from './useInstructions';
import { Panel, Resources, CompactionPanel, type ResourceTab, type EditorPosition } from './Resources';
import { WorkspaceNavigation } from './WorkspaceNavigation';
import { NewSession } from './NewSession';
import { CapabilityCenter, SessionExpertIdentity, SessionExpertNotice } from './CapabilityCenter';
import { sessionAction } from './session-action';
import type { ExpertSessionSelection } from '../contracts/capabilities';
import { SettingsPanel } from './Settings';
import { ModelCatalogSettings } from './ModelCatalogSettings';
import { ModelPicker } from './ModelPicker';
import { ApprovalModePicker } from './ApprovalModePicker';
import { isUsableModel } from './model-default';
import { DirectoryStatus } from './DirectoryStatus';
import { Attachments, FilesPanel, useWorkspaceUploads } from './Files';
import { LinkedWork, type WorkInboxHandle } from './WorkInbox';
import { HandoffProvider } from './HandoffActions';
import { WorkAssignmentDrawer } from './WorkAssignment';
import { TaskPanel, useTasks } from './Tasks';
import { isBusinessIdentity, type AdministratorIdentity, type Identity, type TaskSpace } from '../contracts/access';
import type { Workspace } from '../contracts/index';
import { Seats, type SeatView } from './Seats';
import { ApplicationSidebar, BrandMark } from './ApplicationSidebar';
import { useDelegatableAgents } from './useDelegatableAgents';
import { ComposerReferences, type ComposerReferenceHandle } from './ComposerReferences';
import { useVoiceInput } from './useVoiceInput';
import { VoiceMicButton, VoiceNoticeBanner, VoiceToolbar, type VoiceAutoSendMode } from './VoiceInputControl';
import type { ProcessChoices } from './ChatPresentation';
import { LiveMessageList } from './LiveMessageList';
import { ComposerInteractionCard, currentInteraction } from './InteractionCard';
import { isMapPopout } from './situation/popout-protocol';
import { guardMapNavigation } from './situation/popout';
import { OpenSituationMap, SituationProvider, SituationWorkspace, type SituationMapHandle } from './situation/MapContext';
import { isManagedBrowserPopout, ManagedBrowserPopoutHost } from './managed-browser-popout';
import { ManagedBrowserPanel } from './ManagedBrowserPanel';
import type { ManagedBrowserStateSnapshot } from '../contracts/managed-browser';
import { refKey } from './situation/evidence';
import { readSituationRoute, SituationPage } from './situation/SituationPage';
import { useSituationConversation } from './situation/useSituationConversation';
import './situation/situation.css';
// 560px reading space + 320px panel + 32px clearance.
const WORK_PANEL_PERSIST_WIDTH = 912;
const SituationPopoutPage = lazy(() => import('./situation/SituationPopoutPage'));
const ManagedBrowserPopoutPage = lazy(() => import('./ManagedBrowserPopoutPage'));
const ScenarioDirector = lazy(()=>import('./ScenarioDirector'));
import './styles.css';
import './login.css';
import './work-activity.css';
import './browser-companion.css';
import { initThemeSync } from './theme';

function informationTaskFromLocation() {
  const match = /^\/tasks\/([^/]+)\/information$/.exec(location.pathname);
  if (!match) return '';
  try { return decodeURIComponent(match[1]!); } catch { return ''; }
}

function routeView(formal: boolean, canCollaborate=true, personalOnly=false, intelOnly=false): 'chat' | 'work' | 'information' | 'task_information' | 'situation' | 'not_found' | 'scenario_director' | 'capabilities' | 'models' {
    if (location.pathname === '/browser-companion') return 'chat';
    if (intelOnly && ['/situation','/director'].includes(location.pathname)) return 'not_found';
    if (['/simulation', '/scenario-director'].includes(location.pathname)) return 'not_found';
    if (personalOnly && !['/', '/capabilities', '/models'].includes(location.pathname)) history.replaceState(null, '', '/capabilities');
    if (personalOnly && location.pathname === '/' && !new URLSearchParams(location.search).has('session') && !new URLSearchParams(location.search).has('new')) { history.replaceState(null, '', '/capabilities'); return 'capabilities'; }
    if (location.pathname === '/inbox') { const query = new URLSearchParams(location.search); query.set('kind', 'information'); history.replaceState(null, '', `/work?${query}`); }
    if (location.pathname === '/information') history.replaceState(null, '', `/overview${location.search}`);
    if (informationTaskFromLocation()) return 'task_information';
    if (location.pathname === '/models') return 'models';
    if (location.pathname === '/capabilities') return 'capabilities';
    if (location.pathname === '/situation') return 'situation';
    if (location.pathname === '/director') return 'scenario_director';
    if (location.pathname === '/overview') return 'information';
    if (location.pathname === '/work') return 'work';
    return formal && !new URLSearchParams(location.search).has('session') && !new URLSearchParams(location.search).has('new') ? canCollaborate?'work':intelOnly?'information':'scenario_director' : 'chat';
  }

function App(view: SeatView) {
  if (isManagedBrowserPopout()) {
    if (view.identity && !isBusinessIdentity(view.identity)) {
      return <main className="bootstrap-message" role="alert">当前账号无法访问托管浏览器。</main>;
    }
    return view.active ? <Suspense fallback={<LoadingIndicator label="正在连接托管浏览器…" />}>
      <ManagedBrowserPopoutPage seatId={view.seatId} identityKey={view.identityKey} />
    </Suspense> : null;
  }
  if (isMapPopout()) {
    if (view.intelOnly || (view.identity && !isBusinessIdentity(view.identity))) {
      return <main className="bootstrap-message" role="alert">当前账号无法访问态势地图。</main>;
    }
    return view.active ? <Suspense fallback={<LoadingIndicator label="正在连接地图…" />}>
      <SituationPopoutPage seatId={view.seatId} identityKey={view.identityKey} />
    </Suspense> : null;
  }
  if (view.identity && !isBusinessIdentity(view.identity)) {
    const account = view.identity;
    // This view adapter carries an account-owned storage scope, not a business seat.
    const workspaceIdentity: Identity = { userId: account.userId, username: account.username, displayName: account.displayName,
      seatId: account.personalScopeId, seatName: '个人空间', canCollaborate: true, createPublicTask: false,
      manageModelSettings: false, viewWorkOverview: false, controlScenarios: false, canIssueCommands: false };
    return <BusinessApp {...view} seatId={account.personalScopeId} identity={workspaceIdentity} personalOnly administratorAccount={account} />;
  }
  return <BusinessApp {...view} identity={view.identity} />;
}

function BusinessApp({ identityKey, intelOnly = false, active: seatActive, seatId, seats, switchSeat, identity, logout, logoutError, personalOnly = false, administratorAccount }: Omit<SeatView, 'identity'> & { identity?: Identity; personalOnly?: boolean; administratorAccount?: AdministratorIdentity }) {
  const { api, domId, storageKey } = useApi();
  const [confirmCompanionLogout, setConfirmCompanionLogout] = useState(false);
  const companion = location.pathname === '/browser-companion';
  const chatPath = companion ? '/browser-companion' : '/';
  const mapEnabled = !companion && !intelOnly && !personalOnly;
  const canCollaborate=identity?.canCollaborate!==false;
  const capabilityAccess = useInformationQuery<{ administrator: boolean }>('/api/capabilities/access', seatActive && Boolean(identity) && !personalOnly, 10000);
  const isAdministrator = Boolean(administratorAccount) || capabilityAccess.data?.administrator === true;
  const modelSettingsAvailable = !identity || Boolean(administratorAccount);
  const [view, setView] = useState(() => routeView(!!identity,canCollaborate,personalOnly,intelOnly));
  const chat = useChat(canCollaborate, Boolean(identity), seatActive && view === 'chat', companion);
  const panel = useCompanionSession(companion && canCollaborate, chat);
  const suggestionPreference = usePromptSuggestionPreference();
  const workActivityPreference = useWorkActivityPreference();
  type ChatDrawer = 'assign' | 'files' | 'resources';
  const [chatDrawer, setChatDrawer] = useState<ChatDrawer | null>(null);
  const resourceOpen = chatDrawer === 'resources';
  const resourceButton = useRef<HTMLButtonElement>(null);
  const resourcePositions = useRef(new Map<string, EditorPosition>());
  const [resourceTabs, setResourceTabs] = useState<Record<string, ResourceTab>>({});
  function selectResourceTab(tab: ResourceTab) {
    setResourceTabs(previous => ({ ...previous, [chat.workspaceId]: tab }));
  }
  function openInstructions() {
    selectResourceTab('指令');
    setChatDrawer('resources');
    mapControl.current?.close();
  }
  const [workPanelOpen, setWorkPanelOpen] = useState(false);
  const [chatHiddenByMap, setChatHiddenByMap] = useState<'narrow' | 'maximized' | null>(null);
  const managedBrowserEnabled = Boolean(!companion && !personalOnly && canCollaborate && chat.info?.managedBrowser?.enabled);
  const [browserPanelOpen, setBrowserPanelOpen] = useState(false);
  const [rightPaneTab, setRightPaneTab] = useState<'map' | 'browser'>('map');
  const [managedBrowserState, setManagedBrowserState] = useState<ManagedBrowserStateSnapshot | null>(null);
  const [browserTransferOnce, setBrowserTransferOnce] = useState(false);
  const [browserPopoutHost] = useState(() => new ManagedBrowserPopoutHost());
  const browserPopout = useSyncExternalStore(browserPopoutHost.subscribe, browserPopoutHost.read, browserPopoutHost.read);
  const browserDetached = browserPopout.phase === 'external' || browserPopout.phase === 'opening';
  useEffect(() => {
    if (!seatActive) return;
    return browserPopoutHost.attach();
  }, [browserPopoutHost, seatActive]);
  useEffect(() => {
    browserPopoutHost.configure({
      identityKey,
      sessionId: view === 'chat' ? chat.selected || undefined : undefined,
      // Collapse before the external store publishes 'inline', or the panel mounts and requests a new ticket.
      onPopupClosed: () => flushSync(() => setBrowserPanelOpen(false)),
      onDock: () => {
        setBrowserTransferOnce(true);
        setBrowserPanelOpen(true);
        setRightPaneTab('browser');
      },
    });
  }, [browserPopoutHost, identityKey, view, chat.selected]);
  useEffect(() => {
    if (!managedBrowserEnabled || !chat.selected || view !== 'chat') {
      setManagedBrowserState(null);
      return;
    }
    let cancelled = false;
    void api<{ instance: ManagedBrowserStateSnapshot | null }>(`/api/sessions/${encodeURIComponent(chat.selected)}/managed-browser`)
      .then(res => { if (!cancelled) setManagedBrowserState(res.instance); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [api, managedBrowserEnabled, chat.selected, view]);
  const workPanelVisible = workPanelOpen && !chatHiddenByMap;
  const assignDrawerOpen = chatDrawer === 'assign';
  const filesOpen = chatDrawer === 'files';
  const workPanelButton = useRef<HTMLButtonElement>(null);
  const assignButton = useRef<HTMLButtonElement>(null);
  const filesButton = useRef<HTMLButtonElement>(null);
  const mapControl = useRef<SituationMapHandle>(null);
  const toggleChatDrawer = (target: ChatDrawer) => {
    const next = chatDrawer === target ? null : target;
    setChatDrawer(next);
    if (next) {
      mapControl.current?.close();
      setBrowserPanelOpen(false);
    }
  };
  const handleMapOpen = useCallback(() => {
    setChatDrawer(null);
    setRightPaneTab('map');
  }, []);
  const toggleManagedBrowser = () => {
    if (!chat.selected) return;
    if (browserDetached && browserPopout.sessionId === chat.selected) {
      browserPopoutHost.focus();
      return;
    }
    if (browserPanelOpen && rightPaneTab === 'browser') {
      setBrowserPanelOpen(false);
      return;
    }
    setChatDrawer(null);
    setBrowserPanelOpen(true);
    setRightPaneTab('browser');
  };
  function toggleWorkPanel() {
    if (chatHiddenByMap) mapControl.current?.restoreChat(chatHiddenByMap === 'narrow');
    setWorkPanelOpen(!workPanelVisible);
  }
  function closeWorkPanel() {
    setWorkPanelOpen(false);
    workPanelButton.current?.focus();
  }
  const noteNavigation = chat.noteNavigation;
  const navigationRequest = useRef(0);
  const consumedSessionLink = useRef('');
  const consumedNewRoute = useRef('');
  const [routeRevision, setRouteRevision] = useState(0);
  const routeRevisionRef = useRef(0);
  const advanceRouteRevision = useCallback(() => { const revision = ++routeRevisionRef.current; setRouteRevision(revision); return revision; }, []);
  const directory=useTasks(!!identity,personalOnly ? chat.workspace?.taskSpaceId : /^\/tasks\/([^/]+)\/information$/.exec(location.pathname)?.[1] || chat.workspace?.taskSpaceId);
  const [taskPanel,setTaskPanel]=useState<{task?:TaskSpace;visibility:'public'|'private';startConversation?:boolean}>();
  const navigationWorkspaces:Workspace[]=identity ? directory.tasks.filter(task=>task.state==='active'&&!task.readOnly).map(task=>({id:chat.workspaces.find(w=>w.taskSpaceId===task.id)?.id || `task:${task.id}`,name:task.title,createdAt:task.createdAt,taskSpaceId:task.id,seatId})) : chat.workspaces;
  const taskFor=(id:string)=>directory.tasks.find(task=>task.id===(id.startsWith('task:') ? id.slice(5) : chat.workspaces.find(w=>w.id===id)?.taskSpaceId));
  const currentTask=taskFor(chat.workspaceId);
  const ownsPrivateSpace = (task?: TaskSpace) => task?.visibility === 'private' && task.state === 'active' && !task.readOnly && task.ownerSeatId === seatId && (!personalOnly || task.ownerUserId === identity?.userId);
  const taskMeta=identity ? Object.fromEntries(navigationWorkspaces.map(w=>[w.id,{visibility:taskFor(w.id)!.visibility,state:taskFor(w.id)!.state}])) : undefined;
  const refreshModelInfo = chat.refreshInfo;
  useEffect(() => { if (seatActive) void refreshModelInfo().catch(() => {}); }, [seatActive, refreshModelInfo]);
  const modelLeaveGuard = useRef<(() => boolean) | undefined>(undefined);
  const registerModelLeaveGuard = useCallback((guard: (() => boolean) | undefined) => {
    modelLeaveGuard.current = guard;
  }, []);
  const canLeaveModels = () => view !== 'models' || !modelLeaveGuard.current || modelLeaveGuard.current();
  const [capabilityWorkspaceId, setCapabilityWorkspaceId] = useState<string>();
  const [capabilityExpertId, setCapabilityExpertId] = useState<string>();
  const [informationTaskId,setInformationTaskId]=useState(() => personalOnly ? '' : informationTaskFromLocation());
  const informationTask = directory.tasks.find(task => task.id === informationTaskId);
  const [informationEntry,setInformationEntry]=useState(0);
  const continuous = useInformationQuery<ContinuousAccess>('/api/continuous/access', seatActive && !!identity && mapEnabled, 10000);
  const information = useInformationQuery<InformationCapabilities>('/api/information/access', seatActive && !!identity && !personalOnly, 10000);
  const previousRoute = useRef({ url: location.href, state: history.state });
  useLayoutEffect(() => {
    if (seatActive) previousRoute.current = { url: location.href, state: history.state };
  });
  useEffect(() => {
    if (!seatActive) return;
    const pop = (event: PopStateEvent) => {
      if (!window.dispatchEvent(new Event('axon:before-route-pop', { cancelable: true }))) {
        event.stopImmediatePropagation();
        return;
      }
      const id = personalOnly ? '' : informationTaskFromLocation();
      const destination = id ? 'task_information' : routeView(!!identity, canCollaborate, personalOnly, intelOnly);
      const query = new URLSearchParams(location.search);
      const target = query.get('session');
      const changingDraft = query.has('new') && (chat.selected || (query.get('workspace') ?? chat.workspaceId) !== chat.workspaceId);
      if (destination === 'chat' && ((target && target !== chat.selected) || changingDraft) && !guardMapNavigation()) {
        event.stopImmediatePropagation();
        history.pushState(previousRoute.current.state, '', previousRoute.current.url);
        return;
      }
      consumedSessionLink.current = '';
      advanceRouteRevision();
      navigationRequest.current++;
      noteNavigation();
      setInformationTaskId(id);
      setView(destination);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [seatActive, chat.selected, chat.workspaceId, noteNavigation, identity, canCollaborate, personalOnly, intelOnly, advanceRouteRevision]);
  const { loading: chatLoading, selected: chatSelected, activities: chatActivities, select: chooseChat } = chat;
  useEffect(() => {
    if (!seatActive || view !== 'chat' || chatLoading) return;
    const target = new URLSearchParams(location.search).get('session');
    if (target && target !== consumedSessionLink.current && chatActivities.some(item => item.id === target)) { consumedSessionLink.current = target; if (target !== chatSelected) chooseChat(target); }
  }, [seatActive, view, routeRevision, chatLoading, chatActivities, chatSelected, chooseChat]);
  const beginNew = chat.beginNew;
  useEffect(() => {
    const query = new URLSearchParams(location.search);
    if (!seatActive || view !== 'chat' || !query.has('new') || chatLoading) { if (!query.has('new')) consumedNewRoute.current = ''; return; }
    const route = `${routeRevision}:${location.pathname}${location.search}`;
    if (consumedNewRoute.current !== route) {
      consumedNewRoute.current = route;
      const requested = query.has('workspace') ? query.get('workspace') || '' : chat.workspaceId;
      beginNew(chat.workspaces.some(item => item.id === requested) ? requested : '');
      return;
    }
    if (chatSelected) history.replaceState(null, '', `${chatPath}?session=${encodeURIComponent(chatSelected)}`);
  }, [seatActive, view, routeRevision, chatLoading, chatSelected, chat.workspaceId, chat.workspaces, beginNew, chatPath]);
  const instructions = useInstructions();
  const workControl = useRef<WorkInboxHandle>(null);
  const [resources, setResources] = useState<Record<string, WorkspaceResources>>({});
  const [resourceErrors, setResourceErrors] = useState<Record<string, string>>({});
  const [resourceReload, setResourceReload] = useState(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [choosingNewSpace, setChoosingNewSpace] = useState(false);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const fileLimits = chat.info?.files;
  const composerReady = canCollaborate && !choosingNewSpace && !chat.loading && Boolean(chat.workspaceId) && (!identity||Boolean(currentTask)) && !currentTask?.readOnly && currentTask?.state!=='archived';
  const workspaceUploads = useWorkspaceUploads(chat.workspaceId, composerReady && Boolean(fileLimits?.enabled), fileLimits?.maxFileBytes || 0);
  const filesUploadStatus = workspaceUploads.uploads.some(item => item.status === 'failed') ? 'failed' : workspaceUploads.uploads.some(item => item.status === 'uploading') ? 'uploading' : 'idle';
  const attachmentItems = chat.attachments.all[chat.draftKey] || [];
  const blockedAttachments = attachmentItems.some(item => item.status !== 'ready');
  const uploadFiles = (files: File[]) => { if (composerReady && fileLimits?.enabled && chat.workspaceId) chat.attachments.add(chat.resolveDraftOwner(), chat.workspaceId, files, fileLimits); };
  const readyFiles = attachmentItems.filter(item => item.status === 'ready');

  const [compactionDetail, setCompactionDetail] = useState<{ sessionId: string; entryId: string }>();
  const [workspaceForm, setWorkspaceForm] = useState(false);
  const [managementSkills, setManagementSkills] = useState<SkillInfo[]>([]);
  useEffect(() => { let live = true; if (isAdministrator) void api<SkillInfo[]>('/api/admin/capabilities/authoring-skills').then(items => { if (live) setManagementSkills(items); }).catch(() => {}); return () => { live = false; }; }, [api, isAdministrator]);
  const [authoringManagement, setAuthoringManagement] = useState<Pick<AuthoringReceipt, 'kind' | 'targetId' | 'created' | 'draftDigest'>>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [creationError, setCreationError] = useState('');
  const [informationNavigationError, setInformationNavigationError] = useState<{ url: string; message: string }>();
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [workspaceCreating, setWorkspaceCreating] = useState(false);
  const workspaceCreatingRef = useRef(false);
  const currentResources = resources[chat.workspaceId];
  useEffect(() => {
    if (!canCollaborate || !chat.workspaceId) return;
    let current = true;
    const id = chat.workspaceId;
    api<WorkspaceResources>(`/api/workspaces/${encodeURIComponent(id)}/resources`).then(result => {
      if (current) { setResources(previous => ({ ...previous, [id]: result })); setResourceErrors(previous => ({ ...previous, [id]: '' })); }
    }).catch((error: unknown) => { if (current) setResourceErrors(previous => ({ ...previous, [id]: error instanceof Error ? error.message : '项目资料读取失败。' })); });
    return () => { current = false; };
  }, [api, canCollaborate,chat.workspaceId, resourceReload]);
  async function createWorkspace() {
    if (workspaceCreatingRef.current || !workspaceName.trim() || !guardMapNavigation()) return;
    workspaceCreatingRef.current = true; setWorkspaceCreating(true); setWorkspaceError('');
    try { await chat.createWorkspace(workspaceName.trim()); history.pushState(null, '', chatPath); consumedSessionLink.current = ''; navigationRequest.current++; setWorkspaceForm(false); setWorkspaceName(''); setSidebarOpen(false); setView('chat'); }
    catch (error) { setWorkspaceError(error instanceof Error ? error.message : '项目创建失败，请核对列表后重试。'); }
    finally { workspaceCreatingRef.current = false; setWorkspaceCreating(false); }
  }
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [newContent, setNewContent] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const dockFocus = useRef(false);
  const interactionFocusScope = useRef('');
  interactionFocusScope.current = `${seatActive}:${view}:${chat.selected}`;
  const scroll = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const [processChoices] = useState<ProcessChoices>(() => new Map());
  const positions = useRef<Record<string, { top: number; follow: boolean }>>({});
  const renderedScrollKey = useRef('');
  const scrollKey = chat.selected || `workspace:${chat.workspaceId}`;
  const composing = useRef(false);
  const referenceControl = useRef<ComposerReferenceHandle>(null);
  const [selectionError, setSelectionError] = useState('');
  const [referenceOpen, setReferenceOpen] = useState(false);
  const snapshot = chat.snapshots[chat.selected];
  const delegatable = useDelegatableAgents(seatActive && view === 'chat' ? chat.selected : undefined);
  const selectedActivity = chat.activities.find(session => session.id === chat.selected);
  const active = selectedActivity?.active || snapshot?.active;
  const backgroundJob = selectedActivity?.backgroundJob || snapshot?.backgroundJob;
  const [backgroundStopping, setBackgroundStopping] = useState(false);
  const busy = Boolean(active || backgroundJob || chat.pending || chat.creating);
  const browserLabel = [identity?.seatName, chat.workspace?.name, snapshot?.title].filter(Boolean).join(' / ');
  const loadingSession = Boolean(chat.selected && !snapshot);
  const waiting = active?.phase === 'waiting_answer' || active?.phase === 'waiting_confirmation';
  const messages = snapshot?.messages || [];
  const lastMessage = messages.at(-1);
  const error = chat.error || (snapshot?.lastResult?.status === 'failed' ? snapshot.lastResult.message || '本次回复未完成，请调整后重试。' : '');
  const picks = chat.composerSelections.all[chat.draftKey];
  const authoringDraft = isManagementSkill(picks?.skill?.id) || Boolean(picks?.authoring);
  const canSelectManagement = isAdministrator && ownsPrivateSpace(currentTask)
    && !loadingSession && !snapshot?.workItemId && !backgroundJob && (!snapshot?.expert || snapshot.expert.expertId === 'axon-general');
  const managementUnavailable = capabilityAccess.denied || capabilityAccess.data?.administrator === false
    || Boolean(currentTask && !ownsPrivateSpace(currentTask) || snapshot?.workItemId || backgroundJob || snapshot?.expert && snapshot.expert.expertId !== 'axon-general');
  useEffect(() => {
    if (authoringDraft && managementUnavailable) {
      chat.composerSelections.setSkill(chat.draftKey);
      return;
    }
    // Upgrade only the user's unsent legacy mode selection into a visible real Skill.
    if (!canSelectManagement || !picks?.authoring || picks.skill || !managementSkills.length) return;
    const intent = picks.authoring, method = managementSkills.find(item => item.id === (intent.kind === 'expert' ? 'expert-manager' : 'skill-creator'));
    if (!method) return;
    chat.composerSelections.setSkill(chat.draftKey, method);
    if (intent.targetId) chat.composerSelections.setAuthoring(chat.draftKey, intent);
  }, [authoringDraft, managementUnavailable, canSelectManagement, picks, managementSkills, chat.composerSelections, chat.draftKey]);
  const richDraft = Boolean(selectionError || chat.browser.attached || chat.browser.picking || attachmentItems.length || hasSelections(picks));
  const sources = mapEnabled ? picks?.contextRefs ?? [] : [];
  const annotations = mapEnabled ? picks?.annotationRefs ?? [] : [];
  const queue = snapshot?.inputQueue;
  const intakeWorking = chat.inputQueue.working[chat.selected];
  const intakeUncertain = chat.inputQueue.operations[chat.selected];
  const canQueueBase = Boolean(composerReady && snapshot?.expert?.availability.available !== false && active && !backgroundJob && active.status !== 'stopping' && snapshot?.active?.requestId === active.requestId && queue?.requestId === active.requestId && queue.available && !richDraft && !intakeWorking && !intakeUncertain);
  const canQueue = canQueueBase && Boolean(chat.draft.trim());
  const pendingInputs = (queue?.items || []).filter(item => item.status === 'pending');
  const legacyAuthoringPending = Boolean(picks?.authoring && picks.skill?.id !== (picks.authoring.kind === 'expert' ? 'expert-manager' : 'skill-creator'));
  const modelReady = Boolean(chat.selected || chat.modelPreference.preference || chat.defaultModelResolution?.source === 'draft');
  const methodSelectionConflict = isManagementSkill(picks?.skill?.id) && Boolean(picks?.agents?.length || picks?.contextRefs?.length || picks?.annotationRefs?.length);
  const canSendBase = !selectionError && !chat.browser.picking && !methodSelectionConflict && (!authoringDraft || canSelectManagement) && !legacyAuthoringPending && composerReady && snapshot?.expert?.availability.available !== false && !busy && !intakeWorking && !intakeUncertain && !loadingSession && !chat.loading && Boolean(chat.info) && modelReady && isUsableModel(chat.selectedModel) && !chat.modelSaving && !chat.modelsError && !chat.modelError && !snapshot?.recoveryWarning && !blockedAttachments;
  const canSend = canSendBase && hasIntent(chat.draft, picks);
  const voiceSendMode: VoiceAutoSendMode = canQueueBase ? 'queue' : canSendBase ? 'send' : 'disabled';
  let modelUnavailableNotice = '';
  if (!chat.loading && !loadingSession && chat.models && !chat.modelsError && !isUsableModel(chat.selectedModel)) {
    const model = chat.selectedModel;
    if (!model && (chat.selected || chat.defaultModelResolution?.source === 'draft')) modelUnavailableNotice = '当前模型已删除，请在下方改选其他可用模型。草稿会保留。';
    else if (!model?.configured) modelUnavailableNotice = chat.models.models.some(isUsableModel) ? '当前模型尚未配置，请在下方选择一个可用模型。'
      : modelSettingsAvailable ? '模型尚未配置，请在侧栏的“模型管理”中完成配置后开始对话。' : '模型尚未配置，请联系管理员席完成配置。';
    else if (!model.contextReady) modelUnavailableNotice = modelSettingsAvailable ? '请在侧栏的“模型管理”中补齐模型的上下文容量与输出能力，草稿会保留。'
      : '当前模型参数尚未完整配置，请选择其他可用模型或联系管理员席。';
    else modelUnavailableNotice = '当前模型已停用或尚未开放，请在下方改选其他可用模型。草稿会保留。';
  }
  const canRecoverModel = Boolean(chat.selected && composerReady && !busy && !loadingSession && !chat.modelSaving && !snapshot?.recoveryWarning
    && chat.modelPreference.preference && isUsableModel(chat.baseDefaultModel.model));
  // A pending question/confirmation occupies the composer; drafts, attachments and the queue stay intact.
  const currentCard = canCollaborate && view === 'chat' ? currentInteraction(snapshot) : undefined;
  const prediction = usePromptSuggestion({
    sessionId: chat.selected, modelId: chat.selectedModelId, snapshot, completed: chat.completedForeground,
    enabled: suggestionPreference.enabled, identityActive: seatActive, active: seatActive && view === 'chat', draft: chat.draft, setDraft: chat.setDraft, textarea,
    ready: Boolean(composerReady && chat.selected && !busy && !loadingSession && !intakeWorking && !intakeUncertain && !pendingInputs.length
      && !richDraft && !currentCard && isUsableModel(chat.selectedModel) && !chat.modelSaving
      && !chat.modelsError && !chat.modelError && !snapshot?.recoveryWarning && snapshot?.expert?.availability.available !== false
      && selectedActivity?.lastResult?.requestId === snapshot?.lastResult?.requestId && selectedActivity?.lastResult?.status === 'succeeded'),
    invalidated: Boolean(busy || richDraft || currentCard || pendingInputs.length || intakeWorking || intakeUncertain || currentTask?.readOnly
      || currentTask?.state === 'archived' || selectedActivity?.lastResult?.status && selectedActivity.lastResult.status !== 'succeeded'
      || selectedActivity?.lastResult?.requestId && snapshot?.lastResult?.requestId && selectedActivity.lastResult.requestId !== snapshot.lastResult.requestId),
    blocked: Boolean(referenceOpen || sidebarOpen || workspaceForm || settingsOpen || taskPanel || compactionDetail || authoringManagement || draggingFiles),
  });
  const workActivity = useWorkActivity({ sessionId: chat.selected, modelId: chat.selectedModelId, activities: chat.activities,
    identityActive: seatActive && canCollaborate, visible: seatActive && view === 'chat' && workPanelVisible, enabled: workActivityPreference.enabled });
  const voice = useVoiceInput({
    enabled: !companion && Boolean(chat.info?.speech?.enabled),
    maxDurationSec: chat.info?.speech?.maxDurationSec,
    scope: `${chat.draftKey}:${view}:${seatActive}:${Boolean(currentCard)}`,
    composerReady,
    textarea,
    draft: chat.draft,
    setDraft: chat.setDraft,
    onEdit: prediction.edit,
    onAutoSend: () => {
      if (canQueueBase) void chat.inputQueue.submit(chat.selected, 'followUp');
      else if (canSendBase && (chat.selected || guardMapNavigation())) void chat.send();
    },
    onDisabled: () => { void chat.refreshInfo().catch(() => {}); },
  });
  const voiceShortcutsRef = useRef({
    status: voice.status,
    sendMode: voiceSendMode,
    finish: voice.finish,
    finishAndSend: voice.finishAndSend,
    cancel: voice.cancel,
  });
  useEffect(() => {
    voiceShortcutsRef.current = {
      status: voice.status,
      sendMode: voiceSendMode,
      finish: voice.finish,
      finishAndSend: voice.finishAndSend,
      cancel: voice.cancel,
    };
  });
  useEffect(() => {
    if (!seatActive || view !== 'chat' || voice.status === 'idle') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || composing.current || event.keyCode === 229) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector('dialog[open]')) return;
      const target = event.target;
      if (target instanceof HTMLElement && target !== textarea.current && target.matches('input, select, textarea, [contenteditable=""], [contenteditable="true"]')) return;
      const current = voiceShortcutsRef.current;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (current.status === 'recording') current.finish();
        else current.cancel();
        return;
      }
      if (event.key === 'Enter') {
        if (target instanceof HTMLElement && target.closest('button')) return;
        event.preventDefault();
        event.stopPropagation();
        if (current.status === 'recording') {
          if (current.sendMode !== 'disabled') current.finishAndSend();
          else current.finish();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [seatActive, view, voice.status]);
  const approvalPicker = <ApprovalModePicker compact={companion} key={`mode:${chat.draftKey}:${seatActive}:${view}`} value={chat.selectedApprovalMode} disabled={!composerReady || busy || loadingSession || chat.approvalModeSaving} saving={chat.approvalModeSaving} choose={mode => { void chat.chooseApprovalMode(mode); }} />;
  const composerControl = backgroundJob ? <button type="button" className="stop-button" disabled={backgroundStopping} onClick={() => void stopBackground()}><Square size={13} aria-hidden="true" />{backgroundStopping ? '正在停止' : backgroundJob.status === 'queued' ? '取消排队' : '停止后台分析'}</button>
    : busy ? <button type="button" className="stop-button composer-stop" aria-label={active?.status === 'stopping' ? '正在停止' : '停止回复'} title={active?.status === 'stopping' ? '正在停止' : '停止回复'} disabled={!active || snapshot?.active?.requestId !== active.requestId || active.status === 'stopping'} onClick={() => void chat.cancel()}><Square size={13} fill="currentColor" aria-hidden="true" /></button>
    : <button type="submit" className="send-button" aria-label="发送消息" disabled={!canSend}><ArrowUp size={20} aria-hidden="true" /></button>;

  useEffect(() => {
    const input = textarea.current;
    if (input) { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 180)}px`; }
  }, [chat.draft, currentCard?.interactionId]);
  const markRead = chat.markRead;
  const selectedId = chat.selected;
  const loading = chat.loading;
  useHandoffTarget({
    enabled: !companion && seatActive && view === 'chat' && !loading && !loadingSession && !settingsOpen && (!selectedId || !!snapshot),
    sessionId: selectedId, workspaceId: chat.workspaceId, draft: chat.draft, setDraft: chat.setDraft,
  });
  const result = snapshot?.lastResult;
  const readableResultId = !snapshot?.active && !selectedActivity?.active && !backgroundJob && result?.status === 'succeeded'
    && selectedActivity?.lastResult?.requestId === result.requestId && selectedActivity.lastResult.status === 'succeeded' ? result.requestId : undefined;
  const markVisibleRead = useCallback(() => {
    const element = scroll.current;
    if (!readableResultId || !seatActive || view !== 'chat' || sidebarOpen || workspaceForm || settingsOpen || taskPanel || compactionDetail || loading || loadingSession || !element || !element.getClientRects().length || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= 32) markRead(selectedId, readableResultId);
  }, [readableResultId, seatActive, view, sidebarOpen, workspaceForm, settingsOpen, taskPanel, compactionDetail, loading, selectedId, markRead, loadingSession]);
  const alignScroll = useCallback(() => {
    if (!seatActive) return;
    if (view !== 'chat') { renderedScrollKey.current = ''; return; }
    const element = scroll.current;
    if (!element || !element.getClientRects().length || loadingSession || chat.loading) return;
    const returning = renderedScrollKey.current !== scrollKey;
    if (returning) {
      const position = positions.current[scrollKey];
      follow.current = position?.follow ?? true;
      element.scrollTop = follow.current ? element.scrollHeight : (position?.top ?? 0);
      renderedScrollKey.current = scrollKey;
    } else if (follow.current) element.scrollTop = element.scrollHeight;
    positions.current[scrollKey] = { top: element.scrollTop, follow: follow.current };
    const frame = requestAnimationFrame(() => {
      if (returning || follow.current) setNewContent(false);
      else if (busy) setNewContent(true);
      markVisibleRead();
    });
    return () => cancelAnimationFrame(frame);
  }, [seatActive, scrollKey, view, loadingSession, chat.loading, busy, markVisibleRead]);
  useLayoutEffect(alignScroll, [alignScroll, messages.length, lastMessage?.text, lastMessage?.content, snapshot?.interactions, snapshot?.fileOutputs, snapshot?.subagents]);
  useEffect(() => {
    const element=scroll.current;if(!element || view!=='chat')return;
    const observer=new ResizeObserver(()=>{
      if(!element.getClientRects().length || renderedScrollKey.current!==scrollKey)return;
      const position=positions.current[scrollKey];
      element.scrollTop=follow.current?element.scrollHeight:(position?.top ?? element.scrollTop);
      markVisibleRead();
    });
    observer.observe(element);return()=>observer.disconnect();
  },[view,scrollKey,markVisibleRead]);
  useEffect(() => {
    window.addEventListener('focus', markVisibleRead);
    document.addEventListener('visibilitychange', markVisibleRead);
    return () => { window.removeEventListener('focus', markVisibleRead); document.removeEventListener('visibilitychange', markVisibleRead); };
  }, [markVisibleRead]);
  useEffect(() => {
    const desktop = matchMedia('(min-width: 768px)');
    const resize = () => { if (desktop.matches) setSidebarOpen(false); };
    desktop.addEventListener('change', resize);
    return () => desktop.removeEventListener('change', resize);
  }, []);
  useEffect(() => { if (sidebarOpen) closeButton.current?.focus(); }, [sidebarOpen]);
  useEffect(() => {
    if (!sidebarOpen || workspaceForm || settingsOpen || taskPanel || compactionDetail) return;
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setSidebarOpen(false); requestAnimationFrame(() => menuButton.current?.focus()); }
      if (event.key !== 'Tab') return;
      const items = Array.from(sidebar.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], summary, select, input') || []).filter(item => item.getClientRects().length > 0);
      if (!items?.length) return;
      const first = items[0]; const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', keyboard);
    return () => document.removeEventListener('keydown', keyboard);
  }, [sidebarOpen, workspaceForm, settingsOpen, taskPanel, compactionDetail]);

  function closeSidebar() { setSidebarOpen(false); requestAnimationFrame(() => menuButton.current?.focus()); }
  function submitComposer() {
    if (canQueue) void chat.inputQueue.submit(chat.selected, 'followUp');
    else if (canSend && (chat.selected || guardMapNavigation())) void chat.send();
  }
  function suggest(text: string) { if (!choosingNewSpace) { chat.setDraft(text); textarea.current?.focus(); } }
  const rememberPosition = useCallback(() => {
    if (view === 'chat' && scroll.current?.getClientRects().length && !loadingSession) positions.current[scrollKey] = { top: scroll.current.scrollTop, follow: follow.current };
  }, [view, loadingSession, scrollKey]);
  const onReadSubagent = useCallback(() => { follow.current = false; rememberPosition(); }, [rememberPosition]);
  const canAutoCollapse = useCallback(() => seatActive && view === 'chat' && Boolean(scroll.current?.getClientRects().length)
    && (renderedScrollKey.current === scrollKey ? follow.current : (positions.current[scrollKey]?.follow ?? true))
    && !document.querySelector('dialog[open]'), [seatActive, view, scrollKey]);
  const openAuthoringReceipt = useCallback((receipt: AuthoringReceipt) => {
    if (receipt.sessionId === selectedId) setAuthoringManagement(receipt);
  }, [selectedId]);
  function enterWorkspace(id: string) {
    if (personalOnly) { void enterPersonalWorkspace(id); return; }
    if (identity) { const task = taskFor(id); if (task) showTaskInformation(task.id, 'description'); return; }
    if (id !== chat.workspaceId && !guardMapNavigation()) return;
    navigationRequest.current++; rememberPosition();
    const target = chat.selectWorkspace(id);
    const url = target ? `${chatPath}?session=${encodeURIComponent(target)}` : chatPath;
    if (location.pathname + location.search !== url || view !== 'chat') history.pushState(null, '', url);
    setView('chat'); setSidebarOpen(false);
    if (sidebarOpen || view !== 'chat') requestAnimationFrame(() => textarea.current?.focus());
  }
  async function enterPersonalWorkspace(targetId: string) {
    const navigation = ++navigationRequest.current;
    rememberPosition(); setCreationError('');
    let id = targetId;
    try {
      if (id.startsWith('task:')) {
        const workspace = await api<Workspace>(`/api/tasks/${encodeURIComponent(id.slice(5))}/workspace`, {});
        id = workspace.id; await chat.refreshActivity();
      }
      if (navigation !== navigationRequest.current) return;
      const target = chat.selectWorkspace(id);
      history.pushState(null, '', target ? `${chatPath}?session=${encodeURIComponent(target)}` : chatPath);
      setView('chat'); setSidebarOpen(false);
    } catch (reason) { if (navigation === navigationRequest.current) setCreationError(reason instanceof Error ? reason.message : '个人空间暂时无法打开，请重试。'); }
  }
  function returnToChat() {
    if (view === 'chat') return;
    if (!canLeaveModels()) throw new Error('已取消返回对话。');
    if (chat.selected) {
      history.pushState(null, '', '/?session=' + encodeURIComponent(chat.selected));
      navigationRequest.current++;
      rememberPosition();
      setView('chat');
      setSidebarOpen(false);
      return;
    }
    const url = `/?new&workspace=${encodeURIComponent(chat.workspaceId)}`;
    consumedNewRoute.current = `${advanceRouteRevision()}:${url}`;
    history.pushState(null, '', url);
    navigationRequest.current++;
    setView('chat');
    setSidebarOpen(false);
  }
  function selectSession(id: string) {
    if (id !== chat.selected && !guardMapNavigation()) return;
    history.pushState(null, '', `${chatPath}?session=${encodeURIComponent(id)}`);
    navigationRequest.current++;
    rememberPosition(); setView('chat'); chat.select(id); setSidebarOpen(false);
    if (sidebarOpen || view !== 'chat') requestAnimationFrame(() => textarea.current?.focus());
  }
  function showWork(id?: string, assignWorkspaceId?: string) {
    navigationRequest.current++; chat.noteNavigation(); rememberPosition(); setView('work'); setSidebarOpen(false);
    if(canCollaborate)workControl.current?.open(id, assignWorkspaceId);
  }
  async function stopBackground() {
    if (!backgroundJob || backgroundStopping) return;
    setBackgroundStopping(true);
    try { await api(`/api/background/jobs/${encodeURIComponent(backgroundJob.id)}/cancel`, { revision: backgroundJob.revision }); await chat.refresh(chat.selected); await chat.refreshActivity(); }
    catch (reason) { setCreationError(reason instanceof Error ? reason.message : '停止未完成，请查询状态。'); }
    finally { setBackgroundStopping(false); }
  }
  function showInformation() {
    if (view === 'information') return;
    navigationRequest.current++; chat.noteNavigation(); rememberPosition(); setView('information'); setSidebarOpen(false); history.pushState(null, '', `/overview?tab=${!canCollaborate?'events':identity?.viewWorkOverview ? 'work' : continuous.data?.canRead ? 'assessments' : 'events'}`); window.dispatchEvent(new PopStateEvent('popstate'));
  }
  function showScenarioDirector() {
    navigationRequest.current++; chat.noteNavigation(); rememberPosition(); setView('scenario_director'); setSidebarOpen(false);
    history.pushState(null, '', '/director');
    requestAnimationFrame(()=>document.getElementById(domId('scenario-director'))?.focus());
  }
  function returnToWork() {
    navigationRequest.current++; chat.noteNavigation(); rememberPosition(); setView('work'); setSidebarOpen(false);
    history.pushState(null, '', '/work');
  }
  function showTaskInformation(taskId: string, tab = 'information') {
    if (personalOnly) { const task = directory.tasks.find(item => item.id === taskId); if (task) setTaskPanel({task,visibility:'private'}); return; }
    directory.refresh();
    navigationRequest.current++; chat.noteNavigation(); rememberPosition(); setInformationTaskId(taskId); setInformationEntry(value=>value+1); setView('task_information'); setSidebarOpen(false);
    history.pushState(null, '', `/tasks/${encodeURIComponent(taskId)}/information?tab=${tab}`);
    requestAnimationFrame(()=>document.getElementById(domId('task-information'))?.focus());
  }
  const taskStarting = useRef(false);
  const [startingTask, setStartingTask] = useState('');
  const [taskStartErrors, setTaskStartErrors] = useState<Record<string, string>>({});
  async function startTaskConversation(taskId: string) {
    if(!canCollaborate)return;
    const task = directory.tasks.find(item => item.id === taskId);
    const key = `task-home:${taskId}`;
    if (taskStarting.current || chat.creating || !task || task.state === 'archived' || task.readOnly || !chat.drafts[key]?.trim()) return;
    if (!guardMapNavigation()) return;
    const navigation = navigationRequest.current;
    const url = location.pathname + location.search;
    taskStarting.current = true; setStartingTask(taskId);
    setTaskStartErrors(previous => ({ ...previous, [taskId]: '' }));
    try {
      const workspace = await api<Workspace>(`/api/tasks/${encodeURIComponent(taskId)}/workspace`, {});
      await chat.refreshActivity();
      const id = await chat.create(workspace.id, undefined, { draftKey: key, navigate: false });
      if (!id) throw new Error('创建对话未完成，问题已保留。请核对会话列表后重试。');
      // The task draft has its own owner; existing conversation and workspace drafts stay intact.
      if (navigation === navigationRequest.current && url === location.pathname + location.search) selectSession(id);
      void chat.send(id);
    } catch (reason) {
      setTaskStartErrors(previous => ({ ...previous, [taskId]: reason instanceof Error ? reason.message : '准备对话失败，问题已保留，请重试。' }));
    } finally { taskStarting.current = false; setStartingTask(''); }
  }
  async function openInformationSession(id: string) {
    if(!canCollaborate){setCreationError('当前席位不能进入业务会话。');return;}
    const captured = ++navigationRequest.current;
    const originUrl = location.pathname + location.search;
    setInformationNavigationError(undefined);
    const current = () => captured === navigationRequest.current && originUrl === location.pathname + location.search;
    try { const session = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(id)}`); chat.adopt(session); await chat.refreshActivity(); if (current()) selectSession(id); }
    catch (reason) {
      if (!current()) return;
      const message = reason instanceof Error ? reason.message : '会话读取失败。';
      if (originUrl.startsWith('/overview')) setInformationNavigationError({ url: originUrl, message });
      else setCreationError(message);
    }
  }
  async function preparedAnalysis(action: BackgroundAction, originCurrent: () => boolean, sendNow = false): Promise<boolean> {
    if (!canCollaborate || !action.sessionId || !action.workspaceId || action.status !== 'completed') return false;
    if (action.sessionId !== chat.selected && !guardMapNavigation()) return false;
    const captured = navigationRequest.current;
    const current = () => captured === navigationRequest.current && originCurrent();
    const session = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(action.sessionId)}`);
    if (!current()) return false;
    await chat.refreshActivity();
    if (!current()) return false;
    chat.adopt(session);
    let freshDraft = false;
    if (!action.jobId && !session.messages.length && !session.active && !session.lastResult && !chat.hasDraft(session.id)) {
      const resources = action.selection?.skill ? await api<WorkspaceResources>(`/api/workspaces/${encodeURIComponent(action.workspaceId)}/resources`) : undefined;
      const roles = action.selection?.agent ? await api<DelegatableAgent[]>(delegatableAgentsPath(session.id)) : undefined;
      if (!current()) return false;
      const skill = resources?.skills.find(item => item.id === action.selection?.skill?.id);
      const role = roles?.find(item => item.agent.name === action.selection?.agent?.name && item.agent.hash === action.selection.agent.hash);
      if (!chat.hasDraft(session.id)) {
        if (action.selection?.skill && !skill) throw new Error('所选 Skill 已不可用，未发送消息。请核对后重新选择。');
        if (action.selection?.agent && !role) throw new Error('所选 Agent 已不可用，未发送消息。请核对后重新选择。');
        freshDraft = chat.prepareDraft(session.id, action.draft || '');
        if (freshDraft) {
          if (skill && action.selection?.skill) chat.composerSelections.setSkill(session.id, { ...skill, hash: action.selection.skill.hash });
          if (role) chat.composerSelections.setAgents(session.id, [{ ...role.agent, displayName: role.name }]);
          for (const file of action.fileRefs || []) chat.attachments.reference(session.id, action.workspaceId, { ...file, name: file.name || file.path.split('/').at(-1) || file.path }, fileLimits?.maxAttachments || 20);
        }
      }
    }
    directory.refresh();
    selectSession(session.id);
    // Only the new explicit send action starts a request. Query/reopen never replays it.
    if (sendNow && freshDraft) void chat.send(session.id);
    return freshDraft;
  }
  async function newChat(intent?: DraftAuthoringIntent, preferredWorkspaceId?: string) {
    if (!canCollaborate || intent && !isAdministrator || chat.creating || choosingNewSpace) return;
    const eligible = navigationWorkspaces.filter(item => intent ? ownsPrivateSpace(taskFor(item.id)) : !item.id.startsWith('task:') && taskMeta?.[item.id]?.state !== 'archived');
    const target = preferredWorkspaceId || (eligible.some(item => item.id === chat.workspaceId) ? chat.workspaceId : eligible[0]?.id || '');
    const owner = `workspace:${target.startsWith('task:') ? '' : target}`;
    const existing = chat.composerSelections.current(owner);
    if (intent && (chat.drafts[owner]?.trim() || chat.attachments.current(owner).length || hasSelections(existing))
      && !confirm(`这个空间有未发送的草稿。保留正文和附件，并将本条消息用于${intent.targetId ? '修改' : '创建'}${intent.kind === 'expert' ? '专家' : '技能'}${intent.targetName ? '「' + intent.targetName + '」' : ''}？`)) return;
    if (!guardMapNavigation()) return;
    rememberPosition(); let navigation = ++navigationRequest.current;
    chat.beginNew(target.startsWith('task:') ? '' : target); setView('chat'); setSidebarOpen(false); setCreationError('');
    const url = `${chatPath}?new&workspace=${encodeURIComponent(target.startsWith('task:') ? '' : target)}`;
    consumedNewRoute.current = `${advanceRouteRevision()}:${url}`;
    history.pushState(null, '', url); consumedSessionLink.current = '';
    let selectedWorkspace = target;
    if (target.startsWith('task:')) { const prepared = await chooseDraftSpace(target, false); if (!prepared) return; selectedWorkspace = prepared; navigation = navigationRequest.current; }
    if (intent) {
      setChoosingNewSpace(true);
      try {
        const available = managementSkills.length ? managementSkills : await api<SkillInfo[]>('/api/admin/capabilities/authoring-skills');
        if (navigation !== navigationRequest.current) return;
        const method = available.find(item => item.id === (intent.kind === 'expert' ? 'expert-manager' : 'skill-creator'));
        if (!method) throw new Error('管理 Skill 暂不可用，请重新读取能力中心后重试。');
        setManagementSkills(available); const destination = `workspace:${selectedWorkspace}`;
        chat.composerSelections.setSkill(destination, method);
        if (intent.targetId) chat.composerSelections.setAuthoring(destination, intent);
      } catch (error) { setCreationError(error instanceof Error ? error.message : '创建 Skill 读取失败，请重试。'); }
      finally { setChoosingNewSpace(false); }
    }
    requestAnimationFrame(() => { if (!document.querySelector('dialog[open]')) textarea.current?.focus(); });
  }
  async function chooseDraftSpace(target: string, protect = true, createdPrivate = false) {
    if (choosingNewSpace) return;
    if (target === chat.workspaceId) return target;
    const source = chat.composerSelections.current(chat.draftKey);
    if (protect && (chat.draft.trim() || attachmentItems.length || hasSelections(source)) && !confirm('当前草稿和附件会保留在原空间。切换到另一个空间？')) return;
    const navigation = ++navigationRequest.current; setChoosingNewSpace(true); setCreationError('');
    try {
      let id = target;
      if (id.startsWith('task:')) { const workspace = await api<Workspace>(`/api/tasks/${encodeURIComponent(id.slice(5))}/workspace`, {}); id = workspace.id; await chat.refreshActivity(); }
      if (navigation !== navigationRequest.current) return;
      if (!guardMapNavigation()) return;
      const destination = `workspace:${id}`;
      const current = chat.composerSelections.current(destination);
      const emptyDestination = !chat.drafts[destination]?.trim() && !chat.attachments.current(destination).length && !hasSelections(current);
      if (emptyDestination && source.skill && isAdministrator && isManagementSkill(source.skill.id) && (ownsPrivateSpace(taskFor(target)) || createdPrivate)) {
        chat.composerSelections.setSkill(destination, source.skill);
        if (source.authoring?.targetId) chat.composerSelections.setAuthoring(destination, source.authoring);
      }
      chat.beginNew(id); const url = `${chatPath}?new&workspace=${encodeURIComponent(id)}`; consumedNewRoute.current = `${routeRevisionRef.current}:${url}`; history.replaceState(null, '', url); requestAnimationFrame(() => textarea.current?.focus()); return id;
    } catch (error) { setCreationError(error instanceof Error ? error.message : '空间准备失败，请重试。'); }
    finally { setChoosingNewSpace(false); }
  }
  function showMapPage(href = '/situation') { if (!mapEnabled) return; navigationRequest.current++;chat.noteNavigation();rememberPosition();history.pushState(null,'',href);setView('situation');advanceRouteRevision();setSidebarOpen(false); }
  const {mapCatalog, mapConfig, mapToolbarTarget, setMapToolbarTarget, referenceMapObject, referenceAnnotation, deriveAnnotations, mapConversationPanel} =
    useSituationConversation({
      enabled: mapEnabled, active: seatActive, canCollaborate, view, busy, chat,
      navigationRequestRef: navigationRequest, navigationWorkspaces, informationTaskId, selectSession,
      focusComposer: () => textarea.current?.focus(), onError: setCreationError,
    });

  const annotationTaskId=view==='task_information'?informationTaskId:view==='chat'?currentTask?.id || chat.workspace?.taskSpaceId || '':'';
  const annotationTask=view==='task_information'?informationTask:currentTask;
  const situationRoute = view === 'situation' ? readSituationRoute(location, canCollaborate) : undefined;
  const contentHasHeading = ['work', 'task_information', 'scenario_director', 'capabilities', 'models', 'not_found'].includes(view);
  const globalMap = situationRoute?.kind === 'global';
  function showCapabilities(workspaceId?: string, expertId?: string) {
    navigationRequest.current++; chat.noteNavigation(); rememberPosition();
    setCapabilityWorkspaceId(workspaceId); setCapabilityExpertId(expertId);
    setView('capabilities'); setSidebarOpen(false);
    history.pushState(null, '', '/capabilities');
    requestAnimationFrame(() => document.getElementById(domId('capability-center'))?.focus());
  }
  function showModels() {
    navigationRequest.current++; chat.noteNavigation(); rememberPosition();
    setView('models'); setSidebarOpen(false);
    history.pushState(null, '', '/models');
    requestAnimationFrame(() => document.getElementById(domId('model-management'))?.focus());
  }
  async function applyLibrarySkill(workspaceId: string, skill: import('../contracts/index').SkillInfo) {
    if (!canCollaborate || !chat.workspaces.some(workspace => workspace.id === workspaceId)) throw new Error('当前空间不可访问，请重新选择。');
    const navigation = navigationRequest.current;
    const selected = chat.selectedForWorkspace(workspaceId);
    if (selected) { const value = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(selected)}`); if (value.active) throw new Error('该对话正在执行，请等待完成后选择技能。'); }
    if (navigation !== navigationRequest.current) throw new Error('页面位置已变化，请在当前空间重新选择技能。');
    if (workspaceId !== chat.workspaceId && !guardMapNavigation()) throw new Error('已取消切换工作区。');
    navigationRequest.current++; rememberPosition(); chat.selectWorkspace(workspaceId);
    chat.composerSelections.setSkill(selected || `workspace:${workspaceId}`, skill);
    setView('chat'); setSidebarOpen(false);
    history.pushState(null, '', selected ? `${chatPath}?session=${encodeURIComponent(selected)}` : chatPath);
  }
  async function applyLibraryConnector(workspaceId: string, connector: ConnectorSummary) {
    if (!canCollaborate || !chat.workspaces.some(workspace => workspace.id === workspaceId)) throw new Error('当前空间不可访问，请重新选择。');
    const navigation = navigationRequest.current;
    const selected = chat.selectedForWorkspace(workspaceId);
    if (selected) { const value = await api<SessionSnapshot>(`/api/sessions/${encodeURIComponent(selected)}`); if (value.active || value.backgroundJob) throw new Error('该对话正在执行，请等待完成后选择连接器。'); }
    if (navigation !== navigationRequest.current) throw new Error('页面位置已变化，请在当前空间重新选择连接器。');
    const owner = selected || `workspace:${workspaceId}`;
    const refs = chat.composerSelections.current(owner).connectorRefs || [];
    if (refs.length >= 8 && !refs.some(ref => ref.connectorId === connector.connectorId)) throw new Error('每条消息最多引用 8 个连接器。');
    if (workspaceId !== chat.workspaceId && !guardMapNavigation()) throw new Error('已取消切换工作区。');
    navigationRequest.current++; rememberPosition(); chat.selectWorkspace(workspaceId);
    chat.composerSelections.setConnectorRefs(owner, [...refs.filter(ref => ref.connectorId !== connector.connectorId), connector]);
    setView('chat'); setSidebarOpen(false);
    history.pushState(null, '', selected ? `${chatPath}?session=${encodeURIComponent(selected)}` : chatPath);
  }
  async function copyManagedSkill(sourceSkillId: string) {
    const action = sessionAction(storageKey('skill-create'), { sourceSkillId });
    try {
      const value = await api<import('../contracts/skills').ManagedSkillDetail>('/api/admin/capabilities/skills', { sourceSkillId, clientActionId: action.id });
      action.complete(); setAuthoringManagement({ kind: 'skill', targetId: value.skill.skillId, created: false, draftDigest: value.draft?.packageDigest || '' });
    } catch (error) { setCreationError(error instanceof Error ? error.message : '复制技能未完成，请核对目录。'); }
  }
  async function createExpertChat(targetWorkspaceId: string, selection: Required<Pick<ExpertSessionSelection, 'expertRef' | 'expectedDigest'>>) {
    const navigation = navigationRequest.current;
    let workspaceId = targetWorkspaceId;
    if (workspaceId.startsWith('task:')) {
      const workspace = await api<Workspace>(`/api/tasks/${encodeURIComponent(workspaceId.slice(5))}/workspace`, {});
      workspaceId = workspace.id;
      await chat.refreshActivity();
    }
    if (navigation !== navigationRequest.current || !guardMapNavigation()) return;
    const session = await chat.submitSession({ workspaceId, ...selection }, 'expert');
    // Keep later navigation and all existing drafts/attachments in their original conversation.
    if (navigation === navigationRequest.current) selectSession(session.id);
  }

  const application = <div className={`app-shell${companion ? ' browser-companion' : ''}${sidebarCollapsed ? ' sidebar-collapsed' : ''}`} onPointerDownCapture={event => { if (!(event.target instanceof Element) || !event.target.closest('.composer-dock')) dockFocus.current = false; }}>
    <a className="skip-link" href={`#${domId(!canCollaborate&&['work','chat'].includes(view)?'business-forbidden':view === 'chat' ? 'conversation' : view === 'work' ? 'workbench' : view === 'information' ? 'information-center' : view === 'scenario_director' ? 'scenario-director' : view === 'capabilities' ? 'capability-center' : view === 'models' ? 'model-management' : 'task-information')}`}>{view === 'chat' ? '跳至对话' : view === 'work' ? '跳至工作待办' : view === 'information' ? '跳至工作总览' : view === 'task_information' ? '跳至任务详情' : view === 'scenario_director' ? '跳至导演台' : view === 'capabilities' ? '跳至能力中心' : view === 'models' ? '跳至模型管理' : '跳至相关信息'}</a>
    {sidebarOpen && <button className="sidebar-scrim" aria-label="关闭会话列表" onClick={closeSidebar} tabIndex={-1} />}
    {!companion && <ApplicationSidebar id={domId('sidebar')} sidebarRef={sidebar} closeButtonRef={closeButton} open={sidebarOpen} collapsed={sidebarCollapsed} toggleCollapsed={() => setSidebarCollapsed(value => !value)} close={closeSidebar} settingsOpen={settingsOpen} openSettings={() => setSettingsOpen(true)}>
      {!identity && seats.length > 0 && <label className="test-seat-selector">测试席位<select aria-label="测试席位" value={seatId} onChange={event => { if (guardMapNavigation(true)) { chat.noteNavigation(); switchSeat(event.target.value); } }}>{seats.map(seat => <option key={seat.id} value={seat.id}>{seat.name}</option>)}</select></label>}
      {canCollaborate&&<div className="navigation-actions">
        <button className="new-chat" title="新建对话" aria-label="新建对话" onClick={() => { if (canLeaveModels()) void newChat(); }} disabled={choosingNewSpace || chat.creating || chat.loading}><SquarePen size={20} strokeWidth={1.75} aria-hidden="true" /><span>新建对话</span></button>
      </div>}
      {!personalOnly&&canCollaborate&&seats.length > 0 && <button className="work-inbox-trigger" aria-pressed={view === 'work'} aria-label="工作待办" title="工作待办" onClick={() => { if (canLeaveModels()) showWork(); }}><ListTodo size={17} aria-hidden="true" /><span>工作待办</span></button>}
      {!personalOnly&&(identity?.viewWorkOverview || information.data?.sources.length || information.data?.historySources?.length || continuous.data?.canRead) ? <button className="work-inbox-trigger" aria-pressed={view === 'information'} aria-label={canCollaborate?"工作总览":"来源记录"} title={canCollaborate?"工作总览":"来源记录"} onClick={() => { if (canLeaveModels()) showInformation(); }}><LayoutDashboard size={17} aria-hidden="true" /><span>{canCollaborate?"工作总览":"来源记录"}</span></button> : null}
      {!personalOnly&&mapCatalog.data?.systems.some(system=>system.capabilities.includes('situation_current')) && <button className="work-inbox-trigger" aria-pressed={view==='situation'} onClick={() => { if (canLeaveModels()) showMapPage(); }} title="态势地图"><MapIcon size={17} aria-hidden="true"/><span>态势地图</span></button>}
      {!personalOnly&&identity && mapConfig.data?.scenarioControlEnabled && <button className="work-inbox-trigger" aria-pressed={view==='scenario_director'} onClick={() => { if (canLeaveModels()) showScenarioDirector(); }} title="导演台"><Clapperboard size={17} aria-hidden="true"/><span>导演台</span></button>}
      <button className="work-inbox-trigger" aria-pressed={view === 'capabilities'} aria-label="能力中心" title="能力中心" onClick={() => { if (canLeaveModels()) showCapabilities(); }}><Layers size={17} aria-hidden="true" /><span>能力中心</span></button>
      {modelSettingsAvailable && <button className="work-inbox-trigger" aria-pressed={view === 'models'} aria-label="模型管理" title="模型管理" onClick={showModels}><Cpu size={17} aria-hidden="true" /><span>模型管理</span></button>}
      <WorkspaceNavigation personalOnly={personalOnly} readOnly={!canCollaborate} taskMode={!!identity} createWorkspace={() => { if (!canLeaveModels()) return; rememberPosition(); setWorkspaceForm(true); setWorkspaceError(''); }} taskMeta={taskMeta} publicAllowed={identity?.createPublicTask} createTask={visibility=>{ if (canLeaveModels()) setTaskPanel({visibility}); }} informationTaskId={view==='task_information'?informationTaskId:undefined} workspaces={navigationWorkspaces} activities={chat.activities} unread={chat.unread} workspaceId={chat.workspaceId} selected={chat.selected} activityView={view !== 'chat'} loading={chat.loading} creating={chat.creating} createSession={id => { if (canLeaveModels()) void newChat(undefined, id); }} enterWorkspace={id => { if (canLeaveModels()) enterWorkspace(id); }} selectSession={id => { if (canLeaveModels()) selectSession(id); }} />
    </ApplicationSidebar>}

    <ConfirmDialog request={chat.trustPrompt} onCancel={chat.clearTrustPrompt} />
    <div className="app-content" inert={sidebarOpen || undefined}>
      {(directory.error || chat.activityError) && <DirectoryStatus connectionError={directory.connectionError || chat.activityConnectionError} taskError={Boolean(directory.error)} activityError={Boolean(chat.activityError)} retry={() => { directory.refresh(); return chat.refreshActivity().catch(() => {}); }} />}
    <main hidden={view === 'information'} className="workspace" inert={sidebarOpen || undefined}>
      {companion ? <header className="companion-header">
        <CompanionHeader panel={panel} chat={chat} seat={identity?.seatName}
          logout={logout ? () => setConfirmCompanionLogout(true) : undefined} />
        {logoutError && <div role="alert">{logoutError}</div>}
        <ConfirmDialog request={confirmCompanionLogout && logout ? {
          title: '退出 Axon？', message: '这会结束当前登录，未发送的草稿将被清除。',
          confirmLabel: '确认退出', onConfirm: logout,
        } : undefined} onCancel={() => setConfirmCompanionLogout(false)} />
      </header> : <header className={`workspace-header${contentHasHeading ? ' content-heading-only' : ''}`}>
        <div className="header-title">
          <button ref={menuButton} className="icon-button mobile-only" onClick={() => setSidebarOpen(true)} aria-label="打开会话列表" aria-expanded={sidebarOpen}><Menu size={20} /></button>
          {view === 'capabilities' && <span>能力中心</span>}
          {view === 'models' && <span>模型管理</span>}
          {view === 'situation' && <h1 className="map-page-title">态势地图</h1>}
          {view === 'chat' && <span>{canCollaborate ? snapshot?.title || '新对话' : '访问受限'}</span>}
        </div>
        {globalMap && <>
          <div className="map-page-context" role="group" aria-label="全局态势入口">
            <span>全局 · 只读</span>
            <label>进入任务
              <select value="" title={canCollaborate ? '进入任务后可在会话中标绘' : '查看任务详情'} disabled={!directory.tasks.length} onChange={event => showTaskInformation(event.target.value)}>
                <option value="">{directory.tasks.length ? '选择任务' : '暂无可访问任务'}</option>
                {directory.tasks.map(task => <option key={task.id} value={task.id}>{task.title}</option>)}
              </select>
            </label>
          </div>
          <div className="map-titlebar-slot" ref={setMapToolbarTarget}/>
        </>}
        {view === 'chat' && <span className="workspace-name" title={chat.workspace?.name}>{chat.workspace?.name}</span>}
        {canCollaborate && view === 'chat' && <div className="workspace-tools" role="group" aria-label="项目工具">
          <button ref={workPanelButton} className="icon-button workspace-tool" data-chat-drawer-control aria-label="工作面板" title="工作面板" aria-expanded={workPanelVisible} aria-controls={domId('work-activity-panel')} onClick={toggleWorkPanel} onKeyDown={event => {
            if (event.key === 'Escape' && workPanelVisible) closeWorkPanel();
          }}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="5.5" cy="6.5" r="3" /><circle cx="5.5" cy="17.5" r="3" /><path d="M13 6.5h8M13 17.5h8" /></svg></button>
          {mapEnabled && <OpenSituationMap disabled={!chat.workspaceId || chat.loading}/>}
          {managedBrowserEnabled && <button
            type="button"
            className="icon-button workspace-tool open-managed-browser"
            aria-label={browserDetached ? '定位托管浏览器（已在独立窗口打开）' : browserPanelOpen && rightPaneTab === 'browser' ? '收起托管浏览器' : '打开托管浏览器'}
            title={browserDetached ? '定位托管浏览器（已在独立窗口打开）' : managedBrowserState?.privacyPaused ? '托管浏览器（隐私暂停中）' : managedBrowserState?.controlOwner === 'human' ? '托管浏览器（人工接管中）' : '托管浏览器'}
            aria-expanded={browserPanelOpen && rightPaneTab === 'browser'}
            disabled={!chat.selected || chat.loading}
            onClick={toggleManagedBrowser}
          ><Globe size={20} strokeWidth={1.75} aria-hidden="true"/>{managedBrowserState && managedBrowserState.status === 'ready' && <span className={`workspace-tool-dot ${managedBrowserState.privacyPaused ? 'is-danger' : managedBrowserState.controlOwner === 'human' ? 'is-warning' : 'is-active'}`} aria-hidden="true"/>}</button>}
          {personalOnly && currentTask && <button className="icon-button workspace-tool" aria-label="空间说明" title="空间说明" onClick={() => setTaskPanel({task:currentTask,visibility:'private'})}><BookOpen size={20} aria-hidden="true" /></button>}
          {!personalOnly&&seats.length > 0 && (!identity || currentTask?.visibility==='public') && <button ref={assignButton} className="icon-button workspace-tool" data-chat-drawer-control aria-label="分派工作" title="分派工作" aria-expanded={assignDrawerOpen} aria-controls={domId('work-assign-drawer')} disabled={!composerReady} onClick={() => toggleChatDrawer('assign')}><Workflow size={20} strokeWidth={1.75} aria-hidden="true" /></button>}
          {fileLimits?.enabled && <button ref={filesButton} className="icon-button workspace-tool" data-chat-drawer-control aria-label="项目文件" title={filesOpen || filesUploadStatus === 'idle' ? '项目文件' : filesUploadStatus === 'failed' ? '项目文件（有上传未完成）' : '项目文件（后台上传中）'} onClick={() => toggleChatDrawer('files')} disabled={!chat.workspaceId} aria-expanded={filesOpen} aria-controls={domId('files-drawer')}><FolderOpen size={20} strokeWidth={1.75} aria-hidden="true" />{!filesOpen && filesUploadStatus !== 'idle' && <span className={`workspace-tool-dot ${filesUploadStatus === 'failed' ? 'is-danger' : 'is-active'}`} aria-hidden="true" />}</button>}
          <button ref={resourceButton} className="icon-button workspace-tool" data-chat-drawer-control aria-label="项目资料" title="项目资料" onClick={() => toggleChatDrawer('resources')} disabled={!chat.workspaceId} aria-controls={domId('resources-drawer')} aria-expanded={resourceOpen}><BookOpen size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>}
      </header>}

      <SituationWorkspace
        active={view!=='information'}
        onChatHidden={setChatHiddenByMap}
        extraRightPanel={managedBrowserEnabled && view === 'chat' && chat.selected ? {
          open: browserPanelOpen,
          activeTab: rightPaneTab,
          detached: browserDetached,
          browserLabel: managedBrowserState?.privacyPaused ? '托管浏览器（隐私）' : managedBrowserState?.controlOwner === 'human' ? '托管浏览器（接管）' : '托管浏览器',
          onSelectTab: setRightPaneTab,
          browserNode: browserDetached && browserPopout.sessionId === chat.selected ? (
            <div className="mb-detached-placeholder" role="status">
              <strong>托管浏览器已在独立窗口打开</strong>
              <span>当前主窗口可同时查看态势地图，关闭或切走地图不会影响独立窗口。</span>
              <div className="mb-banner-actions">
                <button type="button" onClick={() => browserPopoutHost.focus()}>定位窗口</button>
                <button type="button" onClick={() => browserPopoutHost.dock()}>收回主窗</button>
              </div>
            </div>
          ) : (
            <>
              {browserPopout.notice && <div className="mb-banner is-warning" role="status"><span>{browserPopout.notice}</span></div>}
              <ManagedBrowserPanel
                key={chat.selected}
                sessionId={chat.selected}
                enabled={managedBrowserEnabled}
                subscribed={browserPanelOpen && rightPaneTab === 'browser' && !browserDetached}
                mode="inline"
                transferOnConnect={browserTransferOnce}
                onPopout={() => {
                  setBrowserTransferOnce(false);
                  if (chat.selected) browserPopoutHost.open(chat.selected, seatId);
                }}
                onClose={() => {
                  setBrowserTransferOnce(false);
                  setBrowserPanelOpen(false);
                }}
                onStateSync={next => {
                  setManagedBrowserState(next);
                  if (browserTransferOnce) setBrowserTransferOnce(false);
                }}
                onSavedToWorkspace={file => {
                  if (chat.workspaceId) {
                    chat.attachments.reference(chat.resolveDraftOwner(), chat.workspaceId, { path: file.path, name: file.filename }, fileLimits?.maxAttachments || 20);
                  }
                }}
              />
            </>
          ),
        } : undefined}
      >
      {!canCollaborate&&['work','chat'].includes(view)&&<section id={domId('business-forbidden')} className="information-empty" tabIndex={-1}><CircleAlert size={26} aria-hidden="true"/><h1>无权进入业务办理页面</h1><p>当前席位仅支持场景控制与只读核对，不能分派、接收或办理业务工作。</p>{!intelOnly && <button onClick={showScenarioDirector}>返回导演台</button>}</section>}
      {creationError && <div className="notice error-notice activity-error" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>{creationError}</span><button onClick={() => setCreationError('')}>关闭提示</button></div>}
      {!companion&&!personalOnly&&canCollaborate&&seats.length > 0 && <Workbench capabilities={information.data} activityWorkspaces={chat.workspaces} identity={identity} tasks={directory.tasks} information={{ savedTask: directory.saved, openTask: showTaskInformation, tasks: directory.tasks, workspaces: chat.workspaces, seats, prepared: preparedAnalysis, openSession: id => void openInformationSession(id) }} visible={seatActive && view === 'work'} control={workControl} seatId={seatId!} seats={seats} workspaces={identity ? chat.workspaces.filter(w=>directory.tasks.some(t=>t.id===w.taskSpaceId && t.visibility==='public' && t.state==='active')) : chat.workspaces} activities={chat.activities} maxFiles={fileLimits?.maxAttachments || 20} createSession={(workspaceId, workItemId) => chat.create(workspaceId, workItemId, { useDraft: false, navigate: false })} openSession={selectSession} refreshActivity={chat.refreshActivity} adoptSession={chat.adopt} />}
      {!personalOnly&&identity && informationTaskId && <TaskInformation informationEnabled={information.data?.enabled === true} key={`${informationTaskId}:${informationEntry}`} taskId={informationTaskId} headerAction={canCollaborate && view === 'task_information' && informationTask?.state === 'active' && !informationTask.readOnly ? <div className="task-expert-entry"><button type="button" onClick={() => showCapabilities(`task:${informationTaskId}`)}><Layers size={15} aria-hidden="true" />与专家协作</button></div> : undefined} home={(homeVisible, openRelated) => <TaskHome visible={homeVisible} seats={seats} openWork={showWork} assessment={canCollaborate&&continuous.data?.canRead && informationTask?.visibility === 'public' ? <TaskAssessments taskId={informationTaskId} taskRevision={informationTask.revision} visible={homeVisible} fallback={information.data?.enabled ? <TaskRecentAnalysis taskId={informationTaskId} visible={homeVisible} openInformation={openRelated} /> : undefined} discussion={{ tasks: directory.tasks, workspaces: chat.workspaces, prepared: preparedAnalysis, openSession: id => void openInformationSession(id) }} /> : information.data?.enabled && informationTask?.visibility === 'public' ? <TaskRecentAnalysis taskId={informationTaskId} visible={homeVisible} openInformation={openRelated} /> : undefined} key={informationTaskId} taskId={informationTaskId} task={informationTask} identity={identity} edit={()=>{if(informationTask)setTaskPanel({task:informationTask,visibility:informationTask.visibility});}} draft={chat.drafts[`task-home:${informationTaskId}`] || ''} setDraft={text=>chat.setScopedDraft(`task-home:${informationTaskId}`,text)} models={chat.models} modelResolution={chat.resolveDraftModel(`task-home:${informationTaskId}`)} modelPreference={chat.modelPreference} chooseModel={id=>void chat.chooseModel(id,`task-home:${informationTaskId}`)} modelsError={chat.modelsError} refreshModels={()=>void chat.refreshModels().catch(()=>{})} busy={Boolean(startingTask) || chat.creating} error={taskStartErrors[informationTaskId] || ''} start={()=>void startTaskConversation(informationTaskId)} />} visible={seatActive && view === 'task_information'} identity={identity} tasks={directory.tasks} workspaces={chat.workspaces} seats={seats} prepared={preparedAnalysis} openSession={id=>void openInformationSession(id)} savedTask={directory.saved} openTask={showTaskInformation} />}
      {!personalOnly && seatActive && situationRoute && <SituationPage
        route={situationRoute} routeRevision={routeRevision} readOnly={!canCollaborate}
        tasks={directory.tasks} toolbarTarget={mapToolbarTarget} openTask={showTaskInformation}
        reference={referenceAnnotation} sourceReference={referenceMapObject}
        derive={deriveAnnotations} openSession={selectSession}
      />}
      {view === 'not_found' && <section className="information-empty"><h1>页面不存在</h1><p>该页面地址已移除。</p></section>}
      {!personalOnly&&seatActive && view === 'scenario_director' && <Suspense fallback={<LoadingIndicator label="正在加载导演台…"/>}><ScenarioDirector identity={identity} allowed={Boolean(identity && mapConfig.data?.scenarioControlEnabled)} checking={!mapConfig.data && !mapConfig.error} permissionError={mapConfig.error} retryPermission={mapConfig.refresh} returnToWork={returnToWork} openTask={id=>showTaskInformation(id,'description')}/></Suspense>}
      {seatActive && view === 'capabilities' && <CapabilityCenter authoring={isAdministrator ? newChat : undefined} administration={Boolean(administratorAccount)} administrator={isAdministrator} canCollaborate={canCollaborate} key={`${capabilityWorkspaceId || 'global'}:${capabilityExpertId || ''}`} workspaces={navigationWorkspaces.filter(workspace => taskMeta?.[workspace.id]?.state !== 'archived')} fixedWorkspaceId={capabilityWorkspaceId} initialExpertId={capabilityExpertId} create={createExpertChat} applySkill={applyLibrarySkill} applyConnector={applyLibraryConnector} domId={domId} />}
      {seatActive && view === 'models' && (modelSettingsAvailable
        ? <ModelCatalogSettings domId={domId} saved={chat.refreshInfo} registerLeaveGuard={registerModelLeaveGuard} />
        : <section id={domId('model-management')} className="information-empty" tabIndex={-1}><CircleAlert size={26} aria-hidden="true" /><h1>无权访问模型管理</h1><p>模型管理仅限系统管理员操作。</p><button type="button" onClick={() => canCollaborate ? returnToWork() : intelOnly ? showInformation() : showScenarioDirector()}>{canCollaborate ? '返回首页' : intelOnly ? '返回工作总览' : '返回导演台'}</button></section>)}
      {view !== 'chat'||!canCollaborate ? null : companion && !panel.visible ?
        <CompanionChooser key={panel.mode} panel={panel} chat={chat} spaces={navigationWorkspaces}
          isPrivate={id => taskMeta?.[id]?.visibility === 'private'}
          createSpace={() => setTaskPanel({visibility:'private'})} />
        : <QuoteProvider
        scope={chat.draftKey}
        enabled={seatActive && composerReady && !currentCard && !loadingSession && !chatHiddenByMap}
        quotes={picks?.quotes}
        anchors={picks?.quoteAnchors}
        openFile={fileLimits?.enabled && chat.workspaceId ? () => setChatDrawer('files') : undefined}
        setQuotes={(quotes, anchors) => chat.composerSelections.setQuotes(chat.resolveDraftOwner(), quotes, anchors)}
        focusInput={() => {
          const input = textarea.current;
          const drawer = input?.closest('.chat-work-layout')?.querySelector('.files-drawer');
          if (drawer && getComputedStyle(drawer).position === 'absolute') setChatDrawer(null);
          input?.focus({ preventScroll: true });
        }}>
      <div className="chat-work-layout" data-quote-scope={chat.draftKey}><div className="chat-work-main"
        onClickCapture={event => {
          if (!workPanelVisible || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
          if (event.target.closest('.work-activity-panel, [data-map-layout-control], [data-chat-drawer-control], .map-object-link, .evidence-map-links button')) return;
          if (event.currentTarget.getBoundingClientRect().width < WORK_PANEL_PERSIST_WIDTH) setWorkPanelOpen(false);
        }}
        onKeyDown={event => {
          if (event.key !== 'Escape' || !workPanelVisible || event.defaultPrevented || event.nativeEvent.isComposing || composing.current) return;
          if (!event.currentTarget.contains(event.target as Node) || (event.target === textarea.current && prediction.text)) return;
          closeWorkPanel();
        }}>
      {snapshot?.workItemId && seats.length > 0 && <LinkedWork key={snapshot.workItemId} id={snapshot.workItemId} open={() => showWork(snapshot.workItemId)} />}
      <div id={domId('conversation')} className="conversation-scroll" ref={scroll} tabIndex={0} aria-label="对话内容" onScroll={() => {
        const element = scroll.current;
        if (!element || !element.getClientRects().length) return;
        follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        positions.current[scrollKey] = { top: element.scrollTop, follow: follow.current };
        if (follow.current) setNewContent(false);
        markVisibleRead();
      }}>
        {loadingSession || chat.loading ? <LoadingIndicator label="正在读取会话…"/> : messages.length === 0 && !snapshot?.interactions?.length ? <div className="empty-state">
          <div className="welcome-symbol"><BrandMark /></div>
          {companion ? <><h1>有什么想了解的？</h1><p className="welcome-copy">直接提问，或关联网页后一起分析。</p></> : <>
          <p className="eyebrow">想法，从这里展开</p>
          <h1>今天，我们一起处理什么？</h1>
          <p className="welcome-copy">说出你的目标，随时追问、补充或调整。<br />从梳理信息，到形成清晰的思路。</p>
          <div className="suggestions">
            <button disabled={choosingNewSpace} onClick={() => suggest('我想梳理一个问题，请先帮我明确目标和需要补充的信息。')}><MessageSquare size={19} aria-hidden="true" /><strong>一起梳理思路</strong><span>从一个问题开始讨论</span><ArrowUpRight size={15} aria-hidden="true" /></button>
            {currentResources?.sources[0] && <button disabled={choosingNewSpace} onClick={() => suggest(`请读取《${currentResources?.sources[0]?.title}》，提炼要点，并说明信息依据。`)}><BookOpen size={19} aria-hidden="true" /><strong>从资料中找线索</strong><span>读取资料，提炼关键信息</span><ArrowUpRight size={15} aria-hidden="true" /></button>}
          </div></>}
        </div> : snapshot && <LiveMessageList snapshot={snapshot} transcript={chat.transcriptFor(snapshot)} visible={seatActive} onLiveContent={alignScroll}
          artifactSessionId={snapshot.id} experts={delegatable.agents} onReadSubagent={onReadSubagent} active={active} busy={busy}
          showActivity={busy && !waiting && backgroundJob?.status !== 'queued'} choices={processChoices} canAutoCollapse={canAutoCollapse}
          submissions={chat.interactionSubmissions} respond={chat.respondInteraction} query={chat.queryInteraction}
          openAuthoring={isAdministrator ? openAuthoringReceipt : undefined} />}
      </div>

      <div className="composer-dock" onFocusCapture={() => { dockFocus.current = true; }} onBlurCapture={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) dockFocus.current = false; }}>
        {newContent && <button className="new-content" onClick={() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; follow.current = true; setNewContent(false); markVisibleRead(); }}><ArrowDown size={15} aria-hidden="true" />有新内容</button>}
        <div className="composer-container">
          {modelUnavailableNotice && <div className="notice configuration-notice" role="status"><CircleAlert size={16} aria-hidden="true" /><span>{modelUnavailableNotice}</span>
            {canRecoverModel && <button type="button" onClick={() => void chat.chooseModel(chat.baseDefaultModel.modelId)}>改用默认模型</button>}
            {modelSettingsAvailable && (!chat.selectedModel?.configured || !chat.selectedModel?.contextReady) && <button type="button" onClick={showModels}>前往模型管理</button>}</div>}
          {!modelUnavailableNotice && chat.modelPreference.preference && !chat.modelsError && chat.defaultModelResolution?.notice && <div className="notice configuration-notice" role="status"><CircleAlert size={16} aria-hidden="true" /><span>{chat.defaultModelResolution.notice}</span></div>}
          {!modelReady && chat.modelPreference.error && <div className="notice error-notice" role="alert"><span>{chat.modelPreference.error}</span><button type="button" onClick={() => void chat.modelPreference.refresh()}>重新读取偏好</button></div>}
          {(chat.modelsError || chat.modelError) && <div className="notice error-notice" role="alert"><CircleAlert size={16} aria-hidden="true" /><span>{chat.modelsError || chat.modelError}</span><button onClick={() => { void chat.refreshModels().catch(() => {}); if (chat.selected) void chat.refresh(chat.selected); }}>重新读取模型</button></div>}
          {!snapshot?.active && !snapshot?.recoveryWarning && snapshot?.lastResult?.status === 'interrupted' && <div className="notice" role="status"><CircleAlert size={17} aria-hidden="true" /><span>{snapshot.lastResult.message || '上次处理已中断，已保存内容保留，可继续发送消息。'}</span></div>}
          {snapshot?.recoveryWarning && <div className="notice error-notice" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{snapshot.recoveryWarning}</span><button onClick={() => void newChat()}>新建对话</button></div>}
          {chat.instructionChanges.length > 0 && <div className="notice instruction-notice" role="status"><Check size={16} aria-hidden="true" /><span>{chat.instructionChanges.some(change => change.status === 'updated') ? '项目指令已保存，下次发送时生效。' : '项目指令已核对，内容未变化。'}</span><button data-chat-drawer-control onClick={openInstructions}>查看指令</button></div>}
          {snapshot?.lastResult?.instructionOutcomeUncertain && <div className="notice error-notice" role="alert"><span>指令更新结果尚未确认，请查看最新内容核对；停止回复不会撤销已经保存的文件。</span><button data-chat-drawer-control onClick={openInstructions}>核对指令</button></div>}
          {chat.priorOutcome && <div className="notice" role="status"><span>{chat.priorOutcome}</span></div>}
          {chat.connectionNotice && !error && <div className="notice" role="status"><span>{chat.connectionNotice}</span><button onClick={() => void chat.refresh(chat.selected)}>查询状态</button>{chat.endUncertainLookup && <button onClick={chat.endUncertainLookup}>已核对，恢复草稿</button>}</div>}
          {error && <div className="notice error-notice" role="alert"><CircleAlert size={17} aria-hidden="true" /><span>{error}</span><button onClick={() => void (chat.selected && chat.info ? chat.refresh(chat.selected) : chat.bootstrap())}>查询状态</button></div>}
          {snapshot?.latestCompaction && <button className="request-resources" onClick={() => setCompactionDetail({ sessionId: chat.selected, entryId: snapshot.latestCompaction!.id })}>查看最近压缩摘要</button>}
          {(error || snapshot?.lastResult?.status === 'interrupted') && chat.hasSubmitted && (chat.draft !== chat.submitted || chat.recoverableSelectionDiffers) && <button className="restore-draft" onClick={chat.restoreSubmitted}>恢复刚才发送的内容</button>}
          {snapshot?.expert && <SessionExpertNotice expert={snapshot.expert} openCurrent={() => snapshot.expert?.expertId === 'axon-general' ? void newChat() : showCapabilities(chat.workspaceId, snapshot.expert?.expertId)} />}
          <InputQueue key={chat.draftKey} items={pendingInputs} disabled={!queue?.available || Boolean(intakeWorking || intakeUncertain) || active?.status === 'stopping'} act={(item, action) => { void chat.inputQueue.act(chat.selected, item, action)?.then(() => { if (action === 'takeback') textarea.current?.focus(); }); }} />
          {chat.inputQueue.deleted[chat.selected] && <div className="queue-notice" role="status">已删除排队消息<button type="button" disabled={Boolean(intakeWorking || intakeUncertain)} onClick={() => void chat.inputQueue.act(chat.selected, chat.inputQueue.deleted[chat.selected]!, 'undo')}>撤销</button></div>}
          {(intakeUncertain || chat.inputQueue.errors[chat.selected]) && <div className="queue-notice" role="status"><span>{chat.inputQueue.errors[chat.selected] || (intakeWorking ? '正在提交…' : '上次操作结果需核对，草稿已保留。')}</span>{intakeUncertain && !intakeWorking && <><button type="button" onClick={() => void chat.inputQueue.query(chat.selected)}>查询状态</button><button type="button" onClick={() => chat.inputQueue.dismiss(chat.selected)}>已核对，关闭提示</button></>}</div>}
          {!chat.selected && authoringDraft && !chat.workspaceId && <p role="status">请选择或新建本人私密空间以继续创作。</p>}
          {!chat.selected && <NewSession workspaces={navigationWorkspaces.filter(w => authoringDraft ? ownsPrivateSpace(taskFor(w.id)) : taskMeta?.[w.id]?.state !== 'archived')} taskMeta={taskMeta} workspaceId={chat.workspaceId} choosing={choosingNewSpace || chat.creating} choose={id => void chooseDraftSpace(id)} createPersonal={() => { if (identity) setTaskPanel({visibility:'private',startConversation:true}); else { setWorkspaceForm(true); setWorkspaceError(''); } }} createTask={!authoringDraft && !personalOnly && identity?.createPublicTask ? () => setTaskPanel({visibility:'public',startConversation:true}) : undefined} />}
          {currentCard ? <>
            <ComposerInteractionCard key={currentCard.interactionId} interaction={currentCard} submission={chat.interactionSubmissions[currentCard.interactionId]} respond={chat.respondInteraction} query={chat.queryInteraction} composerInput={textarea} dockFocus={dockFocus} focusScope={interactionFocusScope} />
          </> : <form className={`composer${draggingFiles ? ' file-dragging' : ''}${voice.status === 'recording' ? ' is-voice-recording' : ''}`} onDragOver={event => { if (fileLimits?.enabled && event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDraggingFiles(true); } }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDraggingFiles(false); }} onDrop={event => { if (fileLimits?.enabled && event.dataTransfer.files.length) { event.preventDefault(); setDraggingFiles(false); uploadFiles(Array.from(event.dataTransfer.files)); } }} onSubmit={event => { event.preventDefault(); if (voice.status !== 'idle') return; submitComposer(); }}>
            {blockedAttachments && <Attachments items={attachmentItems.filter(item => item.status !== 'ready')}
              remove={item => { if (!choosingNewSpace) void chat.attachments.remove(chat.draftKey, item); }}
              retry={item => { if (!choosingNewSpace) void chat.attachments.retry(item); }} />}
            <QuoteReferenceList clearResources={() => {
              const owner = chat.resolveDraftOwner();
              if (sources.length) chat.composerSelections.setContextRefs(owner, []);
              if (annotations.length) chat.composerSelections.setAnnotationRefs(owner, []);
              for (const item of readyFiles) void chat.attachments.remove(chat.draftKey, item);
            }} key={chat.draftKey} resourceCount={readyFiles.length + sources.length + annotations.length}
              renderResources={limit => {
                const mapLimit = Math.max(0, limit - readyFiles.length);
                return <>
                  {readyFiles.length > 0 && limit > 0 && <Attachments
                    items={readyFiles.slice(0, limit)}
                    remove={item => { if (!choosingNewSpace) void chat.attachments.remove(chat.draftKey, item); }}
                    retry={item => { if (!choosingNewSpace) void chat.attachments.retry(item); }} />}
                  {mapEnabled && <MapReferenceChips sources={sources.slice(0, mapLimit)}
                    annotations={annotations.slice(0, Math.max(0, mapLimit - sources.length))}
                    removeSource={ref => {
                      if (!choosingNewSpace) chat.composerSelections.setContextRefs(chat.resolveDraftOwner(), sources.filter(item => refKey(item) !== refKey(ref)));
                    }}
                    removeAnnotation={index => {
                      if (!choosingNewSpace) chat.composerSelections.setAnnotationRefs(chat.resolveDraftOwner(), annotations.filter((_, i) => i !== index));
                    }} />}
                </>;
              }} />
            {companion && <WebSelection key={'web-selection:' + chat.draftKey} error={selectionError} setError={setSelectionError}
              append={(host, text) => chat.composerSelections.appendWebQuote(chat.resolveDraftOwner(), host, text)} />}
            {(busy || !hasWebQuote(picks?.quotes)) && <BrowserReference browser={chat.browser} companion={companion} busy={busy || !snapshot} label={browserLabel} />}
            {managedBrowserEnabled && managedBrowserState && managedBrowserState.status === 'ready' && !chat.browser.attached && (
              <div className={`mb-composer-pill${managedBrowserState.privacyPaused ? ' is-privacy' : managedBrowserState.controlOwner === 'human' ? ' is-human' : ''}`} role="status" data-testid="mb-composer-pill">
                <Globe size={13} aria-hidden="true" />
                <span>
                  {managedBrowserState.privacyPaused
                    ? '托管浏览器 · 隐私保护中'
                    : managedBrowserState.controlOwner === 'human'
                      ? '托管浏览器 · 人工接管中'
                      : `托管浏览器${managedBrowserState.title ? `· ${managedBrowserState.title}` : '· 已就绪'}`}
                </span>
                {(!browserPanelOpen || rightPaneTab !== 'browser') && !browserDetached && (
                  <button type="button" onClick={toggleManagedBrowser}>展开预览</button>
                )}
                {browserDetached && (
                  <button type="button" onClick={() => browserPopoutHost.focus()}>定位窗口</button>
                )}
              </div>
            )}
            <ComposerReferences openBrowser={chat.browser.openBrowser && (() => chat.browser.openBrowser?.(browserLabel))} key={`${chat.draftKey}:${seatActive}:${view}`} control={referenceControl} onOpenChange={setReferenceOpen} scope={chat.draftKey} workspaceId={chat.workspaceId} enabled={seatActive && view === 'chat' && !choosingNewSpace && !chat.loading && !busy} managementSkills={managementSkills} allowManagement={canSelectManagement} fileEnabled={Boolean(fileLimits?.enabled && chat.workspaceId)} text={chat.draft} textarea={textarea} selection={chat.composerSelections.all[chat.draftKey] || {}} setText={chat.setDraft} delegatable={delegatable} selectSkill={skill => chat.composerSelections.setSkill(chat.resolveDraftOwner(), skill)} selectAgents={agents => chat.composerSelections.setAgents(chat.resolveDraftOwner(), agents)} selectConnectors={refs => { if (!busy && !choosingNewSpace) chat.composerSelections.setConnectorRefs(chat.resolveDraftOwner(), refs); }} reference={file => !choosingNewSpace && chat.attachments.reference(chat.resolveDraftOwner(), chat.workspaceId, file, fileLimits?.maxAttachments || 0)} upload={() => attachmentInput.current?.click()} />
            {chat.attachments.notice[chat.draftKey] && <p className="attachment-notice" role="status">{chat.attachments.notice[chat.draftKey]}</p>}
            {draggingFiles && <p className="attachment-notice">松开文件，上传到当前项目</p>}
            <VoiceNoticeBanner voice={voice} />
            <textarea id={domId('message-input')} aria-label="发送消息" ref={textarea} disabled={!composerReady} rows={1} value={chat.draft} placeholder={prediction.text || "描述你的问题，或继续补充想法…"} title={prediction.text} className={prediction.text ? "has-prompt-suggestion" : undefined} onChange={event => { prediction.edit(); chat.setDraft(event.target.value); const input = event.nativeEvent as InputEvent; if (composing.current || input.isComposing) return; referenceControl.current?.input(event.target.value, event.target.selectionStart, !composing.current && !input.isComposing && input.inputType !== 'insertFromPaste'); }} onPaste={() => referenceControl.current?.close()} onCompositionStart={() => { composing.current = true; prediction.startComposition(); }} onCompositionEnd={event => { composing.current = false; prediction.endComposition(); referenceControl.current?.input(event.currentTarget.value, event.currentTarget.selectionStart, true); }} onClick={event => referenceControl.current?.caret(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)} onKeyDown={event => {
              if (!composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && referenceControl.current?.keyDown(event)) return;
              if (!composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
                if (event.key === 'Tab' && prediction.text && prediction.accept()) { event.preventDefault(); return; }
                if (event.key === 'Escape') prediction.dismiss();
              }
              if (event.key === 'Enter' && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                event.preventDefault();
                if (event.ctrlKey || event.metaKey) return;
                if (voice.status !== 'idle') return;
                submitComposer();
              }
            }} />
            <div className={`composer-toolbar${voice.visible && voice.status !== 'idle' ? ' is-voice-active' : ''}`}><PromptSuggestion announcement={prediction.announcement} />{fileLimits?.enabled && <input ref={attachmentInput} className="visually-hidden" tabIndex={-1} type="file" multiple aria-label="选择附件" disabled={!composerReady} onChange={event => { uploadFiles(Array.from(event.target.files || [])); event.target.value = ''; }} />}{voice.visible && voice.status !== 'idle' ? <VoiceToolbar voice={voice} sendMode={voiceSendMode} /> : <><button type="button" className="icon-button attach-button" aria-label="添加文件或能力" title="添加文件或能力" disabled={!canCollaborate || choosingNewSpace || chat.loading || busy} onClick={() => referenceControl.current?.open()}><Plus size={19} /></button>{!companion && snapshot?.expert && <SessionExpertIdentity expert={snapshot.expert} source={snapshot.expertDefaultSource} />}{picks?.authoring?.targetId && <span className="selection-chip authoring-target" title={picks.authoring.targetId}><span>修改{picks.authoring.kind === 'expert' ? '专家' : '技能'}：{picks.authoring.targetName || picks.authoring.targetId}</span><button type="button" disabled={busy || choosingNewSpace} aria-label="移除修改目标" onClick={() => chat.composerSelections.setAuthoring(chat.resolveDraftOwner())}>×</button></span>}{!companion && approvalPicker}<ModelPicker key={`${chat.draftKey}:${seatActive}:${view}`} models={chat.models} preference={chat.modelPreference} value={chat.selectedModelId} disabled={!composerReady || busy || loadingSession || chat.modelSaving} saving={chat.modelSaving} choose={id => { void chat.chooseModel(id); }} />{companion && approvalPicker}<VoiceMicButton voice={voice} disabled={!composerReady} />{composerControl}</>}</div>
          </form>}
          {!currentCard && methodSelectionConflict && <p className="attachment-notice" role="alert">管理 Skill 与指定子专家、态势资料或标注需要分轮发送。请先移除其中一项。</p>}
          {!currentCard && legacyAuthoringPending && <p className="attachment-notice" role="status">这份草稿使用旧创作方式，请重新选择本条消息的 Skill。<button type="button" onClick={() => referenceControl.current?.open('skills')}>选择 Skill</button></p>}
          {!currentCard && blockedAttachments && <p className="attachment-notice" role="status">请等待上传完成，或重试／移除未完成的附件后发送。</p>}
          {!currentCard && fileLimits?.enabled && !fileLimits.executionAvailable && attachmentItems.length > 0 && <p className="attachment-notice" role="status">处理环境尚未就绪，Agent 暂时无法读取、修改或执行工作区文件。</p>}
        </div>
      </div>
      {workPanelVisible && <WorkActivityPanel id={domId('work-activity-panel')} sessionId={chat.selected} seatId={seatId} visible={seatActive && view === 'chat'} personalOnly={personalOnly || seats.length === 0} tasks={directory.tasks} workspaces={chat.workspaces} seats={seats} activity={workActivity} enabled={workActivityPreference.enabled} close={closeWorkPanel} openWork={id => showWork(id)} />}
      </div>
      {assignDrawerOpen && !personalOnly && seats.length > 0 && (!identity || currentTask?.visibility === 'public') && composerReady && chat.workspace && <WorkAssignmentDrawer key={chat.workspace.id} id={domId('work-assign-drawer')} workspace={chat.workspace} seats={seats} seatId={seatId!} maxFiles={fileLimits?.maxAttachments || 20} close={() => { setChatDrawer(null); assignButton.current?.focus(); }} openWork={id => showWork(id)} refreshActivity={chat.refreshActivity} />}
      {resourceOpen && chat.workspaceId && <Resources id={domId('resources-drawer')}
        tab={resourceTabs[chat.workspaceId] || '指令'} selectTab={selectResourceTab} positions={resourcePositions}
        key={chat.workspaceId} workspaceId={chat.workspaceId} name={chat.workspace?.name || '项目'} resources={currentResources && !canSelectManagement ? { ...currentResources, skills: currentResources.skills.filter(skill => !isManagementSkill(skill.id)) } : currentResources} resourceError={resourceErrors[chat.workspaceId]} reloadResources={() => setResourceReload(value => value + 1)} instructions={instructions} close={() => { setChatDrawer(null); resourceButton.current?.focus(); }} />}
      {filesOpen && fileLimits?.enabled && chat.workspaceId && <FilesPanel key={chat.workspaceId} id={domId('files-drawer')} workspaceId={chat.workspaceId} name={chat.workspace?.name || '项目'} close={() => { setChatDrawer(null); filesButton.current?.focus(); }} canUpload={composerReady && Boolean(fileLimits?.enabled)} canReference={composerReady && !choosingNewSpace} queue={workspaceUploads} executionAvailable={Boolean(fileLimits?.executionAvailable)} referencedPaths={new Set(attachmentItems.filter(item => item.workspaceId === chat.workspaceId && item.status === 'ready' && item.path).map(item => item.path!))} refreshKey={attachmentItems.filter(item => item.status === 'ready').map(item => item.id).join(',')} reference={file => !choosingNewSpace && chat.attachments.reference(chat.resolveDraftOwner(), chat.workspaceId, file, fileLimits?.maxAttachments || 20)} unreference={filePath => { const existing = attachmentItems.find(item => item.workspaceId === chat.workspaceId && item.path === filePath); if (existing && !choosingNewSpace) void chat.attachments.remove(chat.draftKey, existing); }} />}
      </div></QuoteProvider>}
      </SituationWorkspace>
    </main>
    <SituationWorkspace active={view==='information'}>
    {!companion && !personalOnly && <InformationCenter continuous={continuous.data} discussion={{ tasks: directory.tasks, workspaces: chat.workspaces, prepared: preparedAnalysis, openSession: id => void openInformationSession(id) }} seats={seats} identity={identity} savedTask={directory.saved} openTask={showTaskInformation} visible={seatActive && view === 'information'} capabilities={information.data} refreshAccess={information.refresh} tasks={directory.tasks} openSession={id => void openInformationSession(id)} navigationError={informationNavigationError} clearNavigationError={() => setInformationNavigationError(undefined)} openWork={showWork} />}
    </SituationWorkspace>
    </div>
    {isAdministrator && authoringManagement?.kind === 'expert' && <CapabilityManagement key={authoringManagement.targetId} expertId={authoringManagement.targetId} openExpert={targetId => setAuthoringManagement(prior => prior ? { ...prior, targetId } : undefined)} close={() => setAuthoringManagement(undefined)} changed={() => {}} authoring={intent => { setAuthoringManagement(undefined); newChat(intent); }} />}
    {isAdministrator && authoringManagement?.kind === 'skill' && <SkillManagement key={authoringManagement.targetId} skillId={authoringManagement.targetId} initialTab={authoringManagement.created ? 'policy' : 'files'} expectedDraftDigest={authoringManagement.created ? authoringManagement.draftDigest : undefined} close={() => setAuthoringManagement(undefined)} changed={() => {}} copy={id => { void copyManagedSkill(id); }} authoring={intent => { setAuthoringManagement(undefined); newChat(intent); }} />}
    {settingsOpen && <SettingsPanel models={chat.models} modelPreference={canCollaborate ? chat.modelPreference : undefined} workActivity={canCollaborate ? workActivityPreference : undefined} suggestions={canCollaborate ? suggestionPreference : undefined} identity={administratorAccount || identity} logout={logout} logoutError={logoutError} close={() => setSettingsOpen(false)} />}
    {compactionDetail && <CompactionPanel key={`${compactionDetail.sessionId}:${compactionDetail.entryId}`} {...compactionDetail} close={() => setCompactionDetail(undefined)} />}
    {canCollaborate&&taskPanel && identity && <TaskPanel personalOnly={personalOnly} key={taskPanel.task?.id || taskPanel.visibility} identity={identity} showInformation={information.data?.enabled ? showTaskInformation : undefined} {...taskPanel} close={()=>setTaskPanel(undefined)} saved={task=>{directory.saved(task);void chat.refreshActivity();if(taskPanel.startConversation)void chooseDraftSpace(`task:${task.id}`, false, ownsPrivateSpace(task));}}/>}
    {workspaceForm && <Panel title="新建项目" close={() => setWorkspaceForm(false)}><form className="workspace-form" onSubmit={event => { event.preventDefault(); void createWorkspace(); }}><label htmlFor="workspace-name">项目名称</label><input id="workspace-name" value={workspaceName} maxLength={60} required onChange={event => setWorkspaceName(event.target.value)} placeholder="例如：方案讨论" /><p className="resource-help">每个项目拥有独立的指令、资料和会话。</p>{workspaceError && <p className="resource-error" role="alert">{workspaceError}</p>}<button className="primary-action" disabled={workspaceCreating || !workspaceName.trim()} type="submit">{workspaceCreating ? '创建中…' : '创建项目'}</button></form></Panel>}
    {mapConversationPanel}
  </div>;
  const content = <HandoffProvider key={storageKey('axon.handoff-drafts')}>{application}</HandoffProvider>;
  return !mapEnabled ? content : <SituationProvider
    control={mapControl} onOpen={handleMapOpen}
    active={seatActive} loading={chat.loading} identityKey={identityKey} seatId={seatId} inChat={view === 'chat'}
    sessionId={chat.selected || undefined} workspaceId={chat.workspaceId} draftKey={chat.draftKey}
    returnToChat={returnToChat} busy={busy || loadingSession || !composerReady || chat.resolveDraftOwner() !== chat.draftKey}
    openTask={id => { if (!canLeaveModels()) throw new Error('已取消离开模型管理。'); showTaskInformation(id); }}
    openSession={id => { if (!canLeaveModels()) throw new Error('已取消离开模型管理。'); selectSession(id); }}
    derive={async (taskId, ref) => { if (!canLeaveModels()) throw new Error('已取消离开模型管理。'); return deriveAnnotations(taskId, ref); }}
    readOnly={!canCollaborate} annotations={canCollaborate&&annotationTaskId?{taskId:annotationTaskId,taskTitle:annotationTask?.title,openTask:()=>showTaskInformation(annotationTaskId),sessionId:view==='chat'?chat.selected || undefined:undefined,taskContext:annotationTask?.context,archived:Boolean(annotationTask?.readOnly||annotationTask?.state==='archived'),refreshKey:snapshot?.updatedAt,reference:referenceAnnotation,derive:deriveAnnotations,openSession:selectSession}:undefined} navigationKey={`${seatActive}:${view}:${chat.selected}:${informationTaskId}:${routeRevision}`} reference={referenceMapObject}>{content}</SituationProvider>;
}

initThemeSync();
createRoot(document.getElementById('root')!).render(<Seats>{view => <App {...view} />}</Seats>);
