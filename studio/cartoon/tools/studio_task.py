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

def file_hash(path):
    with Path(path).open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def artifacts_match(receipt):
    try:
        files = receipt['artifacts']
        return isinstance(files, dict) and bool(files) and all(
            Path(path).is_absolute() and file_hash(path) == digest
            for path, digest in files.items()
        )
    except (OSError, ValueError, KeyError, TypeError):
        return False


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
    recover = commands.add_parser('recover', help='close a lease after verifying its executor has stopped')
    recover.add_argument('lease')
    recover.add_argument('--executor-stopped', required=True, metavar='EVIDENCE')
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
            if not isinstance(card, dict) or not required <= card.keys() or card.keys() - (required | {'input_files'}):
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
            inputs = card.get('input_files', [])
            if not isinstance(inputs, list) or not all(isinstance(path, str) and Path(path).is_absolute() for path in inputs):
                parser.error('input_files must contain absolute paths')
            try:
                input_hashes = {path: file_hash(path) for path in inputs}
            except OSError as exc:
                parser.error(f'could not read input: {exc.filename}')
            identity = {'card': card, 'input_hashes': input_hashes} if inputs else card
            fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
            rows = db.execute('SELECT fingerprint,status,receipt,lease FROM attempts WHERE task=? ORDER BY rowid DESC', (card['id'],)).fetchall()
            if any(status == 'running' for _, status, _, _ in rows):
                parser.error('task already claimed; reconcile the existing lease')
            for dependency in card['depends_on']:
                row = db.execute("SELECT receipt FROM attempts WHERE lease=? AND status='done'", (dependency,)).fetchone()
                if not row or not artifacts_match(json.loads(row[0])):
                    parser.error(f'dependency incomplete or artifact unavailable: {dependency}')
            invalidated = False
            count = 0
            for key, status, receipt, previous_lease in rows:
                if key == fingerprint and status == 'done':
                    if artifacts_match(json.loads(receipt)):
                        print(json.dumps({'status': 'reuse', 'lease': previous_lease, 'receipt': json.loads(receipt)}, ensure_ascii=False))
                        return
                    invalidated = True
                    break
                count += key == fingerprint and status == 'failed'
            if count >= 2:
                parser.error('two failures on the same card; record a changed approach')
            lease = str(uuid4())
            db.execute('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, NULL, NULL)',
                       (lease, card['id'], fingerprint, 'running', time.time()))
            db.commit()
            result = {'status': 'claimed', 'lease': lease, 'role': role,
                      'card_bytes': len(raw), 'card': card, 'replacing_unavailable_artifact': invalidated}
        elif args.command in ('finish', 'recover'):
            if args.command == 'recover':
                raw = json.dumps({'evidence': args.executor_stopped, 'recovered': True}).encode()
                status = 'failed'
            else:
                raw = args.receipt.read_bytes()
                status = args.status
            if len(raw) > 4096:
                parser.error('receipt must be at most 4096 bytes')
            receipt = json.loads(raw)
            if not isinstance(receipt, dict) or not isinstance(receipt.get('evidence'), str) or not receipt['evidence'].strip():
                parser.error('receipt needs a short evidence reference')
            if status == 'done' and not artifacts_match(receipt):
                parser.error('done requires artifacts with absolute paths and matching SHA-256')
            updated = db.execute("""UPDATE attempts SET status=?, elapsed=MAX(0,?-started), receipt=?
                                    WHERE lease=? AND status='running'""",
                                 (status, time.time(), raw.decode('utf-8'), args.lease))
            if updated.rowcount != 1:
                parser.error('lease is no longer active')
            db.commit()
            result = {'status': status, 'lease': args.lease}
        else:
            result = [
                dict(zip(('lease', 'id', 'status', 'elapsed_seconds', 'receipt'), (*row[:4], json.loads(row[4]) if row[4] else None)))
                for row in db.execute('SELECT lease,task,status,elapsed,receipt FROM attempts ORDER BY rowid')
            ]
        print(json.dumps(result, ensure_ascii=False))


if __name__ == '__main__':
    main()
