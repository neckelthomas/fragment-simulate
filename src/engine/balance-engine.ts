/**
 * Double-entry ledger balance simulation engine.
 *
 * Given a Fragment schema, simulates ledger entries locally to validate
 * that all entries balance (assets - liabilities === income - expenses)
 * and that pre/postconditions are satisfied.
 *
 * Uses bigint arithmetic for precision.
 */

import { evaluateExpression } from './expression.js';
import { fillParams } from './parameterization.js';
import {
  type AccountTypeMap,
  type ExtractedEntryType,
  type LedgerAccountType,
  buildAccountTypeMap,
  extractEntryTypes,
  getDefaultCurrency,
} from './schema-analyzer.js';

type BalanceKey = string; // "{resolvedAccountPath}:{currencyCode}"

type SimulatedLine = {
  accountPath: string;
  currencyCode: string;
  amount: bigint;
  balanceBefore: bigint;
  balanceAfter: bigint;
};

export type SimulationResult = {
  valid: true;
  type: string;
  parameters: Record<string, string>;
  lines: SimulatedLine[];
  balancesAfter: Record<string, string>;
} | {
  valid: false;
  type: string;
  parameters: Record<string, string>;
  reasons: string[];
};

export type BalanceSnapshot = Record<string, string>;

const makeBalanceKey = (accountPath: string, currencyCode: string): string =>
  `${accountPath}:${currencyCode}`;

const resolveAccountType = (
  accountPath: string,
  accountTypeMap: AccountTypeMap
): LedgerAccountType | undefined => {
  // Exact match first
  if (accountTypeMap.has(accountPath)) {
    return accountTypeMap.get(accountPath);
  }
  // For templated paths like "liabilities/users:alice/available",
  // strip the template instance values to match structural paths.
  const segments = accountPath.split('/');
  const structuralSegments = segments.map((seg) => {
    const colonIdx = seg.indexOf(':');
    return colonIdx >= 0 ? seg.substring(0, colonIdx) : seg;
  });
  const structuralPath = structuralSegments.join('/');
  if (accountTypeMap.has(structuralPath)) {
    return accountTypeMap.get(structuralPath);
  }
  // Walk up the path hierarchy to find the closest type
  let path = structuralPath;
  while (path.includes('/')) {
    path = path.substring(0, path.lastIndexOf('/'));
    if (accountTypeMap.has(path)) {
      return accountTypeMap.get(path);
    }
  }
  return undefined;
};

export class BalanceEngine {
  private balances: Map<BalanceKey, bigint> = new Map();
  private accountTypeMap: AccountTypeMap;
  private entryTypes: Map<string, ExtractedEntryType> = new Map();
  private defaultCurrency: string;
  private postedEntries: Array<{
    type: string;
    parameters: Record<string, string>;
    valid: boolean;
  }> = [];

  constructor(schema: any) {
    this.accountTypeMap = buildAccountTypeMap(schema);
    this.defaultCurrency = getDefaultCurrency(schema);
    const types = extractEntryTypes(schema);
    types.forEach((t) => this.entryTypes.set(t.type, t));
  }

  /** Get the current balance for an account path and currency. */
  getBalance(accountPath: string, currencyCode: string): bigint {
    return this.balances.get(makeBalanceKey(accountPath, currencyCode)) ?? 0n;
  }

  /** Get a snapshot of all non-zero balances as `{ "path:currency": "amount" }`. */
  getBalances(): BalanceSnapshot {
    const result: BalanceSnapshot = {};
    this.balances.forEach((value, key) => {
      result[key] = value.toString();
    });
    return result;
  }

  /** Get the list of all known entry type names. */
  getEntryTypeNames(): string[] {
    return [...this.entryTypes.keys()];
  }

  /** Get details about a specific entry type. */
  getEntryType(type: string): ExtractedEntryType | undefined {
    return this.entryTypes.get(type);
  }

  /** Get all posted entries so far. */
  getPostedEntries(): ReadonlyArray<{ type: string; parameters: Record<string, string>; valid: boolean }> {
    return this.postedEntries;
  }

  /**
   * Simulate a ledger entry against the current state.
   *
   * Returns a result indicating whether the entry was valid (balanced,
   * conditions met) or invalid with reasons for failure.
   *
   * Valid entries update the internal balance state. Invalid entries
   * leave state unchanged (atomic rollback on postcondition failure).
   */
  simulateEntry(
    type: string,
    parameters: Record<string, string>
  ): SimulationResult {
    const entryType = this.entryTypes.get(type);
    if (!entryType) {
      return {
        valid: false,
        type,
        parameters,
        reasons: [
          `Unknown entry type "${type}". Available types: ${[...this.entryTypes.keys()].join(', ')}`,
        ],
      };
    }

    const reasons: string[] = [];

    // Check all required parameters are provided
    const missingParams = entryType.parameters.filter(
      (p) => parameters[p] === undefined || parameters[p] === null
    );
    if (missingParams.length > 0) {
      return {
        valid: false,
        type,
        parameters,
        reasons: [
          `Missing required parameters: ${missingParams.join(', ')}`,
        ],
      };
    }

    // Fill parameters into lines and conditions
    const filledLines = entryType.lines.map((line) => ({
      key: line.key,
      accountPath: fillParams(line.accountPath, parameters, {
        allowMissing: false,
      }),
      amount: line.amount
        ? fillParams(line.amount, parameters, { allowMissing: false })
        : undefined,
      currency: line.currency,
    }));

    const filledConditions = entryType.conditions.map((cond) => ({
      ...cond,
      accountPath: fillParams(cond.accountPath, parameters, {
        allowMissing: false,
      }),
      precondition: cond.precondition
        ? {
            ownBalance: cond.precondition.ownBalance
              ? {
                  eq: cond.precondition.ownBalance.eq
                    ? fillParams(cond.precondition.ownBalance.eq, parameters, {
                        allowMissing: false,
                      })
                    : undefined,
                  gte: cond.precondition.ownBalance.gte
                    ? fillParams(
                        cond.precondition.ownBalance.gte,
                        parameters,
                        { allowMissing: false }
                      )
                    : undefined,
                  lte: cond.precondition.ownBalance.lte
                    ? fillParams(
                        cond.precondition.ownBalance.lte,
                        parameters,
                        { allowMissing: false }
                      )
                    : undefined,
                }
              : undefined,
          }
        : undefined,
      postcondition: cond.postcondition
        ? {
            ownBalance: cond.postcondition.ownBalance
              ? {
                  eq: cond.postcondition.ownBalance.eq
                    ? fillParams(
                        cond.postcondition.ownBalance.eq,
                        parameters,
                        { allowMissing: false }
                      )
                    : undefined,
                  gte: cond.postcondition.ownBalance.gte
                    ? fillParams(
                        cond.postcondition.ownBalance.gte,
                        parameters,
                        { allowMissing: false }
                      )
                    : undefined,
                  lte: cond.postcondition.ownBalance.lte
                    ? fillParams(
                        cond.postcondition.ownBalance.lte,
                        parameters,
                        { allowMissing: false }
                      )
                    : undefined,
                }
              : undefined,
          }
        : undefined,
    }));

    // Evaluate amounts
    type EvaluatedLine = {
      accountPath: string;
      currencyCode: string;
      amount: bigint;
      accountType: LedgerAccountType | undefined;
    };

    const evaluatedLines: EvaluatedLine[] = [];
    for (const line of filledLines) {
      if (!line.amount) {
        reasons.push(`Line "${line.key}" has no amount expression`);
        continue;
      }
      try {
        const amount = evaluateExpression(line.amount);
        const currencyCode = line.currency?.code ?? this.defaultCurrency;
        const accountType = resolveAccountType(
          line.accountPath,
          this.accountTypeMap
        );
        evaluatedLines.push({
          accountPath: line.accountPath,
          currencyCode,
          amount,
          accountType,
        });
      } catch (e: any) {
        reasons.push(
          `Failed to evaluate amount "${line.amount}" for line "${line.key}": ${e.message}`
        );
      }
    }

    if (reasons.length > 0) {
      return { valid: false, type, parameters, reasons };
    }

    // Validate double-entry bookkeeping: assets - liabilities === income - expenses per currency
    const currenciesInEntry = [
      ...new Set(evaluatedLines.map((l) => l.currencyCode)),
    ];

    for (const currency of currenciesInEntry) {
      const linesForCurrency = evaluatedLines.filter(
        (l) => l.currencyCode === currency
      );
      let assets = 0n;
      let liabilities = 0n;
      let income = 0n;
      let expenses = 0n;

      for (const line of linesForCurrency) {
        switch (line.accountType) {
          case 'asset':
            assets += line.amount;
            break;
          case 'liability':
            liabilities += line.amount;
            break;
          case 'income':
            income += line.amount;
            break;
          case 'expense':
            expenses += line.amount;
            break;
          default:
            reasons.push(
              `Cannot determine account type for "${line.accountPath}". Ensure the account exists in the chart of accounts.`
            );
        }
      }

      if (reasons.length > 0) {
        return { valid: false, type, parameters, reasons };
      }

      const left = assets - liabilities;
      const right = income - expenses;
      if (left !== right) {
        reasons.push(
          `Double-entry bookkeeping violation for currency ${currency}: ` +
            `assets(${assets}) - liabilities(${liabilities}) = ${left}, ` +
            `income(${income}) - expenses(${expenses}) = ${right}. These must be equal.`
        );
      }
    }

    if (reasons.length > 0) {
      return { valid: false, type, parameters, reasons };
    }

    // Check preconditions
    for (const cond of filledConditions) {
      const currencyCode = this.resolveConditionCurrency(
        cond,
        evaluatedLines
      );
      const currentBalance = this.getBalance(cond.accountPath, currencyCode);

      if (cond.precondition?.ownBalance) {
        const pre = cond.precondition.ownBalance;
        if (pre.eq !== undefined) {
          const target = evaluateExpression(pre.eq);
          if (currentBalance !== target) {
            reasons.push(
              `Precondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} != ${target}`
            );
          }
        }
        if (pre.gte !== undefined) {
          const target = evaluateExpression(pre.gte);
          if (currentBalance < target) {
            reasons.push(
              `Precondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} < ${target}`
            );
          }
        }
        if (pre.lte !== undefined) {
          const target = evaluateExpression(pre.lte);
          if (currentBalance > target) {
            reasons.push(
              `Precondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} > ${target}`
            );
          }
        }
      }
    }

    if (reasons.length > 0) {
      return { valid: false, type, parameters, reasons };
    }

    // Apply entry: update balances
    const simulatedLines: SimulatedLine[] = evaluatedLines.map((line) => {
      const key = makeBalanceKey(line.accountPath, line.currencyCode);
      const balanceBefore = this.balances.get(key) ?? 0n;
      const balanceAfter = balanceBefore + line.amount;
      this.balances.set(key, balanceAfter);
      return {
        accountPath: line.accountPath,
        currencyCode: line.currencyCode,
        amount: line.amount,
        balanceBefore,
        balanceAfter,
      };
    });

    // Check postconditions — evaluate ALL conditions before deciding to rollback
    const postFailures: string[] = [];
    for (const cond of filledConditions) {
      const currencyCode = this.resolveConditionCurrency(
        cond,
        evaluatedLines
      );
      const currentBalance = this.getBalance(cond.accountPath, currencyCode);

      if (cond.postcondition?.ownBalance) {
        const post = cond.postcondition.ownBalance;
        if (post.eq !== undefined) {
          const target = evaluateExpression(post.eq);
          if (currentBalance !== target) {
            postFailures.push(
              `Postcondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} != ${target}`
            );
          }
        }
        if (post.gte !== undefined) {
          const target = evaluateExpression(post.gte);
          if (currentBalance < target) {
            postFailures.push(
              `Postcondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} < ${target}`
            );
          }
        }
        if (post.lte !== undefined) {
          const target = evaluateExpression(post.lte);
          if (currentBalance > target) {
            postFailures.push(
              `Postcondition failed on ${cond.accountPath}:${currencyCode}: balance ${currentBalance} > ${target}`
            );
          }
        }
      }
    }

    if (postFailures.length > 0) {
      this.rollbackLines(simulatedLines);
      return { valid: false, type, parameters, reasons: postFailures };
    }

    this.postedEntries.push({ type, parameters, valid: true });

    // Build changed balances snapshot
    const balancesAfter: Record<string, string> = {};
    simulatedLines.forEach((line) => {
      const key = makeBalanceKey(line.accountPath, line.currencyCode);
      balancesAfter[key] = line.balanceAfter.toString();
    });

    return {
      valid: true,
      type,
      parameters,
      lines: simulatedLines,
      balancesAfter,
    };
  }

  private resolveConditionCurrency(
    cond: { accountPath: string; currency?: { code: string } },
    evaluatedLines: Array<{ accountPath: string; currencyCode: string }>
  ): string {
    if (cond.currency?.code) {
      return cond.currency.code;
    }
    const matchingLine = evaluatedLines.find(
      (line) => line.accountPath === cond.accountPath
    );
    if (matchingLine) {
      return matchingLine.currencyCode;
    }
    return this.defaultCurrency;
  }

  private rollbackLines(lines: SimulatedLine[]): void {
    lines.forEach((line) => {
      const key = makeBalanceKey(line.accountPath, line.currencyCode);
      this.balances.set(key, line.balanceBefore);
    });
  }
}
