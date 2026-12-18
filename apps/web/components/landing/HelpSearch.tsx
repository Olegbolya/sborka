'use client';

import { useState } from 'react';
import { searchHelp } from '../../lib/landing/help-search';

export function HelpSearch() {
  const [query, setQuery] = useState('');
  const results = searchHelp(query);
  return (
    <div role="search" className="lp-search">
      <label htmlFor="help-query">Поиск по справке</label>
      <input id="help-query" type="search" maxLength={180} autoComplete="off" placeholder="Например, где взять QR-код?" value={query} onChange={(e) => setQuery(e.target.value)} />
      <div role="status">
        {query.trim().length >= 2 && (results.length ? (
          <ul>{results.map(({ id, title, answer }) => (
            <li key={title}>{id ? <a href={`#${id}`}>{title}</a> : <strong>{title}</strong>}
              {!id && <p>{answer}</p>}
            </li>
          ))}</ul>
        ) : <p>Совпадений нет. Можно <a href="#ask">задать вопрос поддержке</a>.</p>)}
      </div>
    </div>
  );
}
