'use client';
import { type Screen, type Variable } from '@blokum/schema';
import { useCallback } from 'react';
import { copyScreen, pasteScreen } from '../../lib/editor/clipboard';
import { useEditor, useEnv } from './context';

export interface TemplateItem { id: string; name: string; category: string | null; coverMediaId: string | null; isSystem: boolean }
export interface TemplateContent { id: string; name: string; screens: Screen[]; variables: Variable[] }

/**
 * TPL-02 · один экран шаблона вставляется после текущего вместе с переменными, которые ему нужны. Общая вставка для вкладки
 * «Шаблоны» и поиска вкладки «Добавить» (E-14).
 */
export function useInsertTemplateScreen(): (content: TemplateContent, fromScreenId: string) => void {
  const { flash } = useEnv();
  const apply = useEditor((s) => s.apply);
  const selectScreen = useEditor((s) => s.selectScreen);
  const screenId = useEditor((s) => s.selection.screenId);
  const doc = useEditor((s) => s.doc);
  return useCallback(
    (content: TemplateContent, fromScreenId: string) => {
      const payload = copyScreen({ ...doc, screens: content.screens, variables: content.variables }, fromScreenId);
      if (!payload) return;
      let created = '';
      apply(pasteScreen(payload, screenId, (c) => (created = c.id)), { label: 'Вставить экран из шаблона' });
      if (created) {
        selectScreen(created);
        flash('Экран вставлен после текущего.', 'ok');
      } else flash('Не удалось вставить: в сборке уже 50 экранов или слишком много переменных.', 'error');
    },
    [doc, apply, screenId, selectScreen, flash],
  );
}
