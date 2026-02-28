/**
 * Integer math expression evaluator for ledger amounts.
 *
 * Supports addition and subtraction of integer literals (bigint).
 * Expressions like "10000 + 300 - 50" evaluate to 10250n.
 *
 * Ported from @fragment/ledger-expressions — standalone, zero dependencies.
 */

const INT96_MAX = 79228162514264337593543950335n;
const INT96_MIN = -INT96_MAX;

const validateInt96Range = (value: bigint): void => {
  if (value < INT96_MIN) {
    throw new Error(`Values less than ${INT96_MIN} are currently unsupported`);
  }
  if (value > INT96_MAX) {
    throw new Error(`Values greater than ${INT96_MAX} are currently unsupported`);
  }
};

type TokenType = 'number' | '+' | '-';

type Token = {
  type: TokenType;
  start: number;
  end: number;
  repr: string;
};

const tokenize = (expression: string): Token[] => {
  const re = /\d+|[-+]|\s+/dy;
  let pos = 0;
  const tokens: Token[] = [];
  let match = re.exec(expression);
  while (match !== null) {
    const start = pos;
    const end = re.lastIndex;
    const repr = match[0];
    if (!/\s/.test(repr)) {
      let type: TokenType;
      if (repr === '+' || repr === '-') {
        type = repr;
      } else {
        type = 'number';
      }
      tokens.push({ type, start, end, repr });
    }
    pos = end;
    match = re.exec(expression);
  }
  if (pos !== expression.length) {
    throw new Error(
      `Unexpected character ${expression.charAt(pos)} at position ${pos}`
    );
  }
  if (tokens.length === 0) {
    throw new Error('Empty expression cannot be evaluated');
  }
  return tokens;
};

/**
 * Evaluate a simple integer math expression string to a bigint value.
 *
 * Only supports `+` and `-` operators on integer literals.
 *
 * @example
 * evaluateExpression("10000")        // => 10000n
 * evaluateExpression("10000 + 300")  // => 10300n
 * evaluateExpression("-500")         // => -500n
 */
export const evaluateExpression = (expression: string): bigint => {
  const tokens = tokenize(expression);
  let i = 0;

  const assertNextToken = (): void => {
    if (tokens[i + 1] === undefined) {
      throw new Error(
        `Unexpected end of expression at position ${tokens[i].start + tokens[i].repr.length}`
      );
    }
  };

  const term = (): bigint => {
    const t = tokens[i];
    if (t === undefined) {
      throw new Error(
        `Unexpected end of expression at position ${expression.length}`
      );
    }
    if (t.type === '+') {
      assertNextToken();
      i += 1;
      return term();
    }
    if (t.type === '-') {
      assertNextToken();
      i += 1;
      return -term();
    }
    const value = BigInt(tokens[i].repr);
    i += 1;
    return value;
  };

  const assertTokenIsOp = (): void => {
    const t = tokens[i];
    if (t.type !== '-' && t.type !== '+') {
      throw new Error(
        `expected operator + or - at position ${t.start}, found ${t.repr}`
      );
    }
  };

  const expr = (): bigint => {
    let value = term();
    while (i < tokens.length) {
      assertTokenIsOp();
      value += term();
    }
    return value;
  };

  const value = expr();
  validateInt96Range(value);
  return value;
};
