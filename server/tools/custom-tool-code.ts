/**
 * Builds the Python source for a custom tool call: parameter assignments
 * followed by the tool's own code.
 *
 * Parameter names come from the model, so they are only accepted when they are
 * plain identifiers (and, when the tool declares a schema, declared in it);
 * anything else is dropped rather than spliced into the source. Values are
 * passed as JSON strings through json.loads, so true/false/null and nested
 * data arrive as Python objects and can never break out of the literal.
 */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PY_KEYWORDS = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del",
  "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal",
  "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", "json", "os", "sys",
]);

export function buildToolCode(userCode: string, params: unknown, schema?: unknown, header = "Parameters"): string {
  const declared =
    schema && typeof schema === "object" && "properties" in schema && (schema as any).properties && typeof (schema as any).properties === "object"
      ? new Set(Object.keys((schema as any).properties))
      : null;
  const lines: string[] = [];
  if (params && typeof params === "object" && !Array.isArray(params)) {
    for (const [name, value] of Object.entries(params as Record<string, unknown>)) {
      if (!IDENT.test(name) || PY_KEYWORDS.has(name)) continue;
      if (declared && !declared.has(name)) continue;
      // A JSON string literal is also a valid Python string literal.
      lines.push(`${name} = json.loads(${JSON.stringify(JSON.stringify(value ?? null))})`);
    }
  }
  if (lines.length === 0) return userCode;
  return `import json\n\n# ${header}\n${lines.join("\n")}\n\n# User code\n${userCode}`;
}
