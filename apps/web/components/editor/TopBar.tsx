'use client';
import Link from 'next/link';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { api, errorText, isApiError, upload } from '../../lib/api-browser';
import { setOgSnapshot, setTitle } from '../../lib/editor/commands';
import { snapshotFirstScreen } from '../../lib/editor/snapshot';
import { AgeRatingDialog } from './AgeRatingDialog';
import { PassDialog } from './PassDialog';
import { useEditor, useEnv } from './context';

const STATUS_NAMES = { DRAFT: 'Черновик', PUBLISHED: 'Опубликована', CLOSED: 'Закрыта' } as const;

/** E-16 · the top bar: title, save status, undo/redo, history, preview, publish. */
export function TopBar({ status, onStatus, onPreview, onHistory, onLogic, onScenarios, onTheme, onLessons }: { status: keyof typeof STATUS_NAMES; onStatus: (s: keyof typeof STATUS_NAMES) => void; onPreview: () => void; onHistory: () => void; onLogic: () => void; onScenarios: () => void; onTheme: () => void; onLessons: () => void }) {
  const { saver, projectId, store, flash, media } = useEnv();
  const title = useEditor((s) => s.doc.meta.title);
  const apply = useEditor((s) => s.apply);
  const canUndo = useEditor((s) => s.past.length > 0 && s.gesture === null);
  const canRedo = useEditor((s) => s.future.length > 0 && s.gesture === null);
  const save = useSyncExternalStore(saver.subscribe, () => saver.state, () => saver.state);
  const [publishing, setPublishing] = useState(false);
  // Опубликованная версия — копия черновика на момент публикации; правки после неё доходят до людей только новой публикацией.
  const [publishedDoc, setPublishedDoc] = useState<unknown>(null);
  // Only «есть неопубликованные правки» is followed, not the document: the bar is not drawn again on every movement of a block (E-05).
  const docChanged = useEditor((s) => s.doc !== publishedDoc);
  const hasUnpublished = status !== 'PUBLISHED' || publishedDoc === null || docChanged;
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [passReasons, setPassReasons] = useState<string[] | null>(null);
  const [askAge, setAskAge] = useState(false);

  // Человек вернулся из ЮKassa: оплата подтверждается у провайдера не мгновенно, поэтому сразу говорим, что делать дальше.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('paid')) return;
    url.searchParams.delete('paid');
    window.history.replaceState(null, '', url.pathname + url.search);
    flash('Спасибо! Как только платёж подтвердится, нажмите «Опубликовать» ещё раз.', 'ok');
  }, [flash]);

  const saveAsTemplate = async () => {
    setSavingTemplate(true);
    try {
      await saver.flush();
      await api(`/templates`, { method: 'POST', body: { projectId } });
      flash('Шаблон сохранён.', 'ok');
    } catch (e) {
      flash(errorText(e), 'error');
    } finally {
      setSavingTemplate(false);
    }
  };

  /**
   * PL-04 · перед публикацией делаем снимок первого экрана для превью ссылки. Если автор выбрал свою картинку, снимок не нужен.
   * Не вышло — публикуем без снимка. Возвращает снимок, который нужно убрать после успешной публикации (прежний).
   */
  const refreshSnapshot = async (generation: number): Promise<string | null> => {
    const current = store.getState().doc;
    if (current.meta.ogImage) return null;
    try {
      const blob = await snapshotFirstScreen(current, media.resolver);
      if (!blob || !saver.isCurrentDocument(generation)) return null;
      const form = new FormData();
      form.append('file', blob, 'preview.png');
      const item = await upload<{ id: string }>('/media', form);
      if (!saver.isCurrentDocument(generation)) {
        void api(`/media/${encodeURIComponent(item.id)}`, { method: 'DELETE' }).catch(() => undefined);
        return null;
      }
      const previous = current.meta.ogSnapshot?.source === 'media' ? current.meta.ogSnapshot.id : null;
      apply(setOgSnapshot(item.id), { label: 'Превью ссылки' });
      await saver.flush();
      return previous;
    } catch {
      return null;
    }
  };

  const publish = async (ageKnown = false) => {
    const generation = saver.documentGeneration;
    if (!saver.isCurrentDocument(generation)) return;
    setPublishing(true);
    try {
      await saver.flush();
      if (!saver.isCurrentDocument(generation)) return;
      if (saver.state.status === 'conflict' || saver.state.status === 'error') {
        flash(
          saver.state.status === 'conflict'
            ? 'Не опубликовано: эту сборку изменили в другом окне или на другом устройстве, поэтому ваши правки пока не сохранены. Выберите версию, которую оставить (в окне с выбором на экране), и нажмите «Опубликовать» ещё раз.'
            : `Не опубликовано: правки не сохранились (${saver.state.text}). Проверьте интернет и войдите заново, если нужно. Когда сверху появится «Сохранено», нажмите «Опубликовать» ещё раз.`,
          'error',
        );
        return;
      }
      // P8.7: no age category yet — ask for it right here instead of failing after the click.
      if (!ageKnown) {
        const access = await api<{ ageRating?: number | null; ageRatingRequired?: boolean }>(`/projects/${encodeURIComponent(projectId)}/access-settings`);
        if (!saver.isCurrentDocument(generation)) return;
        if (access.ageRatingRequired && (access.ageRating === undefined || access.ageRating === null)) {
          setAskAge(true);
          return;
        }
      }
      const previousSnapshot = await refreshSnapshot(generation);
      if (!saver.isCurrentDocument(generation)) return;
      const sent = store.getState().doc;
      const result = await api<{ review?: boolean; warnings?: string[] } | null>(`/projects/${encodeURIComponent(projectId)}/publish`, { method: 'POST' });
      setPublishedDoc(sent);
      if (previousSnapshot) void api(`/media/${encodeURIComponent(previousSnapshot)}`, { method: 'DELETE' }).catch(() => undefined);
      // P9.1 (TS-03): a new account that names a bank or a state body waits for a moderator — the link does not open yet.
      if (result?.review) {
        onStatus('CLOSED');
        flash('Сборка отправлена на проверку модератору: в ней названы организации или есть слова, которые мы смотрим вручную. Ссылка заработает, как только проверка закончится — обычно в течение суток. Мы напишем в уведомлениях.', 'ok');
        return;
      }
      onStatus('PUBLISHED');
      const { slug } = await api<{ slug: string }>(`/projects/${encodeURIComponent(projectId)}`);
      const warning = result?.warnings && result.warnings.length > 0 ? ` Обратите внимание: ${result.warnings[0]}` : '';
      flash(`Сборка опубликована: ${window.location.origin}/s/${slug}. QR-код можно взять в кабинете.${warning}`, 'ok');
    } catch (e) {
      if (!saver.isCurrentDocument(generation)) return;
      const issues = isApiError(e) ? (e.issues ?? []) : [];
      if (isApiError(e) && issues.some((i) => i.code === 'NO_AGE_RATING')) {
        setAskAge(true);
        return;
      }
      if (isApiError(e) && e.status === 402 && e.code === 'PLAN_LIMIT') {
        setPassReasons(issues.length > 0 ? issues.map((i) => i.message) : [e.message]);
        return;
      }
      flash(issues.length > 0 ? `${errorText(e)} ${issues.slice(0, 3).map((i) => i.message).join('; ')}${issues.length > 3 ? '…' : ''} Полный список — «Логика» → «Проверка».` : errorText(e), 'error');
    } finally {
      setPublishing(false);
    }
  };

  return (
    <header className="ed-top" aria-label="Верхняя панель">
      <Link href="/cabinet/projects" className="ed-btn" style={{ textDecoration: 'none' }}>
        ← Мои сборки
      </Link>
      <input
        className="ed-title"
        aria-label="Название сборки"
        value={title}
        maxLength={120}
        onChange={(e) => apply(setTitle(e.target.value), { label: 'Название сборки', mergeKey: 'title' })}
        onBlur={(e) => {
          if (!e.target.value.trim()) flash('Название не может быть пустым.', 'error');
        }}
      />
      <div className="ed-top-tools">
      <span className="ed-status" role="status" aria-live="polite" data-testid="save-status" data-status={save.status}>
        {save.text}
      </span>
      <span className="ed-spacer" />
      <button type="button" className="ed-btn" onClick={() => store.getState().undo()} disabled={!canUndo} aria-label="Отменить" title="Отменить (Ctrl+Z)">
        ↶ Отменить
      </button>
      <button type="button" className="ed-btn" onClick={() => store.getState().redo()} disabled={!canRedo} aria-label="Повторить" title="Повторить (Ctrl+Shift+Z)">
        ↷ Повторить
      </button>
      <button type="button" className="ed-btn" onClick={onHistory} title="Прошлые версии сборки: посмотреть и вернуться к любой">
        История
      </button>
      <button type="button" className="ed-btn" data-lesson="theme" onClick={onTheme} title="Цвета, шрифты и скругления всей сборки">
        Тема
      </button>
      <button type="button" className="ed-btn" data-lesson="scenarios" onClick={onScenarios} title="Что происходит по нажатию, таймеру и другим событиям: «Когда → Если → Сделать»">
        Сценарии
      </button>
      <button type="button" className="ed-btn" onClick={onLogic} title="Переменные, баллы и результаты теста">
        Логика
      </button>
      <a className="ed-btn" data-testid="project-settings-link" href={`/cabinet/projects/${encodeURIComponent(projectId)}?tab=settings`} title="Доступ, лимиты, пароль, сроки и возрастная категория сборки (откроется в кабинете)">
        Настройки
      </a>
      <button type="button" className="ed-btn" onClick={onLessons} title="Короткие уроки: как собрать сборку шаг за шагом">
        Уроки
      </button>
      <button type="button" className="ed-btn" data-testid="tool-template-save" onClick={() => void saveAsTemplate()} disabled={savingTemplate} title="Сохранить эту сборку как шаблон, чтобы начинать новые с неё">
        {savingTemplate ? 'Сохраняем…' : 'Шаблон'}
      </button>
      <button type="button" className="ed-btn" data-lesson="preview" onClick={onPreview} title="Пройти сборку так, как её увидят участники">
        Предпросмотр
      </button>
      <span className="ed-hint" data-testid="project-status">
        {STATUS_NAMES[status]}
      </span>
      </div>
      <button type="button" className="ed-btn primary" onClick={() => void publish()} disabled={publishing || !hasUnpublished}>
        {publishing ? 'Публикуем…' : status === 'PUBLISHED' ? 'Опубликовать изменения' : 'Опубликовать'}
      </button>
      {askAge && (
        <AgeRatingDialog
          projectId={projectId}
          onClose={() => setAskAge(false)}
          onChosen={() => {
            setAskAge(false);
            void publish(true);
          }}
        />
      )}
      {passReasons && <PassDialog projectId={projectId} reasons={passReasons} onClose={() => setPassReasons(null)} />}
    </header>
  );
}
