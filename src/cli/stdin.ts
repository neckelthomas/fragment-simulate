/**
 * Stdin and file entry parsing.
 *
 * Supports two formats:
 * - JSON/JSONL: `{"type":"payment_payout","parameters":{"amount":"100"}}`
 * - Human-readable: `payment_payout { amount=100, seller_id=acme }`
 */

import { readFileSync } from 'node:fs';

export type EntryInput = {
  type: string;
  parameters: Record<string, string>;
};

export const isStdinPiped = (): boolean => !process.stdin.isTTY;

/** Read all entries from stdin (blocking). */
export const readStdinEntries = (): Promise<EntryInput[]> => {
  const chunks: Buffer[] = [];
  const stdin = process.stdin;

  return new Promise((resolve, reject) => {
    stdin.on('data', (chunk) => chunks.push(chunk));
    stdin.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        reject(new Error('No input received from stdin'));
        return;
      }
      try {
        resolve(parseEntryText(raw));
      } catch (err: any) {
        reject(new Error(`Failed to parse stdin: ${err.message}`));
      }
    });
    stdin.on('error', reject);
  });
};

/** Read entries from a file path. */
export const readEntriesFromFile = (filePath: string): EntryInput[] => {
  const raw = readFileSync(filePath, 'utf-8').trim();
  if (!raw) {
    throw new Error(`Entry file is empty: ${filePath}`);
  }
  return parseEntryText(raw);
};

/**
 * Parse entry text that can be:
 * - A JSON array: `[{"type":"...","parameters":{...}}, ...]`
 * - JSONL: one JSON object per line
 * - Human-readable: `type_name { key=value, key=value }`
 */
export const parseEntryText = (text: string): EntryInput[] => {
  const trimmed = text.trim();

  // Try JSON array first
  if (trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed);
    return validateJsonEntries(parsed);
  }

  // Try JSONL (each line starts with '{')
  const lines = trimmed.split('\n').filter((l) => l.trim());
  if (lines.every((l) => l.trim().startsWith('{'))) {
    const entries = lines.map((l) => JSON.parse(l.trim()));
    return validateJsonEntries(entries);
  }

  // Human-readable format: `type_name { key=value, key=value }`
  return lines.map((line, idx) => parseHumanReadableLine(line.trim(), idx));
};

const validateJsonEntries = (entries: any[]): EntryInput[] => {
  return entries.map((entry, i) => {
    if (!entry.type || typeof entry.type !== 'string') {
      throw new Error(`Entry at index ${i} is missing required "type" field`);
    }
    return {
      type: entry.type,
      parameters: entry.parameters ?? {},
    };
  });
};

/**
 * Parse a human-readable entry line.
 *
 * Format: `type_name { key=value, key=value }`
 * Also supports: `type_name key=value key=value` (without braces)
 */
const parseHumanReadableLine = (line: string, index: number): EntryInput => {
  // Skip comments and blank lines
  if (line.startsWith('#') || line.startsWith('//') || !line) {
    throw new Error(`Line ${index + 1} is a comment or blank`);
  }

  // Try format with braces: `type_name { key=value, key=value }`
  const braceMatch = line.match(/^(\S+)\s*\{([^}]*)\}\s*$/);
  if (braceMatch) {
    const type = braceMatch[1];
    const paramsStr = braceMatch[2].trim();
    const parameters = parseParamString(paramsStr);
    return { type, parameters };
  }

  // Try format without braces: `type_name key=value key=value`
  const parts = line.split(/\s+/);
  if (parts.length >= 1) {
    const type = parts[0];
    const paramsStr = parts.slice(1).join(' ');
    const parameters = parseParamString(paramsStr);
    return { type, parameters };
  }

  throw new Error(`Cannot parse entry at line ${index + 1}: ${line}`);
};

const parseParamString = (str: string): Record<string, string> => {
  if (!str.trim()) return {};
  const params: Record<string, string> = {};
  // Split by comma or whitespace, then parse key=value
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
