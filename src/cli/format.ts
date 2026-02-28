/**
 * Output formatting utilities for the CLI.
 *
 * Supports four output modes: default (colored), json, compact, and quiet.
 */

import chalk from 'chalk';
import type { SimulationResult, BalanceSnapshot } from '../engine/index.js';

export type OutputFormat = 'default' | 'json' | 'compact' | 'quiet';

export const formatEntryResult = (
  index: number,
  total: number,
  type: string,
  parameters: Record<string, string>,
  result: SimulationResult,
  format: OutputFormat
): string => {
  if (format === 'quiet') {
    return result.valid ? '' : `INVALID: ${type}`;
  }

  if (format === 'json') {
    const obj: any = {
      index,
      type,
      parameters,
      valid: result.valid,
    };
    if (result.valid) {
      obj.balancesAfter = result.balancesAfter;
    } else {
      obj.reasons = result.reasons;
    }
    return JSON.stringify(obj);
  }

  if (format === 'compact') {
    const paramStr = Object.entries(parameters)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    const status = result.valid ? chalk.green('OK') : chalk.red('FAIL');
    return `[${index + 1}/${total}] ${status} ${type} { ${paramStr} }`;
  }

  // Default (colored) format
  const paramStr = Object.entries(parameters)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  const lines: string[] = [];
  lines.push(`[${index + 1}/${total}] ${chalk.cyan(type)} { ${paramStr} }`);

  if (result.valid) {
    lines.push(`  ${chalk.green('Valid (balanced)')}`);
    lines.push('  Balances changed:');
    result.lines.forEach((line) => {
      const sign = line.amount >= 0n ? '+' : '';
      lines.push(
        `    ${line.accountPath}:${line.currencyCode}  ${chalk.yellow(sign + line.amount.toString())}  ->  ${line.balanceAfter.toString()}`
      );
    });
  } else {
    result.reasons.forEach((reason) => {
      lines.push(`  ${chalk.red('Invalid:')} ${reason}`);
    });
  }

  return lines.join('\n');
};

export const formatFinalBalances = (
  balances: BalanceSnapshot,
  format: OutputFormat
): string => {
  if (format === 'quiet') return '';

  if (format === 'json') {
    return JSON.stringify({ finalBalances: balances });
  }

  const keys = Object.keys(balances);
  if (keys.length === 0) return '';

  if (format === 'compact') {
    return keys
      .sort()
      .map((k) => `${k}=${balances[k]}`)
      .join(' | ');
  }

  // Default
  const maxKeyLen = Math.max(...keys.map((k) => k.length));
  const lines: string[] = [];
  lines.push(`\n${chalk.bold('Final Balances:')}`);
  keys.sort().forEach((key) => {
    lines.push(`  ${key.padEnd(maxKeyLen + 2)}${chalk.green(balances[key])}`);
  });
  return lines.join('\n');
};

export const formatSummary = (
  total: number,
  valid: number,
  invalid: number,
  format: OutputFormat
): string => {
  if (format === 'quiet') {
    return invalid > 0 ? `${invalid} invalid` : '';
  }
  if (format === 'json') {
    return JSON.stringify({ summary: { total, valid, invalid } });
  }
  if (format === 'compact') {
    return `${valid}/${total} valid`;
  }
  return `\n${chalk.bold('Summary:')} ${valid} valid, ${invalid} invalid`;
};
