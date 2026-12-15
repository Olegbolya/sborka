"""Claim compact studio tasks and record outcomes in a local SQLite ledger."""
import argparse
import hashlib
import json
import sqlite3
import time
from pathlib import Path
from uuid import uuid4

ROUTES = {
    'approved_script': 'creative_producer',
    'format_hypothesis': 'growth_analyst',
    'script': 'content_strategist',
    'architecture': 'tech_lead',
    'product': 'product_manager',
    'code_fix': 'fullstack_dev',
    'review': 'qa_security',
    'publication_prep': 'smm_manager',
    'publication_analysis': 'growth_analyst',
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    claim = commands.add_parser('claim')
    claim.add_argument('card', type=Path)
    finish = commands.add_parser('finish')
    finish.add_argument('lease')
    finish.add_argument('status', choices=('done', 'failed'))
    finish.add_argument('receipt', type=Path)
    commands.add_parser('status')
    args = parser.parse_args()
    with sqlite3.connect(args.db) as db:
        db.execute("""CREATE TABLE IF NOT EXISTS attempts (
            lease TEXT PRIMARY KEY, task TEXT NOT NULL, fingerprint TEXT NOT NULL,
            status TEXT NOT NULL, started REAL NOT NULL, elapsed REAL, receipt TEXT
        )""")
        # Serialize duplicate checks and state changes across local sessions.
        db.execute('BEGIN IMMEDIATE')
        if args.command == 'claim':
            raw = args.card.read_bytes()
            if len(raw) > 4096:
                parser.error('task cards must be at most 4096 bytes')
            card = json.loads(raw)
            required = {'id', 'kind', 'goal', 'inputs', 'decision_refs', 'acceptance', 'approach', 'depends_on'}
            if not isinstance(card, dict) or set(card) != required:
                parser.error('invalid task card fields')
            for field in ('id', 'goal', 'acceptance', 'approach'):
                if not isinstance(card[field], str) or not card[field].strip():
                    parser.error(f'invalid {field}')
            for field in ('inputs', 'decision_refs', 'depends_on'):
                if not isinstance(card[field], list) or not all(isinstance(x, str) and x.strip() for x in card[field]):
                    parser.error(f'invalid {field}')
            role = ROUTES.get(card['kind'])
            if not role:
                parser.error('unsupported task kind')
            fingerprint = hashlib.sha256(json.dumps(card, sort_keys=True).encode()).hexdigest()
            rows = db.execute('SELECT fingerprint,status,receipt FROM attempts WHERE task=? ORDER BY rowid DESC', (card['id'],)).fetchall()
            if any(status == 'running' for _, status, _ in rows):
                parser.error('task already claimed; reconcile the existing lease')
            count = 0
            for key, status, receipt in rows:
                if key == fingerprint and status == 'done':
                    print(json.dumps({'status': 'reuse', 'receipt': json.loads(receipt)}, ensure_ascii=False))
                    return
                count += key == fingerprint and status == 'failed'
            if count >= 2:
                parser.error('two failures on the same card; record a changed approach')
            for dependency in card['depends_on']:
                # Dependencies refer to specific successful leases, not moving task names.
                if not db.execute("SELECT 1 FROM attempts WHERE lease=? AND status='done'", (dependency,)).fetchone():
                    parser.error(f'dependency incomplete: {dependency}')
            lease = str(uuid4())
            db.execute('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, NULL, NULL)',
                       (lease, card['id'], fingerprint, 'running', time.time()))
            db.commit()
            result = {'status': 'claimed', 'lease': lease, 'role': role,
                      'card_bytes': len(raw), 'card': card}
        elif args.command == 'finish':
            raw = args.receipt.read_bytes()
            if len(raw) > 4096:
                parser.error('receipt must be at most 4096 bytes')
            receipt = json.loads(raw)
            if not isinstance(receipt, dict) or not isinstance(receipt.get('evidence'), str) or not receipt['evidence'].strip():
                parser.error('receipt needs a short evidence reference')
            updated = db.execute("""UPDATE attempts SET status=?, elapsed=MAX(0,?-started), receipt=?
                                    WHERE lease=? AND status='running'""",
                                 (args.status, time.time(), raw.decode('utf-8'), args.lease))
            if updated.rowcount != 1:
                parser.error('lease is no longer active')
            db.commit()
            result = {'status': args.status, 'lease': args.lease}
        else:
            result = [
                dict(zip(('lease', 'id', 'status', 'elapsed_seconds', 'receipt'), (*row[:4], json.loads(row[4]) if row[4] else None)))
                for row in db.execute('SELECT lease,task,status,elapsed,receipt FROM attempts ORDER BY rowid')
            ]
        print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
