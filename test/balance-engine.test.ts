import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BalanceEngine } from '../src/engine/balance-engine.js';
import { evaluateExpression } from '../src/engine/expression.js';
import { fillParams, getSchemaObjectParameters } from '../src/engine/parameterization.js';
import { extractEntryTypes, extractAccountTree, getDefaultCurrency, buildAccountTypeMap } from '../src/engine/schema-analyzer.js';

const loadFixture = (name: string) => {
  const raw = readFileSync(resolve(__dirname, 'fixtures', name), 'utf-8');
  return JSON.parse(raw);
};

describe('evaluateExpression', () => {
  it('evaluates simple integers', () => {
    expect(evaluateExpression('10000')).toBe(10000n);
  });

  it('evaluates addition', () => {
    expect(evaluateExpression('10000 + 300')).toBe(10300n);
  });

  it('evaluates subtraction', () => {
    expect(evaluateExpression('10000 - 300')).toBe(9700n);
  });

  it('evaluates negative numbers', () => {
    expect(evaluateExpression('-500')).toBe(-500n);
  });

  it('evaluates complex expressions', () => {
    expect(evaluateExpression('10000 - 300 - 200 + 50')).toBe(9550n);
  });

  it('throws on invalid expressions', () => {
    expect(() => evaluateExpression('abc')).toThrow();
    expect(() => evaluateExpression('')).toThrow();
  });
});

describe('fillParams', () => {
  it('fills string parameters', () => {
    expect(fillParams('liabilities/sellers:{{seller_id}}/available', { seller_id: 'acme' })).toBe(
      'liabilities/sellers:acme/available'
    );
  });

  it('fills amount expressions', () => {
    expect(
      fillParams('{{gross_amount}} - {{platform_fee}}', { gross_amount: '10000', platform_fee: '300' })
    ).toBe('10000 - 300');
  });

  it('fills objects recursively', () => {
    const obj = { path: '{{a}}/{{b}}', amount: '{{c}}' };
    expect(fillParams(obj, { a: 'x', b: 'y', c: '100' })).toEqual({
      path: 'x/y',
      amount: '100',
    });
  });

  it('throws on missing params by default', () => {
    expect(() => fillParams('{{missing}}', {})).toThrow('Failed to fill all parameters');
  });

  it('allows missing params when option set', () => {
    expect(fillParams('{{missing}}', {}, { allowMissing: true })).toBe('{{missing}}');
  });
});

describe('getSchemaObjectParameters', () => {
  it('extracts parameters from entry type', () => {
    const entry = {
      type: 'payment_payout',
      lines: [
        { key: 'psp', account: { path: 'assets/psp-settlements:{{psp}}' }, amount: '{{gross_amount}}' },
        { key: 'seller', account: { path: 'liabilities/sellers:{{seller_id}}/pending' }, amount: '{{gross_amount}} - {{platform_fee}}' },
      ],
    };
    const params = getSchemaObjectParameters(entry);
    expect(params).toContain('psp');
    expect(params).toContain('gross_amount');
    expect(params).toContain('seller_id');
    expect(params).toContain('platform_fee');
  });
});

describe('schema-analyzer', () => {
  const schema = loadFixture('whop-ledger.json');

  it('extracts entry types', () => {
    const types = extractEntryTypes(schema);
    expect(types.length).toBeGreaterThan(0);
    const paymentPayout = types.find((t) => t.type === 'payment_payout');
    expect(paymentPayout).toBeDefined();
    expect(paymentPayout!.parameters).toContain('psp');
    expect(paymentPayout!.parameters).toContain('seller_id');
    expect(paymentPayout!.lines.length).toBe(3);
  });

  it('extracts account tree', () => {
    const tree = extractAccountTree(schema);
    expect(tree.length).toBe(4); // assets, liabilities, income, expense
    expect(tree[0].key).toBe('assets');
    expect(tree[0].type).toBe('asset');
  });

  it('builds account type map', () => {
    const map = buildAccountTypeMap(schema);
    expect(map.get('assets')).toBe('asset');
    expect(map.get('liabilities')).toBe('liability');
    expect(map.get('liabilities/sellers')).toBe('liability');
    expect(map.get('income/processing-fees')).toBe('income');
  });

  it('gets default currency', () => {
    expect(getDefaultCurrency(schema)).toBe('USD');
  });
});

describe('BalanceEngine', () => {
  let engine: BalanceEngine;
  const schema = loadFixture('whop-ledger.json');

  beforeEach(() => {
    engine = new BalanceEngine(schema);
  });

  it('simulates a valid payment_payout entry', () => {
    const result = engine.simulateEntry('payment_payout', {
      psp: 'stripe',
      seller_id: 'acme',
      gross_amount: '10000',
      platform_fee: '300',
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.lines.length).toBe(3);
      // PSP gets +10000
      expect(result.lines[0].amount).toBe(10000n);
      // Seller pending gets +9700
      expect(result.lines[1].amount).toBe(9700n);
      // Platform fee gets +300
      expect(result.lines[2].amount).toBe(300n);
    }
  });

  it('rejects unknown entry type', () => {
    const result = engine.simulateEntry('nonexistent', {});
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reasons[0]).toContain('Unknown entry type');
    }
  });

  it('rejects missing parameters', () => {
    const result = engine.simulateEntry('payment_payout', { psp: 'stripe' });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reasons[0]).toContain('Missing required parameters');
    }
  });

  it('enforces postconditions (withdrawal requires available >= 0)', () => {
    // Withdraw without having funds
    const result = engine.simulateEntry('withdrawal', {
      seller_id: 'acme',
      withdrawal_amount: '5000',
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.reasons[0]).toContain('Postcondition failed');
    }
  });

  it('handles multi-entry simulation with state accumulation', () => {
    // 1. Payment payout
    const r1 = engine.simulateEntry('payment_payout', {
      psp: 'stripe',
      seller_id: 'acme',
      gross_amount: '10000',
      platform_fee: '300',
    });
    expect(r1.valid).toBe(true);

    // 2. Finalize pending
    const r2 = engine.simulateEntry('finalize_seller_pending', {
      seller_id: 'acme',
      amount: '9700',
    });
    expect(r2.valid).toBe(true);

    // 3. Withdrawal should now work
    const r3 = engine.simulateEntry('withdrawal', {
      seller_id: 'acme',
      withdrawal_amount: '5000',
    });
    expect(r3.valid).toBe(true);

    // Check balances
    const balances = engine.getBalances();
    expect(balances['liabilities/sellers:acme/available:USD']).toBe('4700');
    expect(balances['liabilities/sellers:acme/pending:USD']).toBe('0');
  });

  it('rolls back on postcondition failure', () => {
    // Fund the seller first
    engine.simulateEntry('payment_payout', {
      psp: 'stripe',
      seller_id: 'acme',
      gross_amount: '5000',
      platform_fee: '100',
    });
    engine.simulateEntry('finalize_seller_pending', {
      seller_id: 'acme',
      amount: '4900',
    });

    // Try to withdraw more than available — should fail and rollback
    const result = engine.simulateEntry('withdrawal', {
      seller_id: 'acme',
      withdrawal_amount: '10000',
    });
    expect(result.valid).toBe(false);

    // Balance should be unchanged (rolled back)
    expect(engine.getBalance('liabilities/sellers:acme/available', 'USD')).toBe(4900n);
  });

  it('tracks posted entries', () => {
    engine.simulateEntry('payment_payout', {
      psp: 'stripe',
      seller_id: 'acme',
      gross_amount: '10000',
      platform_fee: '300',
    });

    const posted = engine.getPostedEntries();
    expect(posted.length).toBe(1);
    expect(posted[0].type).toBe('payment_payout');
    expect(posted[0].valid).toBe(true);
  });
});
