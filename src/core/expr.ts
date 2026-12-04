/**
 * Безопасный вычислитель выражений для JSON-каталога.
 * Поддерживает: числа, строки, переменные, + - * / % ^, сравнения, && || !, тернарный ?:,
 * функции sqrt/sin/cos/.../if/min/max/round/ceil/floor/clamp и т.д.
 * eval() не используется.
 */

export type Val = number | string | boolean;
export type Scope = Record<string, Val>;

type Tok = { t: 'num' | 'str' | 'id' | 'op'; v: string };

const FUN: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  sind: (x) => Math.sin((x * Math.PI) / 180),
  cosd: (x) => Math.cos((x * Math.PI) / 180),
  tand: (x) => Math.tan((x * Math.PI) / 180),
  atand: (x) => (Math.atan(x) * 180) / Math.PI,
  acosd: (x) => (Math.acos(Math.max(-1, Math.min(1, x))) * 180) / Math.PI,
  asind: (x) => (Math.asin(Math.max(-1, Math.min(1, x))) * 180) / Math.PI,
  min: Math.min,
  max: Math.max,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  pow: Math.pow,
  hypot: Math.hypot,
  log: Math.log,
  exp: Math.exp,
  clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
  // округление до шага: snap(x, 0.5)
  snap: (x, s) => Math.round(x / s) * s,
  ceilto: (x, s) => Math.ceil(x / s - 1e-9) * s,
};

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new Error(`Некорректное число в «${src}»`);
      out.push({ t: 'num', v: m[0] });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      const j = src.indexOf(c, i + 1);
      if (j < 0) throw new Error(`Незакрытая строка в «${src}»`);
      out.push({ t: 'str', v: src.slice(i + 1, j) });
      i = j + 1;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].includes(two)) {
      out.push({ t: 'op', v: two });
      i += 2;
      continue;
    }
    if ('+-*/%^(),<>!?:'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
      continue;
    }
    throw new Error(`Неожиданный символ «${c}» в «${src}»`);
  }
  return out;
}

type Node =
  | { k: 'n'; v: number }
  | { k: 's'; v: string }
  | { k: 'v'; n: string }
  | { k: 'u'; op: string; a: Node }
  | { k: 'b'; op: string; a: Node; b: Node }
  | { k: 't'; c: Node; a: Node; b: Node }
  | { k: 'f'; n: string; args: Node[] };

function parse(src: string): Node {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v?: string) => {
    const t = toks[p];
    if (!t || (v && t.v !== v)) throw new Error(`Ожидалось «${v ?? 'выражение'}» в «${src}»`);
    p++;
    return t;
  };
  const isOp = (v: string) => toks[p] && toks[p].t === 'op' && toks[p].v === v;

  const ternary = (): Node => {
    const c = or();
    if (isOp('?')) {
      eat('?');
      const a = ternary();
      eat(':');
      const b = ternary();
      return { k: 't', c, a, b };
    }
    return c;
  };
  const bin = (next: () => Node, ops: string[]) => () => {
    let a = next();
    while (peek() && peek().t === 'op' && ops.includes(peek().v)) {
      const op = eat().v;
      const b = next();
      a = { k: 'b', op, a, b };
    }
    return a;
  };
  const unary = (): Node => {
    if (isOp('-') || isOp('+') || isOp('!')) {
      const op = eat().v;
      return { k: 'u', op, a: unary() };
    }
    return pow();
  };
  const pow = (): Node => {
    const a = atom();
    if (isOp('^')) {
      eat('^');
      const b = unary();
      return { k: 'b', op: '^', a, b };
    }
    return a;
  };
  const atom = (): Node => {
    const t = eat();
    if (t.t === 'num') return { k: 'n', v: parseFloat(t.v) };
    if (t.t === 'str') return { k: 's', v: t.v };
    if (t.t === 'id') {
      if (isOp('(')) {
        eat('(');
        const args: Node[] = [];
        if (!isOp(')')) {
          do {
            args.push(ternary());
          } while (isOp(',') && eat(','));
        }
        eat(')');
        return { k: 'f', n: t.v, args };
      }
      return { k: 'v', n: t.v };
    }
    if (t.v === '(') {
      const e = ternary();
      eat(')');
      return e;
    }
    throw new Error(`Неожиданный токен «${t.v}» в «${src}»`);
  };
  const mul = bin(unary, ['*', '/', '%']);
  const add = bin(mul, ['+', '-']);
  const cmp = bin(add, ['<', '>', '<=', '>=']);
  const eq = bin(cmp, ['==', '!=']);
  const and = bin(eq, ['&&']);
  const or = bin(and, ['||']);
  const ast = ternary();
  if (p < toks.length) throw new Error(`Лишние символы в «${src}»`);
  return ast;
}

function run(n: Node, sc: Scope): Val {
  switch (n.k) {
    case 'n':
      return n.v;
    case 's':
      return n.v;
    case 'v': {
      if (n.n in sc) return sc[n.n];
      if (n.n === 'pi' || n.n === 'PI') return Math.PI;
      if (n.n === 'true') return true;
      if (n.n === 'false') return false;
      throw new Error(`Неизвестная переменная «${n.n}»`);
    }
    case 'u': {
      const a = run(n.a, sc);
      if (n.op === '-') return -(a as number);
      if (n.op === '!') return !a;
      return a;
    }
    case 'b': {
      const a = run(n.a, sc);
      if (n.op === '&&') return a ? run(n.b, sc) : a;
      if (n.op === '||') return a ? a : run(n.b, sc);
      const b = run(n.b, sc);
      switch (n.op) {
        case '+':
          return typeof a === 'string' || typeof b === 'string' ? String(a) + String(b) : (a as number) + (b as number);
        case '-':
          return (a as number) - (b as number);
        case '*':
          return (a as number) * (b as number);
        case '/':
          return (a as number) / (b as number);
        case '%':
          return (a as number) % (b as number);
        case '^':
          return Math.pow(a as number, b as number);
        case '==':
          return a === b;
        case '!=':
          return a !== b;
        case '<':
          return (a as number) < (b as number);
        case '>':
          return (a as number) > (b as number);
        case '<=':
          return (a as number) <= (b as number);
        case '>=':
          return (a as number) >= (b as number);
      }
      return 0;
    }
    case 't':
      return run(n.c, sc) ? run(n.a, sc) : run(n.b, sc);
    case 'f': {
      if (n.n === 'if') return run(n.args[0], sc) ? run(n.args[1], sc) : run(n.args[2], sc);
      const f = FUN[n.n];
      if (!f) throw new Error(`Неизвестная функция «${n.n}»`);
      return f(...n.args.map((a) => Number(run(a, sc))));
    }
  }
}

const cache = new Map<string, Node>();

export function evalExpr(src: string, scope: Scope): Val {
  let ast = cache.get(src);
  if (!ast) {
    ast = parse(src);
    cache.set(src, ast);
  }
  try {
    return run(ast, scope);
  } catch (e) {
    // eslint-disable-next-line preserve-caught-error -- Error cause требует ES2022, таргет проекта ES2020
    throw new Error(`${(e as Error).message} (выражение: ${src})`);
  }
}

/** Значение JSON-поля: число как есть, строка — выражение. */
export function num(x: unknown, scope: Scope, fallback?: number): number {
  if (x === undefined || x === null) {
    if (fallback !== undefined) return fallback;
    throw new Error('Отсутствует числовое поле');
  }
  if (typeof x === 'number') return x;
  if (typeof x === 'boolean') return x ? 1 : 0;
  const v = evalExpr(String(x), scope);
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`Не число: «${x}» → ${String(v)}`);
  return n;
}

export function bool(x: unknown, scope: Scope, fallback = true): boolean {
  if (x === undefined || x === null) return fallback;
  if (typeof x === 'boolean') return x;
  if (typeof x === 'number') return x !== 0;
  return !!evalExpr(String(x), scope);
}

export function str(x: unknown, scope: Scope): string {
  if (typeof x !== 'string') return String(x);
  // строка вида "{expr}" вычисляется; иначе литерал
  const m = /^\{(.+)\}$/.exec(x);
  return m ? String(evalExpr(m[1], scope)) : x;
}
