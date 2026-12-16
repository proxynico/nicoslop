import type TS from 'typescript';
import type { SourceText } from './git';
import { CONTENT, LOCAL, type Scan, SYNTAX, type Window } from './saved';
import { ts } from './parser';

const MIN_TOKENS = 60;

/** `isContent` marks names, values and on-screen text, as against keywords and punctuation. */
type Token = { start: number; end: number; exact: string; norm: Norm; isCode: boolean; isContent: boolean };
type Norm = { kind: 'fixed'; text: string } | { kind: 'local'; name: string };

const LITERALS = new Map<TS.SyntaxKind, string>([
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
function isJsxContent(node: TS.Node): boolean {
  return ts.isJsxText(node) || (ts.isStringLiteral(node) && ts.isJsxAttribute(node.parent));
}

function scriptKind(path: string): TS.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.ts') || path.endsWith('.mts') || path.endsWith('.cts')) return ts.ScriptKind.TS;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function bindingNames(name: TS.BindingName, into: string[]): void {
  if (ts.isIdentifier(name)) {
    into.push(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) bindingNames(element.name, into);
  }
}

function isTopLevel(node: TS.Node): boolean {
  let parent = node.parent;
  while (parent && (ts.isVariableDeclarationList(parent) || ts.isVariableStatement(parent))) parent = parent.parent;
  return parent !== undefined && ts.isSourceFile(parent);
}

/**
 * Names declared inside functions and blocks, which a copy can rename without changing behavior, plus `assumed`
 * names the file uses without declaring them at its top level.
 */
function declaredNames(sf: TS.SourceFile, assumed: ReadonlySet<string>): { locals: Set<string>; topLevel: Set<string> } {
  const topLevel = new Set<string>();
  const declared: string[] = [];
  const visit = (node: TS.Node): void => {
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
      if (isTopLevel(node)) for (const name of names) topLevel.add(name);
      else declared.push(...names);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { locals: new Set([...declared, ...assumed].filter((name) => !topLevel.has(name))), topLevel };
}

/** True when the identifier names a property, key, tag, or type, which stays fixed across a nearly identical copy. */
function isFixedName(id: TS.Identifier): boolean {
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
function isCode(node: TS.Node): boolean {
  const parent = node.parent;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return true;
  if (ts.isArrowFunction(parent) || ts.isBinaryExpression(parent) || ts.isConditionalExpression(parent)) return true;
  return node.kind >= ts.SyntaxKind.FirstKeyword && node.kind <= ts.SyntaxKind.LastKeyword && !DATA_KEYWORDS.has(node.kind);
}

function collectTokens(sf: TS.SourceFile, locals: ReadonlySet<string>): Token[] {
  const tokens: Token[] = [];
  const visit = (node: TS.Node): void => {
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
    else if (ts.isIdentifier(node) && locals.has(node.text) && !isFixedName(node)) norm = { kind: 'local', name: node.text };
    else norm = { kind: 'fixed', text: exact };
    const isContent = ts.isIdentifier(node) || ts.isPrivateIdentifier(node) || ts.isJsxText(node) || literal !== undefined;
    tokens.push({ start, end: node.end, exact, norm, isCode: isCode(node), isContent });
  };
  visit(sf);
  return tokens;
}

function isBreak(node: TS.Node): boolean {
  return ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined);
}

function listsOf(node: TS.Node): readonly TS.Node[] | undefined {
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

function normText(tokens: Token[], start: number, end: number): string {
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

/** `assumed` names count as local when the text uses them without declaring them at its top level. */
export function scanFile({ path, text }: SourceText, assumed: ReadonlySet<string>): Scan {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind(path));
  const { locals, topLevel } = declaredNames(sf, assumed);
  const tokens = collectTokens(sf, locals);
  const windows: Window[] = [];
  let lists = 0;
  const codeBefore = [0];
  for (const token of tokens) codeBefore.push((codeBefore.at(-1) ?? 0) + (token.isCode ? 1 : 0));

  const addSegment = (items: TS.Node[]): void => {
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

  const visit = (node: TS.Node): void => {
    const items = listsOf(node);
    if (items) {
      let segment: TS.Node[] = [];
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

  return {
    locals,
    topLevel,
    starts: Uint32Array.from(tokens, (token) => token.start),
    ends: Uint32Array.from(tokens, (token) => token.end),
    kinds: Uint8Array.from(tokens, (token) => (token.norm.kind === 'local' ? LOCAL : token.isContent ? CONTENT : SYNTAX)),
    lineStarts: Uint32Array.from(sf.getLineStarts()),
    windows,
  };
}
