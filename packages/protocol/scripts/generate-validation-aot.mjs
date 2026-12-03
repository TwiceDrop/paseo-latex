import { mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateMessageDefaultsModule } from "./extract-message-defaults.mjs";
import { compileWithSharedValidators } from "./share-validation-bodies.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envelopeSource = resolve(packageRoot, "src/validation/ws-outbound-envelope.ts");
const source = resolve(packageRoot, "codegen/generated/ws-outbound.compile.ts");
const runtimeSchemaMetadata = resolve(
  packageRoot,
  "src/generated/validation/ws-outbound-schema-metadata.ts",
);
const output = resolve(packageRoot, "src/generated/validation/ws-outbound.aot.ts");
const defaultsOutput = resolve(packageRoot, "src/generated/validation/message-defaults.ts");

const require = createRequire(import.meta.url);
const zodAotEntry = require.resolve("zod-aot");
const zodAotRoot = resolve(dirname(zodAotEntry), "..");
const emitterPath = resolve(zodAotRoot, "dist/cli/emitter.js");
const discriminatedUnionPath = resolve(
  zodAotRoot,
  "dist/core/codegen/schemas/discriminated-union.js",
);

async function ensureZodAotRuntimeImportExtensionPatch() {
  const emitter = await readFile(emitterPath, "utf8");
  if (emitter.includes('sourceRelPath.endsWith(".js")')) {
    return;
  }

  const before = 'let importPath = sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  const after =
    'let importPath = sourceRelPath.endsWith(".js")\n        ? sourceRelPath\n        : sourceRelPath.replace(/\\.[cm]?[jt]sx?$/, "");';
  if (!emitter.includes(before)) {
    throw new Error("zod-aot emitter shape changed; update the runtime import extension patch");
  }
  await writeFile(emitterPath, emitter.replace(before, after));
}

async function ensureZodAotDiscriminatedUnionOutputPatch() {
  let discriminatedUnionEmitter = await readFile(discriminatedUnionPath, "utf8");
  if (
    discriminatedUnionEmitter.includes(
      "const needsOutputPropagation = ir.options.some(hasMutation);",
    )
  ) {
    return;
  }

  const importBefore = 'import { escapeString } from "../context.js";';
  const importAfter = 'import { escapeString, hasMutation } from "../context.js";';
  const outputFlagBefore = "const discKey = escapeString(ir.discriminator);\n    let code = emit `";
  const outputFlagAfter =
    "const discKey = escapeString(ir.discriminator);\n    const needsOutputPropagation = ir.options.some(hasMutation);\n    let code = emit `";
  const propagationBefore =
    "        ${g.visit(option, { input: objVar, output: objVar })}\n        break;`;";
  const propagationAfter =
    '        ${g.visit(option, { input: objVar, output: objVar })}\n        ${needsOutputPropagation ? `${g.output}=${objVar};` : ""}\n        break;`;';

  if (
    !discriminatedUnionEmitter.includes(importBefore) ||
    !discriminatedUnionEmitter.includes(outputFlagBefore) ||
    !discriminatedUnionEmitter.includes(propagationBefore)
  ) {
    throw new Error("zod-aot discriminated-union emitter shape changed; update the output patch");
  }

  discriminatedUnionEmitter = discriminatedUnionEmitter
    .replace(importBefore, importAfter)
    .replace(outputFlagBefore, outputFlagAfter)
    .replace(propagationBefore, propagationAfter);
  await writeFile(discriminatedUnionPath, discriminatedUnionEmitter);
}

async function ensureZodAotSharingHook(file, before, after) {
  const path = resolve(zodAotRoot, "dist/core/codegen", file);
  const content = await readFile(path, "utf8");
  if (content.includes(after)) return;
  if (!content.includes(before)) {
    throw new Error(`zod-aot ${file} changed; update the shared-validator hook`);
  }
  await writeFile(path, content.replace(before, after));
}

await Promise.all([
  ensureZodAotRuntimeImportExtensionPatch(),
  ensureZodAotDiscriminatedUnionOutputPatch(),
  ensureZodAotSharingHook(
    "index.js",
    "usedHelpers: new Set(),",
    "usedHelpers: new Set(),\n        shared: options?.shared,",
  ),
  ...["fast", "slow"].map((mode) => {
    const dispatch = `export function generate${mode === "fast" ? "Fast" : "Slow"}(ir, g) {`;
    return ensureZodAotSharingHook(
      `${mode}-path.js`,
      dispatch,
      `${dispatch}\n    const shared = g.ctx.shared?.${mode}?.(ir, g);\n    if (shared !== undefined) return shared;`,
    );
  }),
]);

const [
  { loadSourceFile },
  { discoverSchemas },
  { extractSchema },
  { generateValidator },
  { createFastGen, generateFast },
  { createSlowGen, generateSlow },
  { generateCompiledFileContent },
] = await Promise.all([
  import(pathToFileURL(resolve(zodAotRoot, "dist/loader.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/discovery.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/core/extract/index.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/index.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/fast-path.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/core/codegen/slow-path.js")).href),
  import(pathToFileURL(resolve(zodAotRoot, "dist/cli/emitter.js")).href),
]);

// One compiled validator per session message plus a tag-only envelope. zod-aot emits one function
// per compiled schema, so this keeps every generated function small enough for V8 to optimize cheaply.
const {
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  helloRejectedReasons,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
} = await loadSourceFile(envelopeSource, { cacheBust: true });
const sessionTags = sessionOutboundMessageOptions.map((option) => option.shape.type.value);
function sessionExport(index) {
  return `SessionOutboundMessage${index}`;
}
const envelopeImport = relative(dirname(source), envelopeSource)
  .replace(/\.ts$/, ".js")
  .split(sep)
  .join("/");
const metadataImport = relative(dirname(runtimeSchemaMetadata), envelopeSource)
  .replace(/\.ts$/, ".js")
  .split(sep)
  .join("/");

await mkdir(dirname(source), { recursive: true });
await writeFile(
  source,
  [
    "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
    'import { compile } from "zod-aot";',
    `import { WSOutboundEnvelopeSchema, sessionOutboundMessageOptions } from "${envelopeImport}";`,
    "export const WSOutboundEnvelope = compile(WSOutboundEnvelopeSchema);",
    ...sessionTags.map(
      (_, index) =>
        `export const ${sessionExport(index)} = compile(sessionOutboundMessageOptions[${index}]);`,
    ),
    "",
  ].join("\n"),
);
await mkdir(dirname(runtimeSchemaMetadata), { recursive: true });
await writeFile(
  runtimeSchemaMetadata,
  [
    "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
    `import { WSOutboundEnvelopeSchema, sessionOutboundMessageOptions } from "${metadataImport}";`,
    "export const WSOutboundEnvelope = { schema: WSOutboundEnvelopeSchema };",
    "function sessionSchema<Index extends number>(index: Index) {",
    "  return { schema: sessionOutboundMessageOptions[index] };",
    "}",
    ...sessionTags.map(
      (_, index) => `export const ${sessionExport(index)} = sessionSchema(${index});`,
    ),
    "",
  ].join("\n"),
);

const schemas = await discoverSchemas(source, { cacheBust: true });
if (schemas.length !== sessionTags.length + 1) {
  throw new Error(
    `Expected ${sessionTags.length + 1} zod-aot compile() exports in ${relative(packageRoot, source)}, found ${schemas.length}`,
  );
}

const { helpers, validators } = compileWithSharedValidators(schemas, {
  extractSchema,
  generateValidator,
  createFastGen,
  generateFast,
  createSlowGen,
  generateSlow,
});
const runtimeImportPath = relative(dirname(output), runtimeSchemaMetadata)
  .replace(/\.[cm]?[jt]sx?$/, ".js")
  .split(sep)
  .join("/");
function moduleContent(group) {
  return generateCompiledFileContent(group, runtimeImportPath, {
    zodCompat: false,
  }).replace(
    "// AUTO-GENERATED by zod-aot — DO NOT EDIT",
    "// @ts-nocheck\n// AUTO-GENERATED by zod-aot — DO NOT EDIT",
  );
}
const sessionMessageValidators = [
  "export const SessionOutboundMessageValidators = {",
  ...sessionTags.map((tag, index) => `  ${JSON.stringify(tag)}: ${sessionExport(index)},`),
  "};",
  "",
].join("\n");

const PART_LIMIT = 256_000;
const parts = [];
const helperParts = new Map();
const imports = [];
const exports = [];

function renderPart(group, isHelperPart) {
  const localHelpers = new Set(isHelperPart ? group.map(({ name }) => name) : []);
  const importNames = new Map();
  for (const item of group) {
    for (const dependency of item.uses) {
      if (localHelpers.has(dependency)) continue;
      const module = helperParts.get(dependency);
      if (!module)
        throw new Error(`Shared validator ${dependency} must be emitted before its importer`);
      if (!importNames.has(module)) importNames.set(module, new Set());
      importNames.get(module).add(dependency);
    }
  }
  const sharedImports = [...importNames]
    .map(([name, names]) => `import { ${[...names].join(", ")} } from "./${name}.js";`)
    .join("\n");
  const content = isHelperPart
    ? [
        "// @ts-nocheck",
        "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
        "",
        ...group.map((item) => item.content),
        "",
      ].join("\n")
    : moduleContent(group);
  return sharedImports ? content.replace("\n\n", `\n\n${sharedImports}\n\n`) : content;
}

function planParts(items, isHelperPart) {
  let group = [];
  let content = "";
  function flush() {
    const name = `ws-outbound.part-${String(parts.length).padStart(3, "0")}.aot`;
    parts.push({ name, content });
    if (isHelperPart) {
      for (const helper of group) helperParts.set(helper.name, name);
    } else {
      const names = group.map((schema) => schema.exportName).join(", ");
      imports.push(`import { ${names} } from "./${name}.js";`);
      exports.push(`export { ${names} };`);
    }
  }
  for (const item of items) {
    let next = renderPart([...group, item], isHelperPart);
    if (group.length && Buffer.byteLength(next) > PART_LIMIT) {
      flush();
      group = [];
      next = renderPart([item], isHelperPart);
    }
    if (Buffer.byteLength(next) > PART_LIMIT) {
      throw new Error(
        `Generated validator ${item.exportName ?? item.name} exceeds ${PART_LIMIT} bytes`,
      );
    }
    group.push(item);
    content = next;
  }
  if (group.length) flush();
}

// Metro/Babel retains the complete AST of each module during transformation.
// Count the actual source bytes including imports, even for a single validator.
planParts(helpers, true);
planParts(validators, false);
const partFiles = new Set(parts.map(({ name }) => `${name}.ts`));
await Promise.all(
  parts.map(({ name, content }) => writeFile(resolve(dirname(output), `${name}.ts`), content)),
);
await writeFile(
  output,
  [
    "// AUTO-GENERATED by generate-validation-aot.mjs — DO NOT EDIT",
    ...imports,
    ...exports,
    sessionMessageValidators,
  ].join("\n"),
);
for (const file of await readdir(dirname(output))) {
  if (/^ws-outbound\.part-\d+\.aot\.ts$/.test(file) && !partFiles.has(file)) {
    await unlink(resolve(dirname(output), file));
  }
}

const generatedDefaults = generateMessageDefaultsModule({
  sessionOutboundMessageOptions,
  sessionInboundMessageOptions,
  helloRejectedReasons,
  agentSnapshotPayloadSchema,
  legacySchemaTransformDefaults,
});
await writeFile(defaultsOutput, generatedDefaults.content);

console.info(
  `generated ${relative(packageRoot, output)}: envelope + ${sessionTags.length} session message validators, ${helpers.length} shared bodies in ${parts.length} parts; ${relative(packageRoot, defaultsOutput)}: ${generatedDefaults.outboundCount} outbound + ${generatedDefaults.inboundCount} inbound default tables`,
);
