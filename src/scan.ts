import ts from 'typescript';

export const MIN_TOKENS = 60;
export const MIN_LINES = 5;

/** `isContent` marks names, values and on-screen text, as against keywords and punctuation. */
export type Token = { start: number; end: number; exact: string; norm: Norm; isCode: boolean; isContent: boolean; isOperation: boolean };
type Norm = { kind: 'fixed'; text: string } | { kind: 'local'; name: string };

export type Window = {
  list: number;
  first: number;
  last: number;
  tokenStart: number;
  tokenEnd: number;
  norm: bigint | number;
};

export type FileScan = {
  path: string;
  text: string;
  /** Names declared inside functions and blocks, which a nearly identical copy may rename. */
  locals: ReadonlySet<string>;
  /** Names the file imports or declares at its top level. */
  topLevel: ReadonlySet<string>;
  tokens: Token[];
  lineStarts: readonly number[];
  windows: Window[];
};

const LITERALS = new Map<ts.SyntaxKind, string>([
  [ts.SyntaxKind.StringLiteral, '$str'],
  [ts.SyntaxKind.NoSubstitutionTemplateLiteral, '$str'],
  [ts.SyntaxKind.TemplateHead, '$str'],
  [ts.SyntaxKind.TemplateMiddle, '$str'],
  [ts.SyntaxKind.TemplateTail, '$str'],
  [ts.SyntaxKind.NumericLiteral, '$num'],
  [ts.SyntaxKind.BigIntLiteral, '$num'],
  [ts.SyntaxKind.RegularExpressionLiteral, '$re'],
]);

/** On-screen text and JSX attribute strings are content, so two screens that differ only there are not copies. */
function isJsxContent(node: ts.Node): boolean {
  return ts.isJsxText(node) || (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent));
}

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.ts') || path.endsWith('.mts') || path.endsWith('.cts')) return ts.ScriptKind.TS;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function bindingNames(name: ts.BindingName, into: string[]): void {
  if (ts.isIdentifier(name)) {
    into.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) bindingNames(element.name, into);
  }
}

function bindingScope(node: ts.Node): ts.TextRange | undefined {
  if (ts.isFunctionExpression(node)) return node;
  if (ts.isTypeParameterDeclaration(node)) {
    const owner = node.parent;
    return ts.isFunctionLike(owner) ? { pos: owner.typeParameters?.pos ?? node.pos, end: owner.end } : owner;
  }
  const hoisted = ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) && !(node.parent.flags & ts.NodeFlags.BlockScoped);
  const scope = ts.findAncestor(node.parent, (p) => ts.isFunctionLike(p) ||
    (!hoisted && (ts.isBlock(p) || ts.isModuleBlock(p) || ts.isCaseBlock(p) || ts.isCatchClause(p) || ts.isIterationStatement(p, false))));
  // Computed method names run outside the scope of the method's parameters.
  return ts.isFunctionLike(scope) ? { pos: scope.parameters.pos, end: scope.end } : scope;
}

/** A local can shadow an import without making the import renameable everywhere else. */
function declaredNames(sf: ts.SourceFile, assumed: ReadonlySet<string>) {
  const topLevel = new Set<string>();
  const scopes = new Map<string, ts.TextRange[]>();
  const visit = (node: ts.Node): void => {
    const names: string[] = [];
    if (ts.isParameter(node) || ts.isVariableDeclaration(node)) bindingNames(node.name, names);
    else if (ts.isTypeParameterDeclaration(node)) names.push(node.name.text);
    else if (
      (ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isEnumDeclaration(node)) &&
      node.name
    ) {
      names.push(node.name.text);
    } else if (ts.isImportClause(node) && node.name) topLevel.add(node.name.text);
    else if (ts.isNamespaceImport(node) || ts.isImportSpecifier(node) || ts.isImportEqualsDeclaration(node)) {
      topLevel.add(node.name.text);
    }
    if (names.length > 0) {
      const scope = bindingScope(node);
      for (const name of names) {
        if (!scope) topLevel.add(name);
        else {
          const list = scopes.get(name) ?? [];
          list.push(scope);
          scopes.set(name, list);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const isLocal = (id: ts.Identifier) =>
    (assumed.has(id.text) && !topLevel.has(id.text)) || !!scopes.get(id.text)?.some((scope) => scope.pos <= id.pos && id.end <= scope.end);
  return { locals: new Set(scopes.keys()), topLevel, isLocal };
}

/** True when the identifier names a property, key, tag, or type, which stays fixed across a nearly identical copy. */
function isFixedName(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === id;
  if (ts.isQualifiedName(parent)) return true;
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isPropertySignature(parent) ||
    ts.isMethodDeclaration(parent) ||
    ts.isMethodSignature(parent) ||
    ts.isGetAccessorDeclaration(parent) ||
    ts.isSetAccessorDeclaration(parent) ||
    ts.isEnumMember(parent) ||
    ts.isJsxAttribute(parent)
  ) {
    return parent.name === id;
  }
  if (ts.isBindingElement(parent)) return parent.propertyName === id || (parent.propertyName === undefined && ts.isObjectBindingPattern(parent.parent));
  return (
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isJsxOpeningElement(parent) ||
    ts.isJsxSelfClosingElement(parent) ||
    ts.isJsxClosingElement(parent) ||
    ts.isTypeReferenceNode(parent) ||
    ts.isExpressionWithTypeArguments(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent)
  );
}

const DATA_KEYWORDS = new Set([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword]);

/**
 * Names, keywords and the parts of a function, operation or condition. A stretch with none of them is plain data,
 * such as a table of strings or of records whose keys repeat.
 */
function isCode(node: ts.Node): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return true;
  if (ts.isArrowFunction(parent) || ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent)) return true;
  return node.kind >= ts.SyntaxKind.FirstKeyword && node.kind <= ts.SyntaxKind.LastKeyword && !DATA_KEYWORDS.has(node.kind);
}

function collectTokens(sf: ts.SourceFile, isLocal: (id: ts.Identifier) => boolean): Token[] {
  const tokens: Token[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    if (node.kind === ts.SyntaxKind.EndOfFileToken) return;
    if (ts.isJsxText(node) && node.containsOnlyTriviaWhiteSpaces) return;
    const children = node.getChildren(sf);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    const start = node.getStart(sf);
    const exact = sf.text.slice(start, node.end);
    if (exact === '') return;
    const literal = LITERALS.get(node.kind);
    let norm: Norm;
    if (literal && !isJsxContent(node)) norm = { kind: 'fixed', text: literal };
    else if (ts.isIdentifier(node) && isLocal(node) && !isFixedName(node)) norm = { kind: 'local', name: node.text };
    else norm = { kind: 'fixed', text: exact };
    const isContent = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isJsxText(node) || literal !== undefined;
    const isOperation = ts.isBinaryExpression(node.parent) || ts.isConditionalExpression(node.parent) || ts.isIfStatement(node.parent);
    tokens.push({ start, end: node.end, exact, norm, isCode: isCode(node), isContent, isOperation });
  };
  visit(sf);
  return tokens;
}

function isBreak(node: ts.Node): boolean {
  return ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined);
}

function listsOf(node: ts.Node): readonly ts.Node[] | undefined {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node)) return node.statements;
  if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) return node.members;
  if (ts.isEnumDeclaration(node)) return node.members;
  if (ts.isObjectLiteralExpression(node)) return node.properties;
  if (ts.isArrayLiteralExpression(node)) return node.elements;
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.filter((child) => !(ts.isJsxText(child) && child.containsOnlyTriviaWhiteSpaces));
  return undefined;
}

function firstTokenAtOrAfter(tokens: Token[], pos: number): number {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((tokens[mid]?.start ?? Infinity) < pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** Code touching these lines, including strings which span a line boundary. */
export function tokensOnLines(scan: FileScan, start: number, count: number): Token[] {
  if (count === 0) return [];
  const from = scan.lineStarts[start - 1] ?? scan.text.length;
  const to = scan.lineStarts[start - 1 + count] ?? scan.text.length;
  let first = firstTokenAtOrAfter(scan.tokens, from);
  if ((scan.tokens[first - 1]?.end ?? 0) > from) first--;
  return scan.tokens.slice(first, firstTokenAtOrAfter(scan.tokens, to));
}

export function codeOnLines(scan: FileScan, start: number, count: number): string[] {
  const tokens = tokensOnLines(scan, start, count);
  return tokens.map(({ start, exact }, i) => {
    const prev = tokens[i - 1];
    // Keep line breaks between tokens since a break after return can change the result.
    return prev && /[\r\n\u2028\u2029]/.test(scan.text.slice(prev.end, start)) ? '\n' + exact : exact;
  });
}

export function normText(tokens: Token[], start: number, end: number): string {
  const renames = new Map<string, number>();
  const parts: string[] = [];
  for (let i = start; i < end; i++) {
    const norm = tokens[i]?.norm;
    if (!norm) continue;
    if (norm.kind === 'fixed') {
      parts.push(norm.text);
      continue;
    }
    let index = renames.get(norm.name);
    if (index === undefined) {
      index = renames.size;
      renames.set(norm.name, index);
    }
    parts.push(`$${index}`);
  }
  return parts.join('\u0001');
}

export function exactText(tokens: Token[], start: number, end: number): string {
  return tokens
    .slice(start, end)
    .map((token) => token.exact)
    .join('\u0001');
}

// Lists are numbered across every scan, so windows from different files never share a list, even when one
// file's scan is reused next to fresh ones.
let lists = 0;

type ScanInput = { path: string; text: string; assumed: ReadonlySet<string> };

function scanFile({ path, text, assumed }: ScanInput): FileScan {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const { locals, topLevel, isLocal } = declaredNames(sf, assumed);
  const tokens = collectTokens(sf, isLocal);
  const windows: Window[] = [];
  const codeBefore = [0];
  for (const token of tokens) codeBefore.push((codeBefore.at(-1) ?? 0) + (token.isCode ? 1 : 0));

  const addSegment = (items: ts.Node[]): void => {
    if (items.length === 0) return;
    const list = lists++;
    const starts = items.map((item) => firstTokenAtOrAfter(tokens, item.getStart(sf)));
    const ends = items.map((item) => firstTokenAtOrAfter(tokens, item.end));
    let last = 0;
    for (let first = 0; first < items.length; first++) {
      const tokenStart = starts[first] ?? 0;
      if (last < first) last = first;
      while (last < items.length && (ends[last] ?? 0) - tokenStart < MIN_TOKENS) last++;
      if (last >= items.length) break;
      const tokenEnd = ends[last] ?? 0;
      if ((codeBefore[tokenEnd] ?? 0) === (codeBefore[tokenStart] ?? 0)) continue;
      windows.push({ list, first, last, tokenStart, tokenEnd, norm: Bun.hash(normText(tokens, tokenStart, tokenEnd)) });
    }
  };

  const visit = (node: ts.Node): void => {
    const items = listsOf(node);
    if (items) {
      let segment: ts.Node[] = [];
      for (const item of items) {
        if (isBreak(item)) {
          addSegment(segment);
          segment = [];
        } else segment.push(item);
      }
      addSegment(segment);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  // Git and the report split on LF. TypeScript also counts lone CR and Unicode separators.
  const lineStarts = sf.getLineStarts().filter((pos) => pos === 0 || text[pos - 1] === '\n');
  return { path, text, locals, topLevel, tokens, lineStarts, windows };
}

export function lineOf(scan: FileScan, pos: number): number {
  let low = 0;
  let high = scan.lineStarts.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((scan.lineStarts[mid] ?? Infinity) <= pos) low = mid + 1;
    else high = mid;
  }
  return low;
}

type Source = { path: string; text: string };

/** Scans every file, reusing a scan from `reuse` when its path and text are the same. */
export function scanAll(files: readonly Source[], reuse: readonly FileScan[] = []): FileScan[] {
  const known = new Map(reuse.map((scan) => [scan.path, scan]));
  return files.map(({ path, text }) => {
    const scan = known.get(path);
    return scan?.text === text ? scan : scanFile({ path, text, assumed: new Set() });
  });
}

/**
 * Which names a draft uses without declaring count as local: `none`; `likely`, those more of the repo's files
 * declare as a local than import or declare at their top level; or `all`, every name any file declares as a local.
 */
export type Assume = 'none' | 'likely' | 'all';

/**
 * Scans the repo's files, then drafts of code that may not run on their own. A fragment cut from a function uses
 * names it doesn't declare, and each draft says which of them count as local, so the caller can scan one draft
 * under each choice and keep every match.
 */
export function scanWithDrafts(files: readonly Source[], drafts: readonly (Source & { assume: Assume })[]): FileScan[] {
  const scans = scanAll(files);
  if (drafts.length === 0) return scans;
  const count = (names: (scan: FileScan) => ReadonlySet<string>): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const scan of scans) for (const name of names(scan)) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  };
  const top = count((scan) => scan.topLevel);
  const locals = count((scan) => scan.locals);
  const assumed: Record<Assume, ReadonlySet<string>> = {
    none: new Set(),
    likely: new Set([...locals].filter(([name, n]) => n > (top.get(name) ?? 0)).map(([name]) => name)),
    all: new Set(locals.keys()),
  };
  return [...scans, ...drafts.map(({ path, text, assume }) => scanFile({ path, text, assumed: assumed[assume] }))];
}
