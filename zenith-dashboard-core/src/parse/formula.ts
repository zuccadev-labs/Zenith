/**
 * The formulas of a chart's calculated values, with Parse Dashboard's syntax: arithmetic, comparisons (1 or 0), `and`,
 * `or`, `not`, `? :` and the functions below. It is parsed here and never evaluated as code.
 */
const FUNCTIONS: Record<string, (...v: number[]) => number> = {
  round: (x, digits = 0) => {
    const scale = 10 ** Math.trunc(digits);
    return Math.round((x + Number.EPSILON) * scale) / scale;
  },
  floor: Math.floor,
  ceil: Math.ceil,
  trunc: Math.trunc,
  abs: Math.abs,
  sign: Math.sign,
  min: Math.min,
  max: Math.max,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  exp: Math.exp,
  expm1: Math.expm1,
  log: Math.log,
  ln: Math.log,
  log1p: Math.log1p,
  log10: Math.log10,
  lg: Math.log10,
  log2: Math.log2,
};

export type Variables = (name: string) => number;
type Node = (of: Variables) => number;
export interface Formula {
  /** Names it reads, without `$`. */
  names: string[];
  /** null when the result is not a number, as in a division by zero. */
  value(of: Variables): number | null;
}

const TOKEN = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|(\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)|(==|!=|<=|>=|[-+*/%^()<>?:,]))/y;
const BINARY: Record<string, [level: number, run: (a: number, b: number) => number]> = {
  or: [1, (a, b) => Number(!!a || !!b)],
  and: [2, (a, b) => Number(!!a && !!b)],
  "==": [3, (a, b) => Number(a === b)],
  "!=": [3, (a, b) => Number(a !== b)],
  "<": [3, (a, b) => Number(a < b)],
  "<=": [3, (a, b) => Number(a <= b)],
  ">": [3, (a, b) => Number(a > b)],
  ">=": [3, (a, b) => Number(a >= b)],
  "+": [4, (a, b) => a + b],
  "-": [4, (a, b) => a - b],
  "*": [5, (a, b) => a * b],
  "/": [5, (a, b) => a / b],
  "%": [5, (a, b) => a % b],
};
const MAX_LENGTH = 1000;

/** Reads a formula; throws a SyntaxError with the place of what it does not understand. */
export function readFormula(text: string): Formula {
  if (text.length > MAX_LENGTH) throw new SyntaxError(`A formula has at most ${MAX_LENGTH} characters.`);
  const tokens: { text: string; at: number; kind: "number" | "name" | "sign" }[] = [];
  const end = text.trimEnd().length;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < end) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(text);
    if (!m) throw new SyntaxError(`${text.slice(at).trim()[0]} (${at + 1})`);
    tokens.push({ text: m[1] ?? m[2] ?? m[3]!, at, kind: m[1] ? "number" : m[2] ? "name" : "sign" });
  }
  let i = 0;
  const names = new Set<string>();
  const fail = (): never => {
    throw new SyntaxError(tokens[i] ? `${tokens[i]!.text} (${tokens[i]!.at + 1})` : `… (${end + 1})`);
  };
  const take = (sign: string): boolean => (tokens[i]?.text === sign ? (i++, true) : false);
  const need = (sign: string): void => {
    if (!take(sign)) fail();
  };

  const whole = (): Node => {
    const test = binary(1);
    if (!take("?")) return test;
    const yes = whole();
    need(":");
    const no = whole();
    return (of) => (test(of) ? yes(of) : no(of));
  };
  const binary = (level: number): Node => {
    let left = level > 5 ? unary() : binary(level + 1);
    for (let rule = BINARY[tokens[i]?.text ?? ""]; rule?.[0] === level; rule = BINARY[tokens[i]?.text ?? ""]) {
      i++;
      const [a, b, run] = [left, binary(level + 1), rule[1]];
      left = (of) => run(a(of), b(of));
    }
    return left;
  };
  const unary = (): Node => {
    if (take("-")) {
      const v = unary();
      return (of) => -v(of);
    }
    if (take("+")) return unary();
    if (take("not")) {
      const v = unary();
      return (of) => Number(!v(of));
    }
    const base = atom();
    if (!take("^")) return base;
    // To the right: 2 ^ 3 ^ 2 is 2 ^ 9.
    const power = unary();
    return (of) => base(of) ** power(of);
  };
  const atom = (): Node => {
    const token = tokens[i];
    if (!token) return fail();
    if (take("(")) {
      const v = whole();
      need(")");
      return v;
    }
    if (token.kind === "number") {
      i++;
      const v = Number(token.text);
      return () => v;
    }
    if (token.kind !== "name" || token.text in BINARY) return fail();
    if (tokens[i + 1]?.text === "(") {
      if (!Object.hasOwn(FUNCTIONS, token.text)) return fail();
      const run = FUNCTIONS[token.text]!;
      i += 2;
      const args = [whole()];
      while (take(",")) args.push(whole());
      need(")");
      return (of) => run(...args.map((a) => a(of)));
    }
    i++;
    const name = token.text.replace(/^\$/, "");
    names.add(name);
    return (of) => of(name);
  };

  const run = whole();
  if (i < tokens.length) fail();
  return {
    names: [...names],
    value(of) {
      const v = run(of);
      return Number.isFinite(v) ? v : null;
    },
  };
}
