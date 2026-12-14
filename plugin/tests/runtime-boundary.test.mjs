import "./backend-loader.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";
import ts from "typescript";

const { decodeHostRouteFrame, decodePluginOutputFrame, openPeerMedia } = await import("../server/peer-rpc.ts");

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Mirror Paseo daemon's plugin compiler boundary rules (compiler-build.js + plugin-sdk-specifiers.js).
const PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS = [
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "@getpaseo/plugin/client/react-native",
];
const PLUGIN_SERVER_ONLY_SDK_SPECIFIERS = [
  "@getpaseo/plugin/server",
  "@getpaseo/plugin/server/provider",
  "@getpaseo/plugin/server/usage",
  "@getpaseo/plugin/server/acp",
];
const PLUGIN_SDK_SPECIFIERS = [
  "@getpaseo/plugin",
  ...PLUGIN_SERVER_ONLY_SDK_SPECIFIERS,
  ...PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS,
];
const SERVER_HOST_MODULES = [...PLUGIN_SDK_SPECIFIERS, "zod"];

function isNodeSpecifier(specifier) {
  return isBuiltin(specifier) || specifier.startsWith("node:") || specifier === "@types/node";
}

function declaredPackage({ specifier, kind, typeOnly }) {
  if (kind === "type-reference") return `@types/${specifier.replace(/^@/, "").replace("/", "__")}`;
  if (typeOnly && specifier === "node") return "@types/node";
  return specifier;
}

function directoryTarget(filePath, pluginDirectory) {
  const relative = path.relative(pluginDirectory, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return "invalid";
  const segments = relative.split(path.sep);
  if (segments.includes("node_modules")) return null;
  if (segments[0] === "client") return "client";
  if (segments[0] === "server") return "server";
  if (segments[0] === "shared") return "shared";
  if (/^index\.client\.tsx?$/.test(relative)) return "client";
  if (/^index\.server\.tsx?$/.test(relative)) return "server";
  return "invalid";
}

function containsPath(directory, filePath) {
  const relative = path.relative(directory, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function moduleBoundaryError(moduleLocation, target, filePath) {
  if (moduleLocation === "invalid") {
    return { errors: [{ text: `Plugin modules belong in client/, server/, or shared/: ${filePath}` }] };
  }
  if (moduleLocation === null || moduleLocation === "shared" || moduleLocation === target) return null;
  return {
    errors: [{ text: `${moduleLocation}-only module cannot be imported into the plugin ${target} bundle: ${filePath}` }],
  };
}

function lexicalBoundaryError(specifier, resolveDirectory, pluginDirectory, target) {
  if (!specifier.startsWith(".") && !path.isAbsolute(specifier)) return null;
  const lexicalPath = path.resolve(resolveDirectory, specifier);
  if (containsPath(pluginDirectory, lexicalPath)) {
    return moduleBoundaryError(directoryTarget(lexicalPath, pluginDirectory), target, lexicalPath);
  }
  return null;
}

function runtimeSpecifierError(specifier, target, importer) {
  let kind = null;
  if (specifier === "@getpaseo/plugin/client/host") kind = "host-private";
  else if (
    (specifier === "@getpaseo/plugin" ||
      specifier.startsWith("@getpaseo/plugin/") ||
      specifier === "@paseo/plugin" ||
      specifier.startsWith("@paseo/plugin/")) &&
    !PLUGIN_SDK_SPECIFIERS.includes(specifier)
  ) {
    kind = "Unknown SDK";
  } else if (target !== "server" && isNodeSpecifier(specifier)) {
    kind = "Node";
  } else if (target !== "server" && PLUGIN_SERVER_ONLY_SDK_SPECIFIERS.includes(specifier)) {
    kind = "server-only";
  } else if (
    target !== "client" &&
    (PLUGIN_CLIENT_ONLY_SDK_SPECIFIERS.includes(specifier) ||
      /^((?:@types\/)?react(?:-dom|-native)?|use-sync-external-store|@tanstack\/react-query)(\/|$)/.test(specifier))
  ) {
    kind = "client-only";
  }
  return kind
    ? { errors: [{ text: `${kind} module cannot be imported into the plugin ${target} bundle: ${specifier} imported by ${importer}` }] }
    : null;
}

function createPluginImportReader(directory) {
  const configFile = ts.findConfigFile(directory, ts.sys.fileExists);
  const config = configFile
    ? ts.getParsedCommandLineOfConfigFile(configFile, {}, {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(diagnostic) {
          throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
        },
      })
    : undefined;
  const options = {
    ...config?.options,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
  };
  const cache = ts.createModuleResolutionCache(directory, f => f, options);
  return {
    resolve(specifier, importer, kind) {
      const resolved = kind === "type-reference"
        ? ts.resolveTypeReferenceDirective(specifier, importer, options, ts.sys).resolvedTypeReferenceDirective?.resolvedFileName
        : ts.resolveModuleName(
            specifier,
            importer,
            options,
            ts.sys,
            cache,
            undefined,
            kind === "require-call" ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext,
          ).resolvedModule?.resolvedFileName;
      return resolved ? realpathSync.native(resolved) : undefined;
    },
    read(file) {
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const imports = [];
      const add = (node, typeOnly, kind = "import-statement") => {
        if (node && ts.isStringLiteralLike(node)) {
          imports.push({ specifier: node.text, kind, typeOnly: source.isDeclarationFile || typeOnly });
        }
      };
      const onlyTypeBindings = bindings =>
        !!bindings &&
        (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
        bindings.elements.length > 0 &&
        bindings.elements.every(el => el.isTypeOnly);
      const visit = node => {
        if (ts.isImportDeclaration(node)) {
          const clause = node.importClause;
          const typeOnly = !!clause?.isTypeOnly || (!clause?.name && onlyTypeBindings(clause?.namedBindings));
          add(node.moduleSpecifier, typeOnly);
        } else if (ts.isExportDeclaration(node)) {
          add(node.moduleSpecifier, node.isTypeOnly || onlyTypeBindings(node.exportClause));
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
          add(node.argument.literal, true);
        } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
          add(node.moduleReference.expression, node.isTypeOnly, "require-call");
        } else if (ts.isCallExpression(node)) {
          if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], false, "dynamic-import");
          else if (ts.isIdentifier(node.expression) && node.expression.text === "require") add(node.arguments[0], false, "require-call");
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      for (const ref of source.referencedFiles) {
        imports.push({ specifier: path.resolve(path.dirname(file), ref.fileName), kind: "import-statement", typeOnly: true });
      }
      for (const ref of source.typeReferenceDirectives) {
        imports.push({ specifier: ref.fileName, kind: "type-reference", typeOnly: true });
      }
      return imports;
    },
  };
}

function createRuntimeBoundaryPlugin(target, pluginDirectory) {
  const boundaryResolution = {};
  return {
    name: `paseo-plugin-${target}-runtime-boundary`,
    setup(buildContext) {
      const checked = new Set();
      const imports = createPluginImportReader(pluginDirectory);
      const resolvedBoundaryError = (resolvedFile, _specifier, _importer, owner) => {
        const file = realpathSync.native(resolvedFile);
        return moduleBoundaryError(directoryTarget(file, pluginDirectory), owner, file);
      };
      async function resolveImportFiles(file, specifier, kind, typeOnly) {
        const declaration = imports.resolve(specifier, file, kind);
        const dependencyFiles = new Set();
        if (declaration && (typeOnly || /\.d\.[cm]?ts$/.test(declaration))) dependencyFiles.add(declaration);
        if (typeOnly && !declaration) {
          throw new Error(`Could not resolve type dependency "${specifier}" imported by ${file}`);
        }
        if (!typeOnly && kind !== "type-reference") {
          const resolution = await buildContext.resolve(specifier, { importer: file, resolveDir: path.dirname(file), kind });
          if (!resolution.errors.length && !resolution.external && resolution.namespace === "file") {
            dependencyFiles.add(realpathSync.native(resolution.path));
          }
        }
        return dependencyFiles;
      }
      async function checkSourceImports(sourcePath, inheritedOwner) {
        const file = realpathSync.native(sourcePath);
        const owner = directoryTarget(file, pluginDirectory) === "shared" ? "shared" : inheritedOwner;
        const key = `${owner}:${file}`;
        if (checked.has(key) || !/\.[cm]?[jt]sx?$/.test(file)) return null;
        checked.add(key);
        for (const { specifier, kind, typeOnly } of imports.read(file)) {
          const packageSpecifier = declaredPackage({ specifier, kind, typeOnly });
          const error =
            runtimeSpecifierError(specifier, owner, file) ??
            runtimeSpecifierError(packageSpecifier, owner, file) ??
            lexicalBoundaryError(specifier, path.dirname(file), pluginDirectory, owner);
          if (error) return error;
          if (typeOnly && specifier.startsWith("@getpaseo/protocol/")) continue;
          if (
            PLUGIN_SDK_SPECIFIERS.includes(specifier) ||
            /^(zod|react|react-native|@tanstack\/react-query)(\/|$)/.test(specifier) ||
            isNodeSpecifier(specifier) ||
            packageSpecifier === "@types/node"
          ) {
            continue;
          }
          const dependencyFiles = await resolveImportFiles(file, specifier, kind, typeOnly);
          for (const dependencyFile of dependencyFiles) {
            const boundaryError = resolvedBoundaryError(dependencyFile, specifier, file, owner);
            if (boundaryError) return boundaryError;
            const dependencyError = await checkSourceImports(dependencyFile, owner);
            if (dependencyError) return dependencyError;
          }
        }
        return null;
      }
      buildContext.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, args => checkSourceImports(args.path, target));
      buildContext.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === "entry-point" || args.pluginData === boundaryResolution) return null;
        const importer = args.namespace === "file" ? realpathSync.native(args.importer) : args.importer;
        const resolveDir = args.namespace === "file" ? path.dirname(importer) : args.resolveDir;
        const owner = directoryTarget(importer, pluginDirectory) === "shared" ? "shared" : target;
        const specifierError = runtimeSpecifierError(args.path, owner, importer);
        if (specifierError) return specifierError;
        const lexicalError = lexicalBoundaryError(args.path, resolveDir, pluginDirectory, owner);
        if (lexicalError) return lexicalError;
        const resolution = await buildContext.resolve(args.path, {
          importer,
          namespace: args.namespace,
          resolveDir,
          kind: args.kind,
          pluginData: boundaryResolution,
          with: args.with,
        });
        if (resolution.errors.length > 0 || resolution.external || resolution.namespace !== "file") return null;
        return resolvedBoundaryError(resolution.path, args.path, importer, owner);
      });
    },
  };
}

function checkSharedDependencies(inputs, pluginDirectory) {
  const inputLocation = file => {
    const abs = path.resolve(pluginDirectory, file);
    return directoryTarget(existsSync(abs) ? realpathSync.native(abs) : abs, pluginDirectory);
  };
  const pending = Object.keys(inputs).filter(file => inputLocation(file) === "shared");
  const visited = new Set();
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    for (const dep of inputs[file]?.imports ?? []) {
      const loc = dep.external ? null : inputLocation(dep.path);
      const err =
        runtimeSpecifierError(dep.original ?? dep.path, "shared", file) ??
        (dep.external ? null : moduleBoundaryError(loc === "invalid" ? null : loc, "shared", dep.path));
      if (err?.errors?.length) throw new Error(err.errors[0].text);
      if (!dep.external) pending.push(dep.path);
    }
  }
}

async function compileStoreTarget(pluginDirectory, entryName, target) {
  const entryPath = realpathSync.native(path.join(pluginDirectory, entryName));
  const canonicalDir = realpathSync.native(pluginDirectory);
  const result = await esbuild.build({
    absWorkingDir: canonicalDir,
    entryPoints: [entryPath],
    bundle: true,
    format: "cjs",
    jsx: "automatic",
    loader: { ".svg": "text" },
    platform: target === "server" ? "node" : "neutral",
    target: target === "server" ? "node20" : "es2020",
    mainFields: target === "client" ? ["module", "main"] : undefined,
    supported: target === "client" ? { "async-await": false } : undefined,
    external: target === "client"
      ? [...PLUGIN_SDK_SPECIFIERS, "@tanstack/react-query", "react", "react/jsx-runtime", "react-native", "zod"]
      : SERVER_HOST_MODULES,
    plugins: [createRuntimeBoundaryPlugin(target, canonicalDir)],
    metafile: true,
    logLevel: "silent",
    treeShaking: true,
    write: false,
  });
  checkSharedDependencies(result.metafile.inputs, canonicalDir);
  return result.outputFiles[0]?.text ?? "";
}

function copyCleanCheckout(dst) {
  cpSync(PLUGIN_ROOT, dst, {
    recursive: true,
    filter: src => {
      const rel = path.relative(PLUGIN_ROOT, src).replace(/\\/g, "/");
      if (!rel) return true;
      const top = rel.split("/")[0];
      return top !== "node_modules" && top !== "tests" && top !== "package-lock.json";
    },
  });
}

test("clean store checkout without node_modules builds both server and client bundles cleanly", async t => {
  const scratch = mkdtempSync(path.join(tmpdir(), "paseo-watch-boundary-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));

  const checkoutPlugin = path.join(scratch, "checkout", "plugin");
  copyCleanCheckout(checkoutPlugin);
  assert.equal(existsSync(path.join(checkoutPlugin, "node_modules")), false);

  const serverBundle = await compileStoreTarget(checkoutPlugin, "index.server.ts", "server");
  assert.ok(serverBundle.length > 10_000, "server bundle should be non-empty");
  assert.doesNotMatch(serverBundle, /@getpaseo\/client/);

  const clientBundle = await compileStoreTarget(checkoutPlugin, "index.client.tsx", "client");
  assert.ok(clientBundle.length > 10_000, "client bundle should be non-empty");
  assert.doesNotMatch(clientBundle, /@getpaseo\/client/);

  // Negative check: ensure the boundary validator catches unresolvable type dependencies like @getpaseo/client.
  const entryFile = path.join(checkoutPlugin, "index.server.ts");
  writeFileSync(entryFile, `import type { PaseoApi } from "@getpaseo/client";\n${readFileSync(entryFile, "utf8")}`);
  await assert.rejects(
    compileStoreTarget(checkoutPlugin, "index.server.ts", "server"),
    /Could not resolve type dependency "@getpaseo\/client"/,
  );
});

test("peer-rpc decodes Paseo host-route and plugin-output binary frames safely", () => {
  const routeId = "route-abc";
  const requestId = "req-123";
  const payload = new Uint8Array([1, 2, 3, 4, 5]);
  const reqBytes = new TextEncoder().encode(requestId);
  const pluginFrame = new Uint8Array(2 + reqBytes.length + payload.length);
  pluginFrame[0] = 0x21;
  pluginFrame[1] = reqBytes.length;
  pluginFrame.set(reqBytes, 2);
  pluginFrame.set(payload, 2 + reqBytes.length);

  const routeBytes = new TextEncoder().encode(routeId);
  const hostFrame = new Uint8Array(3 + routeBytes.length + pluginFrame.length);
  hostFrame[0] = 0x30;
  new DataView(hostFrame.buffer).setUint16(1, routeBytes.length);
  hostFrame.set(routeBytes, 3);
  hostFrame.set(pluginFrame, 3 + routeBytes.length);

  const routed = decodeHostRouteFrame(hostFrame);
  assert.ok(routed);
  assert.equal(routed.routeId, routeId);

  const output = decodePluginOutputFrame(routed.payload);
  assert.ok(output);
  assert.equal(output.requestId, requestId);
  assert.deepEqual([...output.payload], [1, 2, 3, 4, 5]);

  // Corrupt or truncated frames return null.
  assert.equal(decodeHostRouteFrame(new Uint8Array([0x29, 0, 1, 65])), null);
  assert.equal(decodeHostRouteFrame(new Uint8Array([0x30, 0, 10, 65])), null);
  assert.equal(decodePluginOutputFrame(new Uint8Array([0x20, 1, 65])), null);
  assert.equal(decodePluginOutputFrame(new Uint8Array([0x21, 10, 65])), null);
});

test("peer-rpc completes Paseo host-route handshake and handles JSON + binary plugin RPCs", async t => {
  const home = mkdtempSync(path.join(tmpdir(), "paseo-watch-peer-rpc-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  writeFileSync(path.join(home, "paseo.pid"), JSON.stringify({ listen: "127.0.0.1:43210", serverId: "srv_local" }));
  writeFileSync(path.join(home, "local-credential"), "secret-local-token\n");

  const sent = [];
  const routeId = "rt_" + randomUUID().slice(0, 8);

  class FakeSocket {
    binaryType = "arraybuffer";
    readyState = 0;
    listeners = new Map();
    constructor(url) {
      assert.equal(url, "ws://127.0.0.1:43210/ws");
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit("open");
      });
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    emit(type, event) {
      for (const fn of this.listeners.get(type) ?? []) fn(event);
    }
    send(data) {
      const msg = JSON.parse(String(data));
      sent.push(msg);
      if (msg.type === "hello") {
        assert.equal(msg.auth?.token, "secret-local-token");
        queueMicrotask(() => this.emit("message", {
          data: JSON.stringify({ type: "session", message: { type: "status", payload: { status: "server_info", serverId: "srv_local" } } }),
        }));
        return;
      }
      const m = msg.message;
      if (m.type === "hosts.list.request") {
        queueMicrotask(() => this.emit("message", {
          data: JSON.stringify({
            type: "session",
            message: {
              type: "hosts.list.response",
              payload: {
                requestId: m.requestId,
                directory: {
                  self: { serverId: "srv_local" },
                  hosts: [{ serverId: "srv_peer", enabled: true, status: "online" }],
                },
              },
            },
          }),
        }));
      } else if (m.type === "hosts.route.open.request") {
        assert.equal(m.serverId, "srv_peer");
        queueMicrotask(() => this.emit("message", {
          data: JSON.stringify({
            type: "session",
            message: { type: "hosts.route.open.response", payload: { requestId: m.requestId, routeId } },
          }),
        }));
      } else if (m.type === "hosts.route.frame.request") {
        const inner = JSON.parse(m.data);
        if (inner.type === "hello") {
          queueMicrotask(() => this.emit("message", {
            data: JSON.stringify({
              type: "session",
              message: {
                type: "hosts.route.frame",
                payload: {
                  subscriptionId: routeId,
                  data: JSON.stringify({ type: "session", message: { type: "status", payload: { status: "server_info", serverId: "srv_peer" } } }),
                },
              },
            }),
          }));
        } else if (inner.message?.type === "plugin.rpc.invoke.request") {
          const { requestId, method } = inner.message;
          if (method === "media.inspect") {
            queueMicrotask(() => this.emit("message", {
              data: JSON.stringify({
                type: "session",
                message: {
                  type: "hosts.route.frame",
                  payload: {
                    subscriptionId: routeId,
                    data: JSON.stringify({
                      type: "session",
                      message: { type: "plugin.rpc.invoke.response", payload: { requestId, output: { ok: true, size: 4 } } },
                    }),
                  },
                },
              }),
            }));
          } else if (method === "media.chunk") {
            const reqBytes = new TextEncoder().encode(requestId);
            const chunk = new Uint8Array([9, 8, 7, 6]);
            const pf = new Uint8Array(2 + reqBytes.length + chunk.length);
            pf[0] = 0x21;
            pf[1] = reqBytes.length;
            pf.set(reqBytes, 2);
            pf.set(chunk, 2 + reqBytes.length);
            const rtBytes = new TextEncoder().encode(routeId);
            const hf = new Uint8Array(3 + rtBytes.length + pf.length);
            hf[0] = 0x30;
            new DataView(hf.buffer).setUint16(1, rtBytes.length);
            hf.set(rtBytes, 3);
            hf.set(pf, 3 + rtBytes.length);
            queueMicrotask(() => this.emit("message", { data: hf.buffer }));
          }
        }
      }
    }
    close() {
      this.readyState = 3;
    }
  }

  const channel = await openPeerMedia("srv_peer", { home, WebSocketImpl: FakeSocket });
  const inspected = await channel.invoke("media.inspect", { path: "/tmp/a.png" });
  assert.deepEqual(inspected, { ok: true, size: 4 });
  const bytes = await channel.invoke("media.chunk", { path: "/tmp/a.png", offset: 0, length: 4 });
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [9, 8, 7, 6]);
  // A routed socket can stay OPEN after a response frame has been lost.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const missing = channel.invoke("media.lost", {}).catch(error => error);
  t.mock.timers.tick(10_000);
  const error = await Promise.race([missing, new Promise(resolve => setImmediate(resolve))]);
  assert.equal(error?.code, "DAEMON_REQUEST_TIMEOUT");
  await assert.rejects(channel.invoke("media.inspect", {}), /断开/);
  await channel.close();
  assert.equal(sent.filter(s => s.message?.type === "hosts.route.close.request" && s.message?.routeId === routeId).length, 1);
});
