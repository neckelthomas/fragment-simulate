#!/usr/bin/env node

/**
 * fragment-simulate CLI
 *
 * Offline double-entry ledger simulation engine for Fragment schemas.
 *
 * Commands:
 *   run       Simulate entries against a schema
 *   validate  Validate a schema without running entries
 *   accounts  Display the chart of accounts tree
 *   types     List available entry types
 *   audit     Run entries and generate an audit report
 */

import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import chalk from 'chalk';
import {
  BalanceEngine,
  extractEntryTypes,
  extractAccountTree,
  formatAccountTree,
  formatEntryType,
  getDefaultCurrency,
} from '../engine/index.js';
import {
  formatEntryResult,
  formatFinalBalances,
  formatSummary,
  type OutputFormat,
} from './format.js';
import {
  isStdinPiped,
  readStdinEntries,
  readEntriesFromFile,
  type EntryInput,
} from './stdin.js';
import { startRepl } from './repl.js';

const loadSchema = (schemaPath: string): any => {
  try {
    const raw = readFileSync(schemaPath, 'utf-8');
    // Strip JSONC comments (single-line // and block /* */)
    const stripped = raw
      .replace(/\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    return JSON.parse(stripped);
  } catch (err: any) {
    console.error(chalk.red(`Failed to load schema: ${err.message}`));
    process.exit(1);
  }
};

const program = new Command();

program
  .name('fragment-simulate')
  .description('Offline double-entry ledger simulation for Fragment schemas')
  .version('0.1.0');

// ── run ──────────────────────────────────────────────────────────────────────

program
  .command('run')
  .description('Simulate ledger entries against a schema')
  .requiredOption('-s, --schema <path>', 'Path to the Fragment schema file')
  .option('-e, --entries <path>', 'Path to entries file (JSON, JSONL, or human-readable)')
  .option('-f, --format <format>', 'Output format: default, json, compact, quiet', 'default')
  .option('-i, --interactive', 'Start interactive REPL mode')
  .action(async (opts) => {
    const schema = loadSchema(opts.schema);
    const format = opts.format as OutputFormat;
    const engine = new BalanceEngine(schema);

    // Interactive mode
    if (opts.interactive) {
      await startRepl(engine, format);
      return;
    }

    // Get entries from file, stdin, or error out
    let entries: EntryInput[];
    if (opts.entries) {
      entries = readEntriesFromFile(opts.entries);
    } else if (isStdinPiped()) {
      entries = await readStdinEntries();
    } else {
      console.error(chalk.red('No entries provided. Use --entries <file>, pipe via stdin, or --interactive.'));
      process.exit(1);
    }

    if (entries.length === 0) {
      console.error(chalk.red('No entries to simulate.'));
      process.exit(1);
    }

    const schemaKey = schema.key ?? 'unknown';
    if (format === 'default') {
      console.log(
        `\nSimulating ${entries.length} entries against schema "${chalk.cyan(schemaKey)}"...\n`
      );
    }

    let validCount = 0;
    let invalidCount = 0;
    const jsonResults: any[] = [];

    entries.forEach((entry, i) => {
      const result = engine.simulateEntry(entry.type, entry.parameters);
      if (result.valid) validCount++;
      else invalidCount++;

      if (format === 'json') {
        const obj: any = {
          index: i,
          type: entry.type,
          parameters: entry.parameters,
          valid: result.valid,
        };
        if (result.valid) obj.balancesAfter = result.balancesAfter;
        else obj.reasons = result.reasons;
        jsonResults.push(obj);
      } else {
        const output = formatEntryResult(i, entries.length, entry.type, entry.parameters, result, format);
        if (output) console.log(output);
        if (format === 'default') console.log('');
      }
    });

    if (format === 'json') {
      const jsonOutput = {
        schema: schemaKey,
        entries: jsonResults,
        finalBalances: engine.getBalances(),
        summary: { total: entries.length, valid: validCount, invalid: invalidCount },
      };
      console.log(JSON.stringify(jsonOutput, null, 2));
    } else {
      const balOutput = formatFinalBalances(engine.getBalances(), format);
      if (balOutput) console.log(balOutput);
      const sumOutput = formatSummary(entries.length, validCount, invalidCount, format);
      if (sumOutput) console.log(sumOutput);
    }

    if (invalidCount > 0) process.exit(1);
  });

// ── validate ─────────────────────────────────────────────────────────────────

program
  .command('validate')
  .description('Validate a Fragment schema (check structure, entry types, accounts)')
  .requiredOption('-s, --schema <path>', 'Path to the Fragment schema file')
  .option('-f, --format <format>', 'Output format: default, json', 'default')
  .action((opts) => {
    const schema = loadSchema(opts.schema);
    const format = opts.format as OutputFormat;
    const issues: string[] = [];

    // Check chart of accounts
    const coa = schema.chartOfAccounts;
    if (!coa) {
      issues.push('Missing "chartOfAccounts" in schema');
    } else {
      if (!coa.accounts || !Array.isArray(coa.accounts) || coa.accounts.length === 0) {
        issues.push('chartOfAccounts.accounts is missing or empty');
      }
      if (!coa.defaultCurrency?.code) {
        issues.push('chartOfAccounts.defaultCurrency.code is missing');
      }
    }

    // Check entry types
    const entryTypes = extractEntryTypes(schema);
    if (entryTypes.length === 0) {
      issues.push('No ledgerEntries.types defined');
    }

    // Check each entry type for completeness
    entryTypes.forEach((et) => {
      if (!et.type) {
        issues.push('An entry type is missing a "type" field');
      }
      if (et.lines.length === 0) {
        issues.push(`Entry type "${et.type}" has no lines`);
      }
      et.lines.forEach((line) => {
        if (!line.accountPath) {
          issues.push(`Entry type "${et.type}", line "${line.key}": missing account path`);
        }
        if (!line.amount) {
          issues.push(`Entry type "${et.type}", line "${line.key}": missing amount`);
        }
      });
    });

    if (format === 'json') {
      console.log(JSON.stringify({
        valid: issues.length === 0,
        schemaKey: schema.key ?? null,
        entryTypes: entryTypes.length,
        accounts: extractAccountTree(schema).length,
        defaultCurrency: getDefaultCurrency(schema),
        issues,
      }, null, 2));
    } else {
      if (issues.length === 0) {
        console.log(chalk.green('Schema is valid.'));
        console.log(`  Key: ${chalk.cyan(schema.key ?? 'N/A')}`);
        console.log(`  Entry types: ${entryTypes.length}`);
        console.log(`  Default currency: ${getDefaultCurrency(schema)}`);
      } else {
        console.log(chalk.red(`Schema has ${issues.length} issue(s):`));
        issues.forEach((issue) => {
          console.log(`  ${chalk.red('!')} ${issue}`);
        });
        process.exit(1);
      }
    }
  });

// ── accounts ─────────────────────────────────────────────────────────────────

program
  .command('accounts')
  .description('Display the chart of accounts tree')
  .requiredOption('-s, --schema <path>', 'Path to the Fragment schema file')
  .option('-f, --format <format>', 'Output format: default, json', 'default')
  .action((opts) => {
    const schema = loadSchema(opts.schema);
    const format = opts.format as OutputFormat;
    const tree = extractAccountTree(schema);

    if (format === 'json') {
      console.log(JSON.stringify(tree, null, 2));
    } else {
      console.log(chalk.bold(`Chart of Accounts: "${schema.key ?? 'unknown'}"`));
      console.log(`Default Currency: ${getDefaultCurrency(schema)}\n`);
      console.log(formatAccountTree(tree));
    }
  });

// ── types ────────────────────────────────────────────────────────────────────

program
  .command('types')
  .description('List all available entry types and their parameters')
  .requiredOption('-s, --schema <path>', 'Path to the Fragment schema file')
  .option('-f, --format <format>', 'Output format: default, json', 'default')
  .option('-t, --type <name>', 'Show details for a specific entry type')
  .action((opts) => {
    const schema = loadSchema(opts.schema);
    const format = opts.format as OutputFormat;
    const entryTypes = extractEntryTypes(schema);

    if (opts.type) {
      const et = entryTypes.find((e) => e.type === opts.type);
      if (!et) {
        console.error(chalk.red(`Unknown entry type: ${opts.type}`));
        console.error(`Available: ${entryTypes.map((e) => e.type).join(', ')}`);
        process.exit(1);
      }
      if (format === 'json') {
        console.log(JSON.stringify(et, null, 2));
      } else {
        console.log(formatEntryType(et));
      }
      return;
    }

    if (format === 'json') {
      console.log(JSON.stringify(entryTypes, null, 2));
    } else {
      console.log(chalk.bold(`Entry Types (${entryTypes.length}):\n`));
      entryTypes.forEach((et) => {
        const params = et.parameters.length
          ? chalk.dim(` (${et.parameters.join(', ')})`)
          : '';
        const desc = et.description ? chalk.dim(` — ${et.description}`) : '';
        console.log(`  ${chalk.cyan(et.type)}${params}${desc}`);
      });
    }
  });

// ── audit ────────────────────────────────────────────────────────────────────

program
  .command('audit')
  .description('Run entries and generate a detailed audit report')
  .requiredOption('-s, --schema <path>', 'Path to the Fragment schema file')
  .option('-e, --entries <path>', 'Path to entries file')
  .option('-f, --format <format>', 'Output format: default, json', 'default')
  .action(async (opts) => {
    const schema = loadSchema(opts.schema);
    const format = opts.format as OutputFormat;
    const engine = new BalanceEngine(schema);

    let entries: EntryInput[];
    if (opts.entries) {
      entries = readEntriesFromFile(opts.entries);
    } else if (isStdinPiped()) {
      entries = await readStdinEntries();
    } else {
      console.error(chalk.red('No entries provided. Use --entries <file> or pipe via stdin.'));
      process.exit(1);
    }

    const results: Array<{
      index: number;
      type: string;
      parameters: Record<string, string>;
      valid: boolean;
      reasons?: string[];
      balancesAfter?: Record<string, string>;
    }> = [];

    let validCount = 0;
    let invalidCount = 0;

    entries.forEach((entry, i) => {
      const result = engine.simulateEntry(entry.type, entry.parameters);
      if (result.valid) {
        validCount++;
        results.push({
          index: i,
          type: entry.type,
          parameters: entry.parameters,
          valid: true,
          balancesAfter: result.balancesAfter,
        });
      } else {
        invalidCount++;
        results.push({
          index: i,
          type: entry.type,
          parameters: entry.parameters,
          valid: false,
          reasons: result.reasons,
        });
      }
    });

    const finalBalances = engine.getBalances();

    // Compute per-account-type totals
    const accountTypeTotals: Record<string, bigint> = {
      asset: 0n,
      liability: 0n,
      income: 0n,
      expense: 0n,
    };
    const accountTypeMap = (await import('../engine/index.js')).buildAccountTypeMap(schema);
    Object.entries(finalBalances).forEach(([key, value]) => {
      const accountPath = key.substring(0, key.lastIndexOf(':'));
      // Resolve account type by stripping template values
      const segments = accountPath.split('/');
      const structural = segments.map((s) => {
        const colonIdx = s.indexOf(':');
        return colonIdx >= 0 ? s.substring(0, colonIdx) : s;
      }).join('/');
      const accType = accountTypeMap.get(structural) ?? accountTypeMap.get(segments[0]);
      if (accType) {
        accountTypeTotals[accType] += BigInt(value);
      }
    });

    if (format === 'json') {
      console.log(JSON.stringify({
        schema: schema.key ?? 'unknown',
        entries: results,
        finalBalances,
        accountTypeTotals: Object.fromEntries(
          Object.entries(accountTypeTotals).map(([k, v]) => [k, v.toString()])
        ),
        summary: { total: entries.length, valid: validCount, invalid: invalidCount },
        balanceEquation: {
          left: `assets(${accountTypeTotals.asset}) - liabilities(${accountTypeTotals.liability}) = ${accountTypeTotals.asset - accountTypeTotals.liability}`,
          right: `income(${accountTypeTotals.income}) - expenses(${accountTypeTotals.expense}) = ${accountTypeTotals.income - accountTypeTotals.expense}`,
          balanced: (accountTypeTotals.asset - accountTypeTotals.liability) === (accountTypeTotals.income - accountTypeTotals.expense),
        },
      }, null, 2));
    } else {
      console.log(chalk.bold(`\nAudit Report: "${schema.key ?? 'unknown'}"`));
      console.log('═'.repeat(60));

      // Per-entry results
      results.forEach((r) => {
        const paramStr = Object.entries(r.parameters)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ');
        const status = r.valid ? chalk.green('OK') : chalk.red('FAIL');
        console.log(`  [${r.index + 1}] ${status} ${r.type} { ${paramStr} }`);
        if (!r.valid && r.reasons) {
          r.reasons.forEach((reason) => {
            console.log(`       ${chalk.red(reason)}`);
          });
        }
      });

      // Final balances
      const balOutput = formatFinalBalances(finalBalances, 'default');
      if (balOutput) console.log(balOutput);

      // Balance equation
      console.log(`\n${chalk.bold('Balance Equation:')}`);
      console.log(`  Assets:      ${accountTypeTotals.asset.toString()}`);
      console.log(`  Liabilities: ${accountTypeTotals.liability.toString()}`);
      console.log(`  Income:      ${accountTypeTotals.income.toString()}`);
      console.log(`  Expenses:    ${accountTypeTotals.expense.toString()}`);
      const left = accountTypeTotals.asset - accountTypeTotals.liability;
      const right = accountTypeTotals.income - accountTypeTotals.expense;
      const balanced = left === right;
      console.log(
        `  A - L = ${left}  |  I - E = ${right}  ${balanced ? chalk.green('BALANCED') : chalk.red('IMBALANCED')}`
      );

      console.log(`\n${chalk.bold('Summary:')} ${validCount} valid, ${invalidCount} invalid out of ${entries.length} entries`);

      if (invalidCount > 0) process.exit(1);
    }
  });

program.parse();
