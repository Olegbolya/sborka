'use client';
import { type Screen, type Variable } from '@blokum/schema';
import { useCallback, useRef } from 'react';
import { api, errorText } from '../../lib/api-browser';
import { copyScreen, pasteScreen } from '../../lib/editor/clipboard';
import { loadEditorFonts } from '../../lib/editor/fonts';
import { useEnv } from './context';

export interface TemplateItem { id: string; name: string; category: string | null; coverMediaId: string | null; isSystem: boolean }
export interface TemplateContent { id: string; name: string; screens: Screen[]; variables: Variable[] }

/**
 * TPL-02 · один экран шаблона вставляется после текущего вместе с переменными, которые ему нужны. Общая вставка для вкладки
 * «Шаблоны» и поиска вкладки «Добавить» (E-14).
 */
export function useInsertTemplateScreen(): (content: TemplateContent, fromScreenId: string) => Promise<void> {
  const { flash, media, saver, store } = useEnv();
  const inserting = useRef(false);
  return useCallback(
    async (content: TemplateContent, fromScreenId: string) => {
      const generation = saver.documentGeneration;
      if (inserting.current || !saver.isCurrentDocument(generation)) return;
      const target = store.getState();
      const payload = copyScreen({ ...target.doc, screens: content.screens, variables: content.variables }, fromScreenId);
      if (!payload) return;
      let canInsert = false;
      pasteScreen(payload, target.selection.screenId, () => { canInsert = true; })({ ...target.doc, screens: [...target.doc.screens], variables: [...target.doc.variables] });
      if (!canInsert) {
        flash('Не удалось вставить: в сборке уже 50 экранов или слишком много переменных.', 'error');
        return;
      }
      inserting.current = true;
      try {
        const fragment = await api<Pick<TemplateContent, 'screens' | 'variables'>>(`/templates/${content.id}/screens/${fromScreenId}/copy`, { method: 'POST' });
        if (!saver.isCurrentDocument(generation)) return;
        const copied = copyScreen({ ...target.doc, ...fragment }, fromScreenId);
        if (!copied) return;
        let created = '';
        target.apply(pasteScreen(copied, target.selection.screenId, (c) => (created = c.id)), { label: 'Вставить экран из шаблона' });
        if (created) {
          target.selectScreen(created);
          flash('Экран вставлен после текущего.', 'ok');
          void Promise.allSettled([media.load(), loadEditorFonts()]);
        } else flash('Не удалось вставить: в сборке уже 50 экранов или слишком много переменных.', 'error');
      } catch (e) {
        if (saver.isCurrentDocument(generation)) flash(errorText(e), 'error');
      } finally {
        inserting.current = false;
      }
    },
    [store, flash, media, saver],
  );
}
