import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { parseEntryText, type EntryInput } from '../src/cli/stdin.js';

const CLI_PATH = resolve(__dirname, '..', 'src', 'cli', 'index.ts');
const SCHEMA_PATH = resolve(__dirname, 'fixtures', 'whop-ledger.json');

const runCli = (args: string[], input?: string): { stdout: string; status: number } => {
  try {
    const stdout = execFileSync('npx', ['tsx', CLI_PATH, ...args], {
      encoding: 'utf-8',
      input,
      timeout: 30000,
      cwd: resolve(__dirname, '..'),
    });
    return { stdout, status: 0 };
  } catch (err: any) {
    return { stdout: err.stdout ?? '', status: err.status ?? 1 };
  }
};

describe('parseEntryText', () => {
  it('parses JSON array', () => {
    const entries = parseEntryText(
      '[{"type":"payment_payout","parameters":{"psp":"stripe","seller_id":"acme","gross_amount":"10000","platform_fee":"300"}}]'
    );
    expect(entries.length).toBe(1);
    expect(entries[0].type).toBe('payment_payout');
    expect(entries[0].parameters.psp).toBe('stripe');
  });

  it('parses JSONL', () => {
    const text = [
      '{"type":"payment_payout","parameters":{"psp":"stripe","seller_id":"acme","gross_amount":"10000","platform_fee":"300"}}',
      '{"type":"finalize_seller_pending","parameters":{"seller_id":"acme","amount":"9700"}}',
    ].join('\n');
    const entries = parseEntryText(text);
    expect(entries.length).toBe(2);
    expect(entries[1].type).toBe('finalize_seller_pending');
  });

  it('parses human-readable format with braces', () => {
    const entries = parseEntryText(
      'payment_payout { psp=stripe, seller_id=acme, gross_amount=10000, platform_fee=300 }'
    );
    expect(entries.length).toBe(1);
    expect(entries[0].type).toBe('payment_payout');
    expect(entries[0].parameters.gross_amount).toBe('10000');
  });

  it('parses human-readable format without braces', () => {
    const entries = parseEntryText(
      'payment_payout psp=stripe seller_id=acme gross_amount=10000 platform_fee=300'
    );
    expect(entries.length).toBe(1);
    expect(entries[0].parameters.platform_fee).toBe('300');
  });

  it('handles multi-line human-readable', () => {
    const text = [
      'payment_payout { psp=stripe, seller_id=acme, gross_amount=10000, platform_fee=300 }',
      'finalize_seller_pending { seller_id=acme, amount=9700 }',
    ].join('\n');
    const entries = parseEntryText(text);
    expect(entries.length).toBe(2);
  });
});

describe('CLI: validate', () => {
  it('validates a valid schema', () => {
    const { stdout, status } = runCli(['validate', '-s', SCHEMA_PATH]);
    expect(status).toBe(0);
    expect(stdout).toContain('valid');
  });

  it('validates with json output', () => {
    const { stdout, status } = runCli(['validate', '-s', SCHEMA_PATH, '-f', 'json']);
    expect(status).toBe(0);
    const json = JSON.parse(stdout);
    expect(json.valid).toBe(true);
    expect(json.entryTypes).toBeGreaterThan(0);
  });
});

describe('CLI: accounts', () => {
  it('displays chart of accounts', () => {
    const { stdout, status } = runCli(['accounts', '-s', SCHEMA_PATH]);
    expect(status).toBe(0);
    expect(stdout).toContain('assets');
    expect(stdout).toContain('liabilities');
    expect(stdout).toContain('income');
    expect(stdout).toContain('expense');
  });

  it('outputs json format', () => {
    const { stdout, status } = runCli(['accounts', '-s', SCHEMA_PATH, '-f', 'json']);
    expect(status).toBe(0);
    const json = JSON.parse(stdout);
    expect(Array.isArray(json)).toBe(true);
    expect(json.length).toBe(4);
  });
});

describe('CLI: types', () => {
  it('lists entry types', () => {
    const { stdout, status } = runCli(['types', '-s', SCHEMA_PATH]);
    expect(status).toBe(0);
    expect(stdout).toContain('payment_payout');
    expect(stdout).toContain('withdrawal');
  });

  it('shows specific type details', () => {
    const { stdout, status } = runCli(['types', '-s', SCHEMA_PATH, '-t', 'payment_payout']);
    expect(status).toBe(0);
    expect(stdout).toContain('payment_payout');
    expect(stdout).toContain('psp');
    expect(stdout).toContain('gross_amount');
  });
});

describe('CLI: run', () => {
  it('simulates entries from stdin (json)', () => {
    const entries = JSON.stringify([
      { type: 'payment_payout', parameters: { psp: 'stripe', seller_id: 'acme', gross_amount: '10000', platform_fee: '300' } },
    ]);
    const { stdout, status } = runCli(['run', '-s', SCHEMA_PATH], entries);
    expect(status).toBe(0);
    expect(stdout).toContain('Valid');
  });

  it('simulates entries from a file', () => {
    const tmpDir = mkdtempSync(resolve(tmpdir(), 'frag-test-'));
    const entriesPath = resolve(tmpDir, 'entries.json');
    writeFileSync(entriesPath, JSON.stringify([
      { type: 'payment_payout', parameters: { psp: 'stripe', seller_id: 'acme', gross_amount: '10000', platform_fee: '300' } },
      { type: 'finalize_seller_pending', parameters: { seller_id: 'acme', amount: '9700' } },
    ]));

    const { stdout, status } = runCli(['run', '-s', SCHEMA_PATH, '-e', entriesPath]);
    expect(status).toBe(0);
    expect(stdout).toContain('Valid');

    rmSync(tmpDir, { recursive: true });
  });

  it('outputs json format', () => {
    const entries = JSON.stringify([
      { type: 'payment_payout', parameters: { psp: 'stripe', seller_id: 'acme', gross_amount: '10000', platform_fee: '300' } },
    ]);
    const { stdout, status } = runCli(['run', '-s', SCHEMA_PATH, '-f', 'json'], entries);
    expect(status).toBe(0);
    const json = JSON.parse(stdout);
    expect(json.schema).toBe('whop-ledger');
    expect(json.entries[0].valid).toBe(true);
    expect(json.summary.valid).toBe(1);
  });

  it('exits with 1 on invalid entries', () => {
    const entries = JSON.stringify([
      { type: 'withdrawal', parameters: { seller_id: 'acme', withdrawal_amount: '99999' } },
    ]);
    const { status } = runCli(['run', '-s', SCHEMA_PATH], entries);
    expect(status).toBe(1);
  });
});

describe('CLI: audit', () => {
  it('generates audit report', () => {
    const entries = JSON.stringify([
      { type: 'payment_payout', parameters: { psp: 'stripe', seller_id: 'acme', gross_amount: '10000', platform_fee: '300' } },
      { type: 'finalize_seller_pending', parameters: { seller_id: 'acme', amount: '9700' } },
    ]);
    const { stdout, status } = runCli(['audit', '-s', SCHEMA_PATH], entries);
    expect(status).toBe(0);
    expect(stdout).toContain('Audit Report');
    expect(stdout).toContain('BALANCED');
  });

  it('outputs json audit report', () => {
    const entries = JSON.stringify([
      { type: 'payment_payout', parameters: { psp: 'stripe', seller_id: 'acme', gross_amount: '10000', platform_fee: '300' } },
    ]);
    const { stdout, status } = runCli(['audit', '-s', SCHEMA_PATH, '-f', 'json'], entries);
    expect(status).toBe(0);
    const json = JSON.parse(stdout);
    expect(json.balanceEquation.balanced).toBe(true);
    expect(json.summary.valid).toBe(1);
  });
});
