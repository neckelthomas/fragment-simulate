/**
 * Schema analyzer for Fragment ledger schemas.
 *
 * Parses a Fragment schema JSON and extracts:
 * - Chart of accounts tree structure
 * - Ledger entry type definitions with parameters, lines, and conditions
 * - Account type mappings for double-entry validation
 */

import { getSchemaObjectParameters } from './parameterization.js';

export type LedgerAccountType = 'asset' | 'liability' | 'income' | 'expense';

export type ExtractedLine = {
  key: string;
  accountPath: string;
  amount?: string;
  currency?: { code: string; customCurrencyId?: string };
};

export type ExtractedCondition = {
  accountPath: string;
  currency?: { code: string; customCurrencyId?: string };
  precondition?: {
    ownBalance?: { eq?: string; gte?: string; lte?: string };
  };
  postcondition?: {
    ownBalance?: { eq?: string; gte?: string; lte?: string };
  };
};

export type ExtractedEntryType = {
  type: string;
  description?: string;
  parameters: string[];
  lines: ExtractedLine[];
  conditions: ExtractedCondition[];
};

export type AccountNode = {
  key: string;
  path: string;
  type?: LedgerAccountType;
  template?: boolean;
  currency?: { code: string };
  currencyMode?: string;
  children: AccountNode[];
};

export type AccountTypeMap = Map<string, LedgerAccountType>;

/** Extract all ledger entry type definitions from a schema. */
export const extractEntryTypes = (schema: any): ExtractedEntryType[] => {
  const types = schema.ledgerEntries?.types ?? [];
  return types.map((entry: any) => {
    const parameters = getSchemaObjectParameters(entry);
    const lines: ExtractedLine[] = (entry.lines ?? []).map((line: any) => ({
      key: line.key,
      accountPath: line.account?.path ?? '',
      amount: line.amount,
      currency: line.currency,
    }));
    const conditions: ExtractedCondition[] = (entry.conditions ?? []).map(
      (cond: any) => ({
        accountPath: cond.account?.path ?? '',
        currency: cond.currency,
        precondition: cond.precondition,
        postcondition: cond.postcondition,
      })
    );
    return {
      type: entry.type,
      description: entry.description,
      parameters,
      lines,
      conditions,
    };
  });
};

const walkAccounts = (
  accounts: any[],
  parentPath: string | undefined,
  parentType: LedgerAccountType | undefined,
  defaultCurrency?: { code: string },
  defaultCurrencyMode?: string
): AccountNode[] =>
  accounts.map((account: any) => {
    const path = parentPath
      ? `${parentPath}/${account.key}`
      : account.key;
    const type = account.type ?? parentType;
    return {
      key: account.key,
      path,
      type,
      template: account.template,
      currency: account.currency ?? defaultCurrency,
      currencyMode: account.currencyMode ?? defaultCurrencyMode,
      children: walkAccounts(
        account.children ?? [],
        path,
        type,
        defaultCurrency,
        defaultCurrencyMode
      ),
    };
  });

/** Extract the full account tree from a schema's chart of accounts. */
export const extractAccountTree = (schema: any): AccountNode[] => {
  const coa = schema.chartOfAccounts ?? {};
  const accounts = coa.accounts ?? [];
  return walkAccounts(
    accounts,
    undefined,
    undefined,
    coa.defaultCurrency,
    coa.defaultCurrencyMode
  );
};

const flattenAccountTree = (nodes: AccountNode[]): AccountNode[] =>
  nodes.flatMap((node) => [node, ...flattenAccountTree(node.children)]);

/** Build a map from account path to account type (asset/liability/income/expense). */
export const buildAccountTypeMap = (schema: any): AccountTypeMap => {
  const tree = extractAccountTree(schema);
  const flat = flattenAccountTree(tree);
  const map: AccountTypeMap = new Map();
  flat.forEach((node) => {
    if (node.type) {
      map.set(node.path, node.type);
    }
  });
  return map;
};

/** Get the default currency code from a schema, falling back to "USD". */
export const getDefaultCurrency = (schema: any): string =>
  schema.chartOfAccounts?.defaultCurrency?.code ?? 'USD';

/** Format an account tree as an indented text string for display. */
export const formatAccountTree = (
  nodes: AccountNode[],
  indent: number = 0
): string => {
  const pad = '  '.repeat(indent);
  return nodes
    .map((node) => {
      const typeStr = node.type ? ` (${node.type})` : '';
      const templateStr = node.template ? ' [template]' : '';
      const currStr = node.currency ? ` [${node.currency.code}]` : '';
      const line = `${pad}- ${node.path}${typeStr}${templateStr}${currStr}`;
      const childLines = formatAccountTree(node.children, indent + 1);
      return childLines ? `${line}\n${childLines}` : line;
    })
    .join('\n');
};

/** Format an entry type definition as a readable text block. */
export const formatEntryType = (entry: ExtractedEntryType): string => {
  const lines = entry.lines
    .map(
      (l) =>
        `    - key: "${l.key}", account: "${l.accountPath}", amount: "${l.amount ?? 'N/A'}"`
    )
    .join('\n');
  const params =
    entry.parameters.length > 0
      ? `  Required parameters: ${entry.parameters.join(', ')}`
      : '  No parameters required';
  const conditions =
    entry.conditions.length > 0
      ? `  Conditions:\n${entry.conditions
          .map((c) => {
            const parts: string[] = [];
            if (c.precondition?.ownBalance) {
              const pre = c.precondition.ownBalance;
              if (pre.eq !== undefined)
                parts.push(`precondition: balance == ${pre.eq}`);
              if (pre.gte !== undefined)
                parts.push(`precondition: balance >= ${pre.gte}`);
              if (pre.lte !== undefined)
                parts.push(`precondition: balance <= ${pre.lte}`);
            }
            if (c.postcondition?.ownBalance) {
              const post = c.postcondition.ownBalance;
              if (post.eq !== undefined)
                parts.push(`postcondition: balance == ${post.eq}`);
              if (post.gte !== undefined)
                parts.push(`postcondition: balance >= ${post.gte}`);
              if (post.lte !== undefined)
                parts.push(`postcondition: balance <= ${post.lte}`);
            }
            return `    - account: "${c.accountPath}" — ${parts.join(', ')}`;
          })
          .join('\n')}`
      : '';

  return [
    `### Entry Type: "${entry.type}"`,
    entry.description ? `  Description: ${entry.description}` : '',
    `  Lines:`,
    lines,
    params,
    conditions,
  ]
    .filter(Boolean)
    .join('\n');
};
