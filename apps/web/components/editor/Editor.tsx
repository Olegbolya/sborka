'use client';
import { type ProjectDocument } from '@blokum/schema';
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isApiError, errorText } from '../../lib/api-browser';
import { groupBlocks, orderBlocks, selectionIsGroup, ungroupBlocks } from '../../lib/editor/arrange';
import { type ClipboardPayload, type PasteChoice, type PastePlan, copyBlocks, pasteBlocks, planPaste, readClipboard, writeClipboard } from '../../lib/editor/clipboard';
import { PasteVariablesDialog } from './PasteVariablesDialog';
import { applyTheme, duplicateBlocks, moveBlocksBy, removeBlocks } from '../../lib/editor/commands';
import { findBlock } from '../../lib/editor/tree';
import { loadEditorFonts } from '../../lib/editor/fonts';
import { MediaCatalog } from '../../lib/editor/media';
import { IdbQueue, browserSaverDeps, loadProject } from '../../lib/editor/remote';
import { InspectorFocus } from '../../lib/editor/focus';
import { BlockPicker } from '../../lib/editor/picker';
import { type QueuedDraft, Saver } from '../../lib/editor/saver';
import { type EditorStore, createEditorStore } from '../../lib/editor/store';
import { getTheme } from '../../lib/themes/api';
import { stableJson } from '../../lib/themes/stable';
import './editor.css';
import { Canvas } from './Canvas';
import { ConflictDialog } from './ConflictDialog';
import { EditorProvider, type EditorEnv, useEnv } from './context';
import { HistoryDialog } from './HistoryDialog';
import { Inspector } from './Inspector';
import { LeftPanel } from './LeftPanel';

// The three panels follow the store themselves: a message, a dialog or the save status above them does not redraw them.
const LeftPanelView = memo(LeftPanel);
const CanvasView = memo(Canvas);
const InspectorView = memo(Inspector);
import { LogicDialog } from './LogicDialog';
import { ScenarioDialog } from './ScenarioDialog';
import { ThemeDialog } from './ThemeDialog';
import { PreviewDialog } from './PreviewDialog';
import { LessonsPanel } from './LessonsPanel';
import { OPEN_LESSONS_EVENT } from './EmptyScreenHint';
import { TopBar } from './TopBar';

type Loaded = { store: EditorStore; saver: Saver; media: MediaCatalog; status: 'DRAFT' | 'PUBLISHED' | 'CLOSED'; restored: boolean };

const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** P3.1 · the editor of one project: loads the draft, owns the store and the saver, wires keys and the window events. */
export function Editor({ projectId, initialPreview = false }: { projectId: string; initialPreview?: boolean }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [recovery, setRecovery] = useState<{ projectId: string; drafts: QueuedDraft[]; choose: (draft: QueuedDraft | null) => void } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState<Loaded['status']>('DRAFT');
  const [dialog, setDialog] = useState<'preview' | 'history' | 'logic' | 'scenarios' | 'theme' | null>(initialPreview ? 'preview' : null);
  const [lessons, setLessons] = useState(false);
  // «Пройти урок» в подсказке пустого экрана просит открыть панель уроков.
  useEffect(() => {
    const open = () => setLessons(true);
    window.addEventListener(OPEN_LESSONS_EVENT, open);
    return () => window.removeEventListener(OPEN_LESSONS_EVENT, open);
  }, []);
  const [message, setMessage] = useState<{ text: string; kind: 'ok' | 'error' } | null>(null);
  const suppress = useRef(false);
  const picker = useMemo(() => new BlockPicker(), []);
  const focus = useMemo(() => new InspectorFocus(), []);
  const [pasting, setPasting] = useState<{ payload: ClipboardPayload; plan: PastePlan } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let saverRef: Saver | null = null;
    let finishRecovery: ((draft: QueuedDraft | null) => void) | undefined;
    void (async () => {
      try {
        const p = await loadProject(projectId);
        if (cancelled) return;
        if (!p.document || p.draftVersionNumber === null) {
          setFailure('У этой сборки нет черновика.');
          return;
        }
        const queue = new IdbQueue();
        const saver = new Saver(projectId, browserSaverDeps(() => window.location.assign('/login'), queue), p.draftVersionNumber);
        saverRef = saver;
        const store = createEditorStore(p.document);
        store.subscribe((s, prev) => {
          if (s.docVersion !== prev.docVersion && !suppress.current) saver.changed(s.doc);
        });
        // E-17: changes that were not sent last time (no network, page closed) are put back and sent.
        const drafts = await queue.list(projectId);
        if (cancelled) return;
        const serverDocument = JSON.stringify(p.document);
        const pending = drafts.filter((draft) => JSON.stringify(draft.document) !== serverDocument);
        const alreadySaved = drafts.filter((draft) => !pending.includes(draft));
        await Promise.all(alreadySaved.map((draft) => queue.remove(projectId, draft)));
        if (cancelled) return;
        let queued: QueuedDraft | null = pending[0] ?? null;
        if (queued && (pending.length > 1 || queued.baseRevision !== p.draftVersionNumber)) {
          // Do not start the saver until the owner explicitly selects one of the offline branches.
          queued = await new Promise<QueuedDraft | null>((resolve) => {
            finishRecovery = resolve;
            setRecovery({ projectId, drafts: pending, choose: resolve });
          });
          if (cancelled) return;
          setRecovery(null);
        }
        let restored = false;
        if (queued) {
          suppress.current = true;
          store.getState().replaceDocument(queued.document);
          suppress.current = false;
          saver.restore(queued);
          restored = true;
        }
        if (cancelled) return;
        setStatus(p.status);
        const media = new MediaCatalog();
        // The library is read in the background: a fill with a photo is drawn when its list arrives.
        void media.load().catch(() => undefined);
        // Files of the platform library that the document already uses: their kind is needed to draw them (LB-02, LB-04).
        void media.loadLibraryRefs(store.getState().doc).catch(() => undefined);
        // «Мои шрифты» and the fonts of the library: the text of the canvas is drawn with them (TH-04, LB-02).
        void loadEditorFonts().catch(() => undefined);
        setLoaded({ store, saver, media, status: p.status, restored });
      } catch (e) {
        if (cancelled) return;
        if (isApiError(e) && e.status === 401) {
          window.location.replace('/login');
          return;
        }
        setFailure(isApiError(e) && (e.status === 403 || e.status === 404) ? 'Такой сборки нет или она принадлежит другому человеку.' : errorText(e));
      }
    })();
    return () => {
      cancelled = true;
      finishRecovery?.(null);
      saverRef?.dispose();
    };
  }, [projectId]);

  const flash = useCallback((text: string, kind: 'ok' | 'error' = 'ok') => setMessage({ text, kind }), []);
  const saver = loaded?.saver;
  const store = loaded?.store;

  // TH-03: a theme the creator changed since the draft was saved reaches the draft when it is opened (a published
  // version changes only at the next publication).
  useEffect(() => {
    if (!store || !saver) return;
    const generation = saver.documentGeneration;
    const themeId = store.getState().doc.theme.themeId;
    if (!themeId) return;
    let cancelled = false;
    void getTheme(themeId).then(
      (t) => {
        const current = store.getState().doc.theme;
        if (cancelled || !saver.isCurrentDocument(generation) || current.themeId !== t.id || stableJson(current.tokens) === stableJson(t.tokens)) return;
        store.getState().apply(applyTheme(t.id, t.tokens), { label: `Тема «${t.name}» обновлена` });
        flash(`Тема «${t.name}» изменилась — оформление сборки обновлено. Ваши правки блоков сохранены.`, 'ok');
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [store, saver, flash]);

  // E-17: network events and leaving the page.
  useEffect(() => {
    if (!saver) return;
    const onLine = () => saver.networkBack();
    const offLine = () => saver.networkLost();
    const hide = () => {
      if (document.visibilityState === 'hidden') saver.leaving();
    };
    const pagehide = () => saver.leaving();
    window.addEventListener('online', onLine);
    window.addEventListener('offline', offLine);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', pagehide);
    return () => {
      window.removeEventListener('online', onLine);
      window.removeEventListener('offline', offLine);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', pagehide);
    };
  }, [saver]);

  const doPaste = useCallback(
    (payload: ClipboardPayload, choices: Record<string, PasteChoice>) => {
      if (!store) return;
      const s = store.getState();
      let created: string[] = [];
      s.apply(pasteBlocks(payload, s.selection.screenId, 12, (made) => (created = made), choices), { label: 'Вставить' });
      if (created.length) store.getState().select(s.selection.screenId, created);
      else flash('Вставить не получилось: на экране уже 100 блоков или в сборке слишком много переменных.', 'error');
    },
    [store, flash],
  );

  // E-11: keys. Text fields keep their own undo.
  useEffect(() => {
    if (!store || !saver) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const mod = e.ctrlKey || e.metaKey;
      const s = store.getState();
      const key = e.key.toLowerCase();
      if (mod && key === 's') {
        e.preventDefault();
        void saver.flush();
        return;
      }
      if (isTyping(e.target)) return;
      const ids = s.selection.blockIds;
      const unlocked = ids.filter((id) => {
        const loc = findBlock(s.doc, id);
        return loc !== null && !loc.siblings[loc.index]!.locked;
      });
      if (mod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        s.undo();
      } else if (mod && (key === 'y' || (key === 'z' && e.shiftKey))) {
        e.preventDefault();
        s.redo();
      } else if (mod && key === 'a') {
        e.preventDefault();
        const screen = s.doc.screens.find((x) => x.id === s.selection.screenId) ?? s.doc.screens[0]!;
        s.select(screen.id, screen.blocks.filter((b) => !b.hiddenInEditor).map((b) => b.id));
      } else if (mod && key === 'd' && ids.length > 0) {
        e.preventDefault();
        let created: string[] = [];
        s.apply(duplicateBlocks(ids, (made) => (created = made)), { label: 'Дублировать блоки' });
        if (created.length) store.getState().select(s.selection.screenId, created);
      } else if (mod && (key === 'c' || key === 'x') && ids.length > 0) {
        e.preventDefault();
        const payload = copyBlocks(s.doc, ids);
        if (payload) writeClipboard(payload);
        if (key === 'x') s.apply(removeBlocks(unlocked), { label: 'Вырезать' });
      } else if (mod && key === 'v') {
        e.preventDefault();
        const payload = readClipboard();
        if (!payload) return;
        // SC-06: names of variables taken in this assembly — the person chooses what to do before anything is pasted.
        const plan = planPaste(s.doc, payload);
        if (plan.conflicts.length > 0) {
          setPasting({ payload, plan });
          return;
        }
        doPaste(payload, {});
      } else if (mod && key === 'g' && ids.length > 0) {
        e.preventDefault();
        if (e.shiftKey) s.apply(ungroupBlocks(ids), { label: 'Разгруппировать' });
        else if (!selectionIsGroup(s.doc, ids)) s.apply(groupBlocks(ids), { label: 'Сгруппировать' });
      } else if (mod && (e.code === 'BracketRight' || e.code === 'BracketLeft') && ids.length > 0) {
        e.preventDefault();
        const up = e.code === 'BracketRight';
        s.apply(orderBlocks(ids, up ? (e.shiftKey ? 'front' : 'forward') : e.shiftKey ? 'back' : 'backward'), { label: 'Порядок слоёв' });
      } else if (!mod && key.startsWith('arrow') && unlocked.length > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
        const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
        s.apply(moveBlocksBy(unlocked, dx, dy), { label: 'Сдвиг стрелками', mergeKey: `nudge:${unlocked.join(',')}` });
      } else if ((key === 'delete' || key === 'backspace') && unlocked.length > 0) {
        e.preventDefault();
        s.apply(removeBlocks(unlocked), { label: 'Удалить блоки' });
      } else if (key === 'escape') {
        if (picker.active) picker.cancel();
        else s.select(s.selection.screenId, []);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, saver, flash, picker, doPaste]);

  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), 8000);
    return () => clearTimeout(t);
  }, [message]);

  const loadDocument = useCallback(
    (doc: ProjectDocument) => {
      suppress.current = true;
      store?.getState().replaceDocument(doc);
      suppress.current = false;
    },
    [store],
  );

  const env: EditorEnv | null = useMemo(() => (store && saver && loaded ? { store, saver, picker, focus, media: loaded.media, projectId, flash, loadDocument } : null), [store, saver, picker, focus, loaded, projectId, flash, loadDocument]);

  useEffect(() => {
    if (loaded?.restored) flash('Восстановлены несохранённые правки с прошлого раза — они сохраняются.', 'ok');
  }, [loaded, flash]);

  if (failure) {
    return (
      <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24 }}>
        <div style={{ maxWidth: 460 }}>
          <h1 style={{ fontSize: 24 }}>Не удалось открыть редактор</h1>
          <p role="alert">{failure}</p>
          <a href="/cabinet/projects">Вернуться к сборкам</a>
        </div>
      </main>
    );
  }
  if (recovery?.projectId === projectId) {
    return (
      <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24 }}>
        <section style={{ width: 'min(100%, 520px)' }} aria-labelledby="draft-recovery-title">
          <h1 id="draft-recovery-title">Выберите несохранённый черновик</h1>
          <p>Черновики на этом устройстве не совпадают с серверной версией. Те, которые вы не выберете, останутся здесь.</p>
          <ol>
            {recovery.drafts.map((draft) => (
              <li key={draft.snapshotId ?? 'legacy'}>
                <button type="button" onClick={() => recovery.choose(draft)}>{draft.document.meta.title}</button>
                {' · исходная версия '}{draft.baseRevision}
                {draft.queuedAt ? ` · ${new Date(draft.queuedAt).toLocaleString('ru-RU')}` : ' · дата неизвестна'}
              </li>
            ))}
          </ol>
          <button type="button" onClick={() => recovery.choose(null)}>Открыть серверную версию и оставить черновики</button>
        </section>
      </main>
    );
  }
  if (!env || !loaded) {
    return (
      <main style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center' }}>
        <p style={{ color: 'var(--muted)' }}>Открываем редактор…</p>
      </main>
    );
  }

  return (
    <EditorProvider value={env}>
      <div className="ed-root" data-testid="editor">
        <TopBar status={status} onStatus={setStatus} onPreview={() => setDialog('preview')} onHistory={() => setDialog('history')} onLogic={() => setDialog('logic')} onScenarios={() => setDialog('scenarios')} onTheme={() => setDialog('theme')} onLessons={() => setLessons((v) => !v)} />
        {pasting && (
          <PasteVariablesDialog
            payload={pasting.payload}
            plan={pasting.plan}
            onCancel={() => setPasting(null)}
            onPaste={(choices) => {
              doPaste(pasting.payload, choices);
              setPasting(null);
            }}
          />
        )}
        {lessons && <LessonsPanel onClose={() => setLessons(false)} />}
        <Body message={message} dialog={dialog} setDialog={setDialog} saver={env.saver} store={env.store} />
      </div>
    </EditorProvider>
  );
}

function Body({ message, dialog, setDialog, saver, store }: { message: { text: string; kind: 'ok' | 'error' } | null; dialog: 'preview' | 'history' | 'logic' | 'scenarios' | 'theme' | null; setDialog: (d: 'preview' | 'history' | 'logic' | 'scenarios' | 'theme' | null) => void; saver: Saver; store: EditorStore }) {
  const save = useSyncExternalStore(saver.subscribe, () => saver.state, () => saver.state);
  const { focus } = useEnv();
  const asked = useSyncExternalStore(focus.subscribe, focus.getSnapshot, focus.getSnapshot);
  // SC-07: the check asked for the panel of scenarios of a screen or of the assembly.
  useEffect(() => {
    if (asked.dialog) setDialog('scenarios');
  }, [asked, setDialog]);
  // E-12: bottom sheet panel navigation on mobile (< 768 px). null — шторка свёрнута, холст виден целиком.
  const [mobilePanel, setMobilePanel] = useState<'left' | 'right' | null>('left');
  const selLen = useSyncExternalStore(store.subscribe, () => store.getState().selection.blockIds.length, () => 0);
  const prevSelLen = useRef(0);
  useEffect(() => {
    if (selLen > 0 && prevSelLen.current === 0) setMobilePanel('right');
    prevSelLen.current = selLen;
  }, [selLen]);
  return (
    <>
      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`ed-banner ed-toast ${message.kind === 'ok' ? 'ok' : ''}`} data-testid="editor-message">
          {message.text}
        </p>
      )}
      <div className="ed-body" data-mobile-panel={mobilePanel ?? 'none'}>
        <LeftPanelView />
        <CanvasView />
        <InspectorView />
        <nav className="ed-mobile-nav" aria-label="Панели редактора">
          <button type="button" className="ed-mobile-nav-btn" aria-pressed={mobilePanel === 'left'} aria-label="Слои и экраны" data-testid="mobile-nav-left" onClick={() => setMobilePanel(mobilePanel === 'left' ? null : 'left')}>
            Слои
          </button>
          <button type="button" className="ed-mobile-nav-btn" aria-pressed={mobilePanel === 'right'} aria-label="Свойства блока" data-testid="mobile-nav-right" onClick={() => setMobilePanel(mobilePanel === 'right' ? null : 'right')}>
            Свойства
          </button>
        </nav>
      </div>
      {save.status === 'conflict' && <ConflictDialog />}
      {dialog === 'history' && <HistoryDialog onClose={() => setDialog(null)} />}
      {dialog === 'logic' && <LogicDialog onClose={() => setDialog(null)} />}
      {dialog === 'scenarios' && <ScenarioDialog onClose={() => setDialog(null)} />}
      {dialog === 'theme' && <ThemeDialog onClose={() => setDialog(null)} />}
      {dialog === 'preview' && <PreviewDialog doc={store.getState().doc} onClose={() => setDialog(null)} />}
    </>
  );
}
