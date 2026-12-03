// The pinned compiler can emit the same subtree at different positions. Give
// each candidate its own variable namespace and pass in its path, issue list
// and Zod references. Intern only identical emitted bodies.
const CONTAINERS = new Set(["object", "array", "union", "discriminatedUnion"]);
const MIN_SHARED_BYTES = 512;
const VARIABLE = /^[_$a-zA-Z][\w$]*$/;
const MEMBER = /^(.+)\[("(?:[^"\\]|\\.)*"|[_$a-zA-Z][\w$]*)\]$/;

function normalizeReferences(ir) {
  const indices = new Map();
  let supported = true;
  function visit(node) {
    if (Array.isArray(node)) return node.map(visit);
    if (!node || typeof node !== "object") return node;
    // These can refer to the enclosing validator or an arbitrary lexical scope.
    if (node.type === "recursiveRef" || node.type === "effect" || node.kind === "refine_effect") {
      supported = false;
    }
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => {
        if (key === "refIndex" && (node.type === "default" || node.type === "fallback")) {
          if (!indices.has(value)) indices.set(value, indices.size);
          return [key, indices.get(value)];
        }
        return [key, visit(value)];
      }),
    );
  }
  const normalized = visit(ir);
  return supported ? { normalized, indices: [...indices.keys()] } : null;
}

function slowArguments(g) {
  if (g.input !== g.output) return null;
  if (VARIABLE.test(g.input)) return { form: "value", input: g.input };
  const member = MEMBER.exec(g.input);
  // Keep property reads and writes in the original object. Assigning a helper's
  // return unconditionally could add a missing property on an invalid message.
  return member ? { form: "member", input: `${member[1]},${member[2]}` } : null;
}

function compileBody(compiler, ir, form, shared) {
  const ctx = {
    preamble: [],
    counter: 0,
    regexCache: new Map(),
    mode: "inline",
    usedHelpers: new Set(),
    shared,
  };
  let parameters;
  let body;
  if (form === "fast") {
    const expression = compiler.generateFast(ir, compiler.createFastGen("value", ctx));
    if (expression === null) return null;
    parameters = "value";
    body = `return ${expression};`;
  } else {
    const input = form === "member" ? "object[key]" : "value";
    parameters = `${form === "member" ? "object,key" : "value"},path,issues,__rf,__msg`;
    body = compiler.generateSlow(ir, compiler.createSlowGen(input, input, "path", "issues", ctx));
    if (form === "value") body += "return value;";
  }
  return { preamble: ctx.preamble.join("\n"), parameters, body };
}

export function compileWithSharedValidators(schemas, compiler) {
  const roots = schemas.map(({ exportName, schema }) => {
    const refEntries = [];
    return { exportName, refEntries, ir: compiler.extractSchema(schema, refEntries) };
  });
  const normalizedByNode = new WeakMap();
  const candidatesByIR = new Map();
  const candidatesByBody = new Map();
  const helpers = [];
  let nextHelper = 0;

  function candidateFor(ir, form) {
    if (!CONTAINERS.has(ir.type)) return null;
    if (!normalizedByNode.has(ir)) normalizedByNode.set(ir, normalizeReferences(ir));
    const info = normalizedByNode.get(ir);
    if (!info || (form === "fast" && info.indices.length)) return null;
    // Keep non-finite numeric checks apart when caching the compilation.
    const key =
      form +
      JSON.stringify(info.normalized, (_key, value) =>
        typeof value === "number" && !Number.isFinite(value) ? { nonFinite: String(value) } : value,
      );
    if (!candidatesByIR.has(key)) {
      const emitted = compileBody(compiler, info.normalized, form);
      const fingerprint = emitted && JSON.stringify(emitted);
      let candidate = fingerprint ? candidatesByBody.get(fingerprint) : null;
      if (
        !candidate &&
        emitted &&
        Buffer.byteLength(emitted.body + emitted.preamble) >= MIN_SHARED_BYTES
      ) {
        candidate = { count: 0 };
        candidatesByBody.set(fingerprint, candidate);
      }
      candidatesByIR.set(key, candidate ?? null);
    }
    const candidate = candidatesByIR.get(key);
    return candidate ? { candidate, ...info } : null;
  }

  function hooks(root, dependencies, bindings) {
    function share(ir, g, form, input) {
      if (ir === root) return;
      const match = candidateFor(ir, form);
      if (!match) return;
      const { candidate, normalized, indices } = match;
      if (!dependencies) {
        candidate.count += 1;
        return;
      }
      if (candidate.count < 2) return;
      if (!candidate.name) {
        candidate.name = `__shared_${nextHelper++}`;
        const uses = new Set();
        const refs = [];
        const emitted = compileBody(compiler, normalized, form, hooks(normalized, uses, refs));
        const { preamble, parameters, body } = emitted;
        helpers.push({
          name: candidate.name,
          uses,
          content: [
            `export const ${candidate.name} = /* @__PURE__ */ (() => {`,
            preamble,
            `return function(${parameters}){`,
            ...refs,
            body,
            "};",
            "})();",
          ]
            .filter(Boolean)
            .join("\n"),
        });
      }
      dependencies.add(candidate.name);
      if (form === "fast") return `${candidate.name}(${input})`;

      let refs = "undefined";
      if (indices.length) {
        refs = "__rf";
        if (!indices.every((index, local) => index === local)) {
          refs = g.temp("sharedRefs");
          const declaration = `var ${refs}=[${indices.map((index) => `__rf[${index}]`).join(",")}];`;
          (bindings ?? g.ctx.preamble).push(declaration);
        }
      }
      const call = `${candidate.name}(${input},${g.path},${g.issues},${refs},__msg)`;
      return form === "value" ? `${input}=${call};\n` : `${call};\n`;
    }
    return {
      fast: (ir, g) => share(ir, g, "fast", g.input),
      slow(ir, g) {
        const args = slowArguments(g);
        if (args) return share(ir, g, args.form, args.input);
      },
    };
  }

  function compile({ exportName, ir, refEntries }, uses) {
    return {
      exportName,
      refEntries,
      uses,
      codegenResult: compiler.generateValidator(ir, exportName, {
        mode: "inline",
        refCount: refEntries.length,
        shared: hooks(ir, uses),
      }),
    };
  }

  for (const root of roots) compile(root);
  const validators = roots.map((root) => compile(root, new Set()));
  return { helpers, validators };
}
