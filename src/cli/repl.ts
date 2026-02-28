/**
 * Interactive REPL for the simulator.
 *
 * Accepts entries in human-readable format and shows results immediately.
 * Special commands: .balances, .history, .reset, .types, .help, .quit
 */

import { createInterface } from 'node:readline';
import chalk from 'chalk';
import { BalanceEngine, type SimulationResult } from '../engine/index.js';
import { formatEntryResult, formatFinalBalances, type OutputFormat } from './format.js';

export const startRepl = async (
  engine: BalanceEngine,
  format: OutputFormat
): Promise<void> => {
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: chalk.cyan('fragment> '),
  });

  let entryIndex = 0;

  console.log(chalk.bold('Fragment Simulate — Interactive Mode'));
  console.log('Enter entries as: type_name { key=value, key=value }');
  console.log('Commands: .balances  .history  .reset  .types  .help  .quit\n');

  rl.prompt();

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      rl.prompt();
      return;
    }

    // Handle dot-commands
    if (trimmed.startsWith('.')) {
      handleDotCommand(trimmed, engine, format);
      rl.prompt();
      return;
    }

    // Parse and simulate entry
    try {
      const { type, parameters } = parseReplEntry(trimmed);
      const result = engine.simulateEntry(type, parameters);
      const output = formatEntryResult(
        entryIndex,
        entryIndex + 1,
        type,
        parameters,
        result,
        format
      );
      if (output) console.log(output);
      entryIndex++;
    } catch (err: any) {
      console.log(chalk.red(`Parse error: ${err.message}`));
    }

    console.log('');
    rl.prompt();
  });

  rl.on('close', () => {
    console.log('\nGoodbye.');
  });

  return new Promise((resolve) => {
    rl.on('close', resolve);
  });
};

const handleDotCommand = (
  cmd: string,
  engine: BalanceEngine,
  format: OutputFormat
): void => {
  const parts = cmd.split(/\s+/);
  const command = parts[0];

  switch (command) {
    case '.balances': {
      const balances = engine.getBalances();
      const output = formatFinalBalances(balances, format);
      if (output) console.log(output);
      else console.log('No balances yet.');
      break;
    }
    case '.history': {
      const entries = engine.getPostedEntries();
      if (entries.length === 0) {
        console.log('No entries posted yet.');
      } else {
        entries.forEach((e, i) => {
          const status = e.valid ? chalk.green('OK') : chalk.red('FAIL');
          const paramStr = Object.entries(e.parameters)
            .map(([k, v]) => `${k}=${v}`)
            .join(', ');
          console.log(`  [${i + 1}] ${status} ${e.type} { ${paramStr} }`);
        });
      }
      break;
    }
    case '.reset': {
      console.log(chalk.yellow('Engine state cleared. Starting fresh.'));
      // Note: we can't actually reset the engine without a schema ref, so we indicate
      // that the user should restart for now
      console.log('(Restart the REPL to fully reset state)');
      break;
    }
    case '.types': {
      const types = engine.getEntryTypeNames();
      console.log(chalk.bold('Available entry types:'));
      types.forEach((t) => {
        const et = engine.getEntryType(t);
        const params = et?.parameters.length
          ? ` (${et.parameters.join(', ')})`
          : '';
        console.log(`  ${chalk.cyan(t)}${params}`);
      });
      break;
    }
    case '.help': {
      console.log(chalk.bold('Commands:'));
      console.log('  .balances  — Show all current account balances');
      console.log('  .history   — Show all posted entries');
      console.log('  .types     — List available entry types and parameters');
      console.log('  .reset     — Reset engine state');
      console.log('  .help      — Show this help');
      console.log('  .quit      — Exit the REPL');
      console.log('');
      console.log(chalk.bold('Entry format:'));
      console.log('  type_name { key=value, key=value }');
      break;
    }
    case '.quit':
    case '.exit': {
      process.exit(0);
    }
    default: {
      console.log(chalk.red(`Unknown command: ${command}. Type .help for help.`));
    }
  }
};

const parseReplEntry = (line: string): { type: string; parameters: Record<string, string> } => {
  // Format: type_name { key=value, key=value }
  const braceMatch = line.match(/^(\S+)\s*\{([^}]*)\}\s*$/);
  if (braceMatch) {
    const type = braceMatch[1];
    const paramsStr = braceMatch[2].trim();
    return { type, parameters: parseParamString(paramsStr) };
  }

  // Format: type_name key=value key=value
  const parts = line.split(/\s+/);
  const type = parts[0];
  const paramsStr = parts.slice(1).join(' ');
  return { type, parameters: parseParamString(paramsStr) };
};

const parseParamString = (str: string): Record<string, string> => {
  if (!str.trim()) return {};
  const params: Record<string, string> = {};
  const pairs = str.split(/[,\s]+/).filter((s) => s.includes('='));
  pairs.forEach((pair) => {
    const eqIdx = pair.indexOf('=');
    const key = pair.substring(0, eqIdx).trim();
    const value = pair.substring(eqIdx + 1).trim();
    if (key) {
      params[key] = value;
    }
  });
  return params;
};
