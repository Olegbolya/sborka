'use client';
import { useState } from 'react';
import { api, upload } from '../../../lib/api-browser';
import { Badge, Field, Notice, css, useAction, useLoad } from '../../../components/admin/ui';
import { dateTime } from '../../../lib/admin/format';

/**
 * AD-10 · LB-04 · LB-05 · the platform library in the admin: collections, items with their licence cards, upload one by one or a
 * ZIP with a CSV description, withdrawal with a reason, the licence manifest. The library stays empty until the owner fills it.
 */

type Kind = 'STICKERS' | 'REACTIONS' | 'BACKGROUNDS' | 'SOUNDS' | 'FONTS' | 'ANIMATIONS';
type License = 'OWN' | 'OFL' | 'CC0' | 'MIT' | 'APACHE' | 'CC_BY' | 'LICENSED';

interface Collection {
  id: string;
  kind: Kind;
  title: string;
  sort: number;
  active: boolean;
}

interface Item {
  id: string;
  title: string;
  license: License;
  author: string;
  source: string;
  attribution: string | null;
  tags: string[];
  active: boolean;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  mediaId: string | null;
  fontId: string | null;
  mediaStatus: string | null;
  mediaKind: string | null;
}

interface ManifestRow {
  title: string;
  license: License;
  author: string;
  source: string;
  attribution: string | null;
  collectionTitle: string;
  collectionKind: Kind;
}

const KIND_LABEL: Record<Kind, string> = { STICKERS: 'Стикеры', REACTIONS: 'Реакции', BACKGROUNDS: 'Фоны', SOUNDS: 'Звуки', FONTS: 'Шрифты', ANIMATIONS: 'Анимации' };
const LICENSE_LABEL: Record<License, string> = {
  OWN: 'Своя работа',
  OFL: 'Открытая лицензия шрифтов (OFL)',
  CC0: 'Общественное достояние (CC0)',
  MIT: 'Лицензия MIT',
  APACHE: 'Лицензия Apache 2.0',
  CC_BY: 'С указанием автора (CC BY)',
  LICENSED: 'Купленная лицензия',
};
const FILE_STATUS: Record<string, { text: string; color: string }> = {
  UPLOADED: { text: 'ждёт проверки', color: '#d97706' },
  PROCESSING: { text: 'проверяется', color: '#d97706' },
  READY: { text: 'файл готов', color: '#16a34a' },
  REJECTED: { text: 'файл отклонён', color: '#dc2626' },
  BLOCKED: { text: 'файл заблокирован', color: '#dc2626' },
};

/** A file input with Russian text: the native one shows the browser's own words («Choose File»). */
function FilePicker({ label, accept, file, onChange, resetKey }: { label: string; accept?: string; file: File | null; onChange: (f: File | null) => void; resetKey?: number }) {
  return (
    <label style={{ ...css.row, gap: 8, position: 'relative', cursor: 'pointer' }}>
      <span style={css.btnLight}>Выбрать файл</span>
      <input key={resetKey} type="file" accept={accept} aria-label={label} style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} onChange={(e) => onChange(e.target.files?.[0] ?? null)} />
      <span style={css.muted}>{file ? file.name : 'файл не выбран'}</span>
    </label>
  );
}

const csvCell = (v: string): string => (/[",\n;]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function LicenseSelect({ value, onChange }: { value: License | ''; onChange: (v: License | '') => void }) {
  return (
    <select style={css.input} value={value} onChange={(e) => onChange(e.target.value as License | '')} aria-label="Лицензия">
      <option value="">— выберите —</option>
      {(Object.keys(LICENSE_LABEL) as License[]).map((l) => <option key={l} value={l}>{LICENSE_LABEL[l]}</option>)}
    </select>
  );
}

function ItemRow({ item, onDone }: { item: Item; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  const file = item.mediaStatus ? FILE_STATUS[item.mediaStatus] : null;
  return (
    <li style={{ ...css.card, listStyle: 'none' }} data-testid="library-item">
      <div style={css.row}>
        <strong>{item.title}</strong>
        <Badge color={item.active ? '#16a34a' : '#6b665d'}>{item.active ? 'В библиотеке' : 'Снята'}</Badge>
        {file ? <Badge color={file.color}>{file.text}</Badge> : null}
        {item.fontId ? <span style={css.muted}>шрифт {item.fontId}</span> : null}
      </div>
      <p style={{ ...css.muted, margin: '6px 0' }}>
        {LICENSE_LABEL[item.license] ?? item.license} · автор: {item.author} · источник: {item.source}
        {item.attribution ? ` · подпись: ${item.attribution}` : ''}
        {item.tags.length ? ` · метки: ${item.tags.join(', ')}` : ''}
      </p>
      {!item.active ? (
        <p style={css.muted}>Снята {item.withdrawnAt ? dateTime(item.withdrawnAt) : ''}{item.withdrawReason ? `: ${item.withdrawReason}` : ''}</p>
      ) : (
        <>
          <Notice error={error} ok={ok} />
          <div style={{ ...css.row, alignItems: 'flex-end' }}>
            <Field label="Причина снятия (её увидят создатели, у которых этот ресурс в сборках)">
              <input style={css.input} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
            </Field>
            <button
              type="button"
              style={css.btnDanger}
              disabled={busy || reason.trim() === ''}
              onClick={() => {
                if (!window.confirm(`Снять «${item.title}» из библиотеки? В опубликованных сборках вместо него появится заглушка, создатели получат уведомление.`)) return;
                void run(() => api(`/admin/library/items/${item.id}`, { method: 'DELETE', body: { reason: reason.trim() } }), 'Снята из библиотеки');
              }}
            >
              Снять
            </button>
          </div>
        </>
      )}
    </li>
  );
}

function AddItemForm({ collection, onDone }: { collection: Collection; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [fontId, setFontId] = useState('');
  const [title, setTitle] = useState('');
  const [license, setLicense] = useState<License | ''>('');
  const [author, setAuthor] = useState('');
  const [source, setSource] = useState('');
  const [attribution, setAttribution] = useState('');
  const [tags, setTags] = useState('');
  const [inputKey, setInputKey] = useState(0);
  const { busy, error, ok, run } = useAction(onDone);
  const isFont = collection.kind === 'FONTS';
  const ready = title.trim() && license && author.trim() && source.trim() && (isFont ? fontId.trim() : file);
  const add = async () => {
    const card = { collectionId: collection.id, title: title.trim(), license, author: author.trim(), source: source.trim(), attribution: attribution.trim() };
    const done = await run(async () => {
      if (isFont) {
        await api('/admin/library/items', { method: 'POST', body: { ...card, fontId: fontId.trim(), tags: tags.split(/[|,]/).map((t) => t.trim()).filter(Boolean) } });
        return;
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(card)) form.append(k, v);
      form.append('tags', tags);
      form.append('file', file!, file!.name);
      await upload('/admin/library/items/upload', form);
    }, 'Добавлено. Файл появится у создателей после проверки антивирусом.');
    if (done) {
      setFile(null);
      setFontId('');
      setTitle('');
      setTags('');
      setInputKey((k) => k + 1);
    }
  };
  return (
    <div style={{ marginTop: 12 }}>
      <h4 style={{ margin: '0 0 8px' }}>Добавить по одному</h4>
      <Notice error={error} ok={ok} />
      <div style={{ ...css.row, alignItems: 'flex-end' }}>
        {isFont ? (
          <Field label="Номер загруженного шрифта">
            <input style={css.input} value={fontId} onChange={(e) => setFontId(e.target.value)} />
          </Field>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, flex: '1 1 220px', minWidth: 0 }}>
            <span style={{ color: 'var(--muted)' }}>Файл (до 20 МБ)</span>
            <FilePicker label="Файл для библиотеки" file={file} onChange={setFile} resetKey={inputKey} />
          </div>
        )}
        <Field label="Название"><input style={css.input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
        <Field label="Лицензия"><LicenseSelect value={license} onChange={setLicense} /></Field>
        <Field label="Автор"><input style={css.input} value={author} onChange={(e) => setAuthor(e.target.value)} maxLength={200} /></Field>
        <Field label="Источник (ссылка или «своя работа»)"><input style={css.input} value={source} onChange={(e) => setSource(e.target.value)} maxLength={500} /></Field>
        <Field label="Подпись автора, если лицензия требует"><input style={css.input} value={attribution} onChange={(e) => setAttribution(e.target.value)} maxLength={500} /></Field>
        <Field label="Метки через запятую"><input style={css.input} value={tags} onChange={(e) => setTags(e.target.value)} /></Field>
        <button type="button" style={css.btn} disabled={busy || !ready} onClick={() => void add()}>Добавить</button>
      </div>
      <p style={css.muted}>Нажимая «Добавить», вы подтверждаете, что у платформы есть права на этот файл по указанной лицензии.</p>
    </div>
  );
}

function CollectionCard({ c, onDone }: { c: Collection; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const items = useLoad<Item[]>(() => (open ? api<Item[]>(`/admin/library/collections/${c.id}/items`) : Promise.resolve([])), [open, c.id]);
  const { busy, error, ok, run } = useAction(onDone);
  const active = (items.data ?? []).filter((i) => i.active).length;
  return (
    <article style={css.card} aria-label={`Коллекция ${c.title}`} data-testid="library-collection">
      <div style={css.row}>
        <strong>{c.title}</strong>
        <Badge color="#6b665d">{KIND_LABEL[c.kind]}</Badge>
        <span style={css.muted}>номер для CSV: <code>{c.id}</code></span>
        <button type="button" style={css.btnLight} onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Свернуть' : 'Открыть'}</button>
        <button
          type="button"
          style={css.btnDanger}
          disabled={busy}
          onClick={() => {
            if (!window.confirm(`Удалить коллекцию «${c.title}» вместе со всеми её единицами? Это нельзя отменить.`)) return;
            void run(() => api(`/admin/library/collections/${c.id}`, { method: 'DELETE' }), 'Коллекция удалена');
          }}
        >
          Удалить коллекцию
        </button>
      </div>
      <Notice error={error} ok={ok} />
      {open ? (
        <>
          <Notice error={items.error} />
          {items.data ? (
            <>
              <p style={css.muted}>Единиц: {items.data.length}, в библиотеке: {active}</p>
              <ul style={{ padding: 0, margin: 0 }}>{items.data.map((i) => <ItemRow key={i.id} item={i} onDone={items.reload} />)}</ul>
            </>
          ) : null}
          <AddItemForm collection={c} onDone={items.reload} />
        </>
      ) : null}
    </article>
  );
}

function CreateCollection({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<Kind>('STICKERS');
  const [title, setTitle] = useState('');
  const { busy, error, ok, run } = useAction(onDone);
  return (
    <section style={css.card} aria-label="Новая коллекция">
      <Notice error={error} ok={ok} />
      <div style={{ ...css.row, alignItems: 'flex-end' }}>
        <Field label="Вид">
          <select style={css.input} value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {(Object.keys(KIND_LABEL) as Kind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </Field>
        <Field label="Название коллекции"><input style={css.input} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={100} /></Field>
        <button
          type="button"
          style={css.btn}
          disabled={busy || title.trim() === ''}
          onClick={() => void run(() => api('/admin/library/collections', { method: 'POST', body: { kind, title: title.trim() } }), 'Коллекция создана').then((done) => done && setTitle(''))}
        >
          Создать коллекцию
        </button>
      </div>
    </section>
  );
}

function ImportZip({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<{ imported: number; errors: string[] } | null>(null);
  const { busy, error, ok, run } = useAction(onDone);
  const go = () =>
    run(async () => {
      const form = new FormData();
      form.append('file', file!, file!.name);
      setResult(await upload<{ imported: number; errors: string[] }>('/admin/library/import', form));
    }, 'Архив обработан');
  return (
    <section style={css.card} aria-label="Загрузка архивом">
      <p style={{ margin: '0 0 8px' }}>
        Архив ZIP (до 50 МБ, до 500 файлов, каждый до 20 МБ) с файлами и таблицей CSV. Первая строка таблицы:
      </p>
      {/* ui-language-ok: названия колонок таблицы CSV — служебные имена, их нужно вписать в файл как есть */}
      <pre style={{ ...css.muted, whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>filename,collection_id,title,license,author,source,attribution,tags</pre>
      <p style={css.muted}>
        {/* ui-language-ok: служебные имена колонок и значений лицензии в таблице CSV вписываются как есть */}
        В колонке collection_id — номер коллекции (показан у каждой коллекции), в license — OWN, OFL, CC0, MIT, APACHE, CC_BY или LICENSED, метки — через «|». Шрифты архивом не загружаются.
      </p>
      <Notice error={error} ok={ok} />
      <div style={css.row}>
        <FilePicker label="Архив ZIP" accept=".zip,application/zip" file={file} onChange={setFile} />
        <button type="button" style={css.btn} disabled={busy || !file} onClick={() => void go()}>Загрузить архив</button>
      </div>
      {result ? (
        <div data-testid="library-import-result" style={{ marginTop: 8 }}>
          <p style={{ margin: '0 0 4px' }}>Добавлено: {result.imported}{result.errors.length ? `, не добавлено: ${result.errors.length}` : ''}</p>
          {result.errors.length ? <ul style={css.muted}>{result.errors.map((e) => <li key={e}>{e}</li>)}</ul> : null}
        </div>
      ) : null}
    </section>
  );
}

function Manifest() {
  const { busy, error, ok, run } = useAction();
  const download = () =>
    run(async () => {
      const rows = await api<ManifestRow[]>('/admin/library/licenses');
      const head = ['Коллекция', 'Вид', 'Название', 'Лицензия', 'Автор', 'Источник', 'Подпись'];
      const lines = [head, ...rows.map((r) => [r.collectionTitle, KIND_LABEL[r.collectionKind] ?? r.collectionKind, r.title, LICENSE_LABEL[r.license] ?? r.license, r.author, r.source, r.attribution ?? ''])];
      const blob = new Blob(['﻿' + lines.map((l) => l.map(csvCell).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'manifest-licenzij.csv';
      a.click();
      URL.revokeObjectURL(a.href);
    }, 'Манифест скачан');
  return (
    <section style={css.card} aria-label="Манифест лицензий">
      <p style={{ margin: '0 0 8px' }}>Все единицы, которые сейчас в библиотеке, с карточками лицензий — таблица для проверки прав.</p>
      <Notice error={error} ok={ok} />
      <button type="button" style={css.btnLight} disabled={busy} onClick={() => void download()}>Скачать манифест лицензий</button>
    </section>
  );
}

export default function AdminLibraryPage() {
  const collections = useLoad<Collection[]>(() => api<Collection[]>('/admin/library/collections'));
  return (
    <main style={css.page}>
      <h1 style={css.h1}>Библиотека</h1>
      <p style={css.muted}>
        Стикеры, реакции, фоны, звуки, шрифты и анимации, которые создатели берут в сборки. Добавляйте только файлы, на которые у платформы есть права: каждая единица хранит карточку лицензии.
      </p>
      <Notice error={collections.error} />
      <h2 style={css.h2}>Коллекции</h2>
      <CreateCollection onDone={collections.reload} />
      {collections.data?.length === 0 ? <p style={css.muted}>Коллекций пока нет. Создайте первую.</p> : null}
      {collections.data?.map((c) => <CollectionCard key={c.id} c={c} onDone={collections.reload} />)}
      <h2 style={css.h2}>Загрузка архивом</h2>
      <ImportZip onDone={collections.reload} />
      <h2 style={css.h2}>Манифест лицензий</h2>
      <Manifest />
    </main>
  );
}
