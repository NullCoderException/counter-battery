import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface VirtualSourceFile {
  /** Repo-relative POSIX path, e.g. `src/sim/engine.ts`. */
  readonly path: string;
  readonly content: string;
}

export type SeamViolationRule =
  | 'contracts-sim-zero-imports'
  | 'contracts-client-only-sim-contracts'
  | 'contracts-no-three'
  | 'sim-no-three'
  | 'sim-no-dom'
  | 'sim-dag'
  | 'render-no-ui'
  | 'render-no-sim'
  | 'render-dag'
  | 'ui-no-three'
  | 'ui-no-render'
  | 'ui-no-sim'
  | 'ui-dag'
  | 'app-no-three'
  | 'app-dag'
  | 'audio-no-three'
  | 'audio-dag'
  | 'sim-public-entrypoint-only'
  | 'ai-commander-isolation';

export interface SeamViolation {
  readonly file: string;
  readonly line: number;
  readonly rule: SeamViolationRule;
  readonly specifierOrSymbol: string;
  readonly message: string;
}

type ModuleZone =
  | 'contracts_sim'
  | 'contracts_client'
  | 'contracts_other'
  | 'sim'
  | 'render'
  | 'ui'
  | 'app'
  | 'audio'
  | 'main'
  | 'tests'
  | 'other';

interface ExtractedImport {
  readonly specifier: string;
  readonly line: number;
}

interface ExtractedForbiddenSymbol {
  readonly symbol: string;
  readonly line: number;
}

const FORBIDDEN_DOM_SYMBOLS = new Set<string>([
  'window',
  'document',
  'navigator',
  'location',
  'localStorage',
  'sessionStorage',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'HTMLElement',
  'HTMLCanvasElement',
  'HTMLDivElement',
  'HTMLInputElement',
  'HTMLButtonElement',
  'Element',
  'Node',
  'EventTarget',
  'MouseEvent',
  'PointerEvent',
  'KeyboardEvent',
  'ResizeObserver',
  'MutationObserver',
  'WebGLRenderingContext',
  'WebGL2RenderingContext',
]);

const FORBIDDEN_DOM_PACKAGES = new Set<string>(['jsdom', 'happy-dom']);

const FORBIDDEN_AI_COMMANDER_TARGETS = new Set<string>([
  'src/sim/engine',
  'src/sim/snapshot',
  'src/sim/history',
]);

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function classifyZone(posixRelPath: string): ModuleZone {
  if (posixRelPath === 'src/contracts/sim.ts') return 'contracts_sim';
  if (posixRelPath === 'src/contracts/client.ts') return 'contracts_client';
  if (posixRelPath.startsWith('src/contracts/')) return 'contracts_other';
  if (posixRelPath.startsWith('src/sim/')) return 'sim';
  if (posixRelPath.startsWith('src/render/')) return 'render';
  if (posixRelPath.startsWith('src/ui/')) return 'ui';
  if (posixRelPath.startsWith('src/app/')) return 'app';
  if (posixRelPath.startsWith('src/audio/')) return 'audio';
  if (posixRelPath === 'src/main.ts') return 'main';
  if (posixRelPath.startsWith('tests/')) return 'tests';
  return 'other';
}

function isThreeSpecifier(specifier: string): boolean {
  return specifier === 'three' || specifier.startsWith('three/');
}

function isCssSpecifier(specifier: string): boolean {
  return specifier.endsWith('.css');
}

function resolveRelativeTarget(fromPosixRelPath: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null;
  const fromDir = path.posix.dirname(fromPosixRelPath);
  let resolved = path.posix.normalize(path.posix.join(fromDir, specifier));
  resolved = resolved.replace(/\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/, '');
  resolved = resolved.replace(/\/index$/, '');
  return resolved;
}

function isSimPublicEntrypoint(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/sim';
}

function isSimInternalTarget(resolvedTarget: string): boolean {
  return resolvedTarget.startsWith('src/sim/');
}

function isRenderEntrypoint(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/render';
}

function isUiEntrypoint(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/ui';
}

function isAppEntrypoint(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/app';
}

function isAudioEntrypoint(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/audio';
}

function isContractsSimTarget(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/contracts/sim';
}

function isContractsClientTarget(resolvedTarget: string): boolean {
  return resolvedTarget === 'src/contracts/client';
}

function isAnyContractsTarget(resolvedTarget: string): boolean {
  return isContractsSimTarget(resolvedTarget) || isContractsClientTarget(resolvedTarget);
}

function getLineNumber(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function extractImports(sourceFile: ts.SourceFile): ExtractedImport[] {
  const imports: ExtractedImport[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        line: getLineNumber(sourceFile, node.moduleSpecifier.getStart(sourceFile)),
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push({
        specifier: node.moduleSpecifier.text,
        line: getLineNumber(sourceFile, node.moduleSpecifier.getStart(sourceFile)),
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      imports.push({
        specifier: node.moduleReference.expression.text,
        line: getLineNumber(sourceFile, node.moduleReference.expression.getStart(sourceFile)),
      });
    } else if (ts.isCallExpression(node)) {
      const firstArg = node.arguments[0];
      if (firstArg && ts.isStringLiteral(firstArg)) {
        const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
        if (isDynamicImport || isRequire) {
          imports.push({
            specifier: firstArg.text,
            line: getLineNumber(sourceFile, firstArg.getStart(sourceFile)),
          });
        }
      }
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      imports.push({
        specifier: node.argument.literal.text,
        line: getLineNumber(sourceFile, node.argument.literal.getStart(sourceFile)),
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return imports;
}

function isIdentifierInReferencePosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;

  // Property access `obj.window` -> `window` is a property name, not a global reference.
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  // Qualified name `Foo.Bar` -> `Bar` is right-hand member; check only leftmost identifier.
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  // Object literal property key `{ window: 1 }` -> property name, not a global reference.
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  // Type / interface / class / enum member declaration name.
  if (
    (ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent) ||
      ts.isBindingElement(parent)) &&
    parent.name === node
  ) {
    return false;
  }

  return true;
}

function extractForbiddenSymbols(
  sourceFile: ts.SourceFile,
  forbiddenSet: ReadonlySet<string>,
): ExtractedForbiddenSymbol[] {
  const matches: ExtractedForbiddenSymbol[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && forbiddenSet.has(node.text) && isIdentifierInReferencePosition(node)) {
      matches.push({
        symbol: node.text,
        line: getLineNumber(sourceFile, node.getStart(sourceFile)),
      });
    } else if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'globalThis' &&
      forbiddenSet.has(node.name.text)
    ) {
      matches.push({
        symbol: `globalThis.${node.name.text}`,
        line: getLineNumber(sourceFile, node.getStart(sourceFile)),
      });
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return matches;
}

export function analyzeSourceFile(file: VirtualSourceFile): SeamViolation[] {
  const posixPath = toPosixPath(file.path);
  const zone = classifyZone(posixPath);
  const violations: SeamViolation[] = [];

  const sourceFile = ts.createSourceFile(posixPath, file.content, ts.ScriptTarget.Latest, true);
  const imports = extractImports(sourceFile);

  // Symbol-level guardrails for zero DOM / zero Three.js leakage.
  if (zone === 'contracts_sim' || zone === 'sim') {
    for (const hit of extractForbiddenSymbols(sourceFile, FORBIDDEN_DOM_SYMBOLS)) {
      violations.push({
        file: posixPath,
        line: hit.line,
        rule: 'sim-no-dom',
        specifierOrSymbol: hit.symbol,
        message: `${posixPath}:${hit.line} references DOM/browser symbol '${hit.symbol}', forbidden in simulation/sim-contracts (ADR-0003).`,
      });
    }
    for (const hit of extractForbiddenSymbols(sourceFile, new Set(['THREE']))) {
      violations.push({
        file: posixPath,
        line: hit.line,
        rule: zone === 'contracts_sim' ? 'contracts-no-three' : 'sim-no-three',
        specifierOrSymbol: hit.symbol,
        message: `${posixPath}:${hit.line} references 'THREE', forbidden in ${zone} (ADR-0003).`,
      });
    }
    for (const libRef of sourceFile.libReferenceDirectives) {
      if (libRef.fileName.toLowerCase().includes('dom')) {
        violations.push({
          file: posixPath,
          line: getLineNumber(sourceFile, libRef.pos),
          rule: 'sim-no-dom',
          specifierOrSymbol: `/// <reference lib="${libRef.fileName}" />`,
          message: `${posixPath} references DOM lib '${libRef.fileName}', forbidden in ${zone} (ADR-0003).`,
        });
      }
    }
    for (const typeRef of sourceFile.typeReferenceDirectives) {
      violations.push({
        file: posixPath,
        line: getLineNumber(sourceFile, typeRef.pos),
        rule: zone === 'contracts_sim' ? 'contracts-sim-zero-imports' : 'sim-dag',
        specifierOrSymbol: `/// <reference types="${typeRef.fileName}" />`,
        message: `${posixPath} adds ambient type reference '${typeRef.fileName}', forbidden in ${zone} (ADR-0003).`,
      });
    }
  } else if (zone === 'contracts_client' || zone === 'contracts_other') {
    for (const hit of extractForbiddenSymbols(sourceFile, new Set(['THREE']))) {
      violations.push({
        file: posixPath,
        line: hit.line,
        rule: 'contracts-no-three',
        specifierOrSymbol: hit.symbol,
        message: `${posixPath}:${hit.line} references 'THREE', forbidden in client contracts (ADR-0003).`,
      });
    }
  }

  for (const imp of imports) {
    const { specifier, line } = imp;
    const resolved = resolveRelativeTarget(posixPath, specifier);

    // Universal rule outside src/sim/: never deep-import simulation internals.
    if (zone !== 'sim' && resolved && isSimInternalTarget(resolved)) {
      violations.push({
        file: posixPath,
        line,
        rule: 'sim-public-entrypoint-only',
        specifierOrSymbol: specifier,
        message: `${posixPath}:${line} deep-imports simulation internal '${specifier}'; external callers must import only 'src/sim' public entry point (ADR-0003).`,
      });
      continue;
    }

    switch (zone) {
      case 'contracts_sim': {
        violations.push({
          file: posixPath,
          line,
          rule: 'contracts-sim-zero-imports',
          specifierOrSymbol: specifier,
          message: `${posixPath}:${line} imports '${specifier}'; src/contracts/sim.ts must have zero imports (ADR-0003).`,
        });
        break;
      }

      case 'contracts_client': {
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'contracts-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; client contracts must expose zero Three.js types (ADR-0003).`,
          });
        } else if (!resolved || !isContractsSimTarget(resolved)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'contracts-client-only-sim-contracts',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/contracts/client.ts may import only from src/contracts/sim.ts (ADR-0003).`,
          });
        }
        break;
      }

      case 'contracts_other': {
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'contracts-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; contracts must never import Three.js (ADR-0003).`,
          });
        }
        break;
      }

      case 'sim': {
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'sim-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/sim/ must have zero Three.js imports (ADR-0003).`,
          });
        } else if (FORBIDDEN_DOM_PACKAGES.has(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'sim-no-dom',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/sim/ must have zero DOM dependencies (ADR-0003).`,
          });
        } else if (
          posixPath === 'src/sim/ai-commander.ts' &&
          resolved &&
          FORBIDDEN_AI_COMMANDER_TARGETS.has(resolved)
        ) {
          violations.push({
            file: posixPath,
            line,
            rule: 'ai-commander-isolation',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; Fair AI commander must never import engine.ts, snapshot.ts, or history.ts (ADR-0001, ADR-0005).`,
          });
        } else if (
          !resolved ||
          (!isContractsSimTarget(resolved) &&
            !isSimPublicEntrypoint(resolved) &&
            !isSimInternalTarget(resolved))
        ) {
          violations.push({
            file: posixPath,
            line,
            rule: 'sim-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/sim/ may import only src/contracts/sim.ts and internal src/sim/* modules (ADR-0003).`,
          });
        }
        break;
      }

      case 'render': {
        if (isThreeSpecifier(specifier)) {
          break;
        }
        if (resolved && (resolved === 'src/render' || resolved.startsWith('src/render/'))) {
          break;
        }
        if (resolved && isAnyContractsTarget(resolved)) {
          break;
        }
        if (resolved && (resolved === 'src/ui' || resolved.startsWith('src/ui/'))) {
          violations.push({
            file: posixPath,
            line,
            rule: 'render-no-ui',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/render/ must have zero coupling to src/ui/ (ADR-0003).`,
          });
        } else if (resolved && (isSimPublicEntrypoint(resolved) || isSimInternalTarget(resolved))) {
          violations.push({
            file: posixPath,
            line,
            rule: 'render-no-sim',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/render/ must communicate with simulation only through src/contracts/* (ADR-0003).`,
          });
        } else {
          violations.push({
            file: posixPath,
            line,
            rule: 'render-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/render/ may import only src/contracts/*, src/render/*, and three (ADR-0003).`,
          });
        }
        break;
      }

      case 'ui': {
        if (isCssSpecifier(specifier)) {
          break;
        }
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'ui-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/ui/ must have zero Three.js imports (ADR-0003).`,
          });
        } else if (resolved && (resolved === 'src/ui' || resolved.startsWith('src/ui/'))) {
          break;
        } else if (resolved && isAnyContractsTarget(resolved)) {
          break;
        } else if (resolved && (resolved === 'src/render' || resolved.startsWith('src/render/'))) {
          violations.push({
            file: posixPath,
            line,
            rule: 'ui-no-render',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/ui/ must have zero coupling to src/render/ (ADR-0003).`,
          });
        } else if (resolved && (isSimPublicEntrypoint(resolved) || isSimInternalTarget(resolved))) {
          violations.push({
            file: posixPath,
            line,
            rule: 'ui-no-sim',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/ui/ must not import src/sim/ directly (ADR-0003).`,
          });
        } else {
          violations.push({
            file: posixPath,
            line,
            rule: 'ui-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/ui/ may import only src/contracts/*, src/ui/*, and CSS assets (ADR-0003).`,
          });
        }
        break;
      }

      case 'app': {
        if (isCssSpecifier(specifier)) {
          break;
        }
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'app-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/app/ must not import Three.js directly (ADR-0003).`,
          });
        } else if (
          resolved &&
          (resolved === 'src/app' ||
            resolved.startsWith('src/app/') ||
            isAnyContractsTarget(resolved) ||
            isSimPublicEntrypoint(resolved) ||
            isRenderEntrypoint(resolved) ||
            isUiEntrypoint(resolved) ||
            isAudioEntrypoint(resolved))
        ) {
          break;
        } else {
          violations.push({
            file: posixPath,
            line,
            rule: 'app-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/app/ may import only src/contracts/*, src/app/*, and public entry points of sim/render/ui/audio (ADR-0003, ADR-0004).`,
          });
        }
        break;
      }

      case 'audio': {
        // ADR-0004: src/audio/ sees the match only through src/contracts/* (cues and settings).
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'audio-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/audio/ must have zero Three.js imports (ADR-0004).`,
          });
        } else if (
          resolved &&
          (resolved === 'src/audio' ||
            resolved.startsWith('src/audio/') ||
            isAnyContractsTarget(resolved))
        ) {
          break;
        } else {
          violations.push({
            file: posixPath,
            line,
            rule: 'audio-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/audio/ may import only src/contracts/* and src/audio/* (ADR-0004).`,
          });
        }
        break;
      }

      case 'main': {
        if (isCssSpecifier(specifier)) {
          break;
        }
        if (isThreeSpecifier(specifier)) {
          violations.push({
            file: posixPath,
            line,
            rule: 'app-no-three',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/main.ts must not import Three.js directly (ADR-0003).`,
          });
        } else if (resolved && (isAppEntrypoint(resolved) || isAnyContractsTarget(resolved))) {
          break;
        } else {
          violations.push({
            file: posixPath,
            line,
            rule: 'app-dag',
            specifierOrSymbol: specifier,
            message: `${posixPath}:${line} imports '${specifier}'; src/main.ts should bootstrap through src/app (ADR-0003).`,
          });
        }
        break;
      }

      case 'tests':
      case 'other':
        break;
    }
  }

  return violations;
}

export function analyzeVirtualFiles(files: readonly VirtualSourceFile[]): SeamViolation[] {
  return files.flatMap((file) => analyzeSourceFile(file));
}

function collectTsFiles(rootDir: string, relDir: string): VirtualSourceFile[] {
  const absDir = path.join(rootDir, relDir);
  let entries;
  try {
    entries = readdirSync(absDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: VirtualSourceFile[] = [];
  for (const entry of entries) {
    const childRel = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(rootDir, childRel));
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      results.push({
        path: childRel,
        content: readFileSync(path.join(rootDir, childRel), 'utf8'),
      });
    }
  }

  return results;
}

export function analyzeWorkspaceSeamViolations(rootDir: string): SeamViolation[] {
  const files = [
    ...collectTsFiles(rootDir, 'src'),
    ...collectTsFiles(rootDir, 'tests'),
    // Tooling such as the balance harness (scripts/balance/) must also use the public sim seam.
    ...collectTsFiles(rootDir, 'scripts'),
  ];
  return analyzeVirtualFiles(files);
}
