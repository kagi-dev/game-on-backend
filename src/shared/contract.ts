// Validation of requests and responses against the architect's contract api/v1/openapi.yaml (BE-02).
// The schemas are the contract's own, compiled by Ajv for JSON Schema 2020-12; nothing builds its own copy.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import { rootDir } from './paths.ts';

export type Validation = { ok: true } | { ok: false; errors: string[] };

type Node = Record<string, any>;

const CONTRACT_ID = 'api-v1';
const contract: Node = parse(readFileSync(join(rootDir, 'api', 'v1', 'openapi.yaml'), 'utf8'));

// strict is off because the contract carries OpenAPI keywords (example, discriminator) next to JSON Schema.
const ajv = new Ajv2020({ strict: false, allErrors: true, validateSchema: false });
addFormats.default(ajv);
ajv.addSchema({ ...contract, $id: CONTRACT_ID });

const operations = new Map<string, string[]>();
for (const [path, item] of Object.entries(contract.paths as Node)) {
  for (const [method, operation] of Object.entries(item as Node)) {
    if (operation?.operationId) operations.set(operation.operationId, ['paths', path, method]);
  }
}

const at = (path: string[]): Node | undefined => path.reduce<Node | undefined>((node, key) => node?.[key], contract);

// Follows an OpenAPI $ref (a response or a request body in components) to the path of the object it names.
function resolve(path: string[]): string[] {
  const node = at(path)!;
  return typeof node.$ref === 'string' ? node.$ref.slice(2).split('/').map((key: string) => key.replace(/~1/g, '/').replace(/~0/g, '~')) : path;
}

const compiled = new Map<string, ValidateFunction>();
function validate(path: string[], body: unknown): Validation {
  const fragment = path.map((key) => encodeURIComponent(key.replace(/~/g, '~0').replace(/\//g, '~1'))).join('/');
  let check = compiled.get(fragment);
  if (!check) {
    check = ajv.compile({ $ref: `${CONTRACT_ID}#/${fragment}` });
    compiled.set(fragment, check);
  }
  if (check(body)) return { ok: true };
  return { ok: false, errors: (check.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message}`) };
}

function operation(operationId: string): string[] {
  const path = operations.get(operationId);
  if (!path) throw new Error(`unknown operation ${operationId}`);
  return path;
}

// A path or query parameter against its schema in the contract, declared on the path or on the operation.
export function validateParameter(operationId: string, name: string, value: unknown): Validation {
  const path = operation(operationId);
  for (const declared of [[...path.slice(0, 2), 'parameters'], [...path, 'parameters']]) {
    const parameters = (at(declared) ?? []) as Node[];
    const index = parameters.findIndex((_, i) => at(resolve([...declared, String(i)]))?.name === name);
    if (index >= 0) return validate([...resolve([...declared, String(index)]), 'schema'], value);
  }
  throw new Error(`${operationId} has no parameter ${name}`);
}

// A body where the contract has none is invalid; no body where it has one is checked against its schema.
function validateContent(path: string[], body: unknown, name: string): Validation {
  if (!at([...path, 'content'])) return body === undefined ? { ok: true } : { ok: false, errors: [`${name} has no body`] };
  return validate([...path, 'content', 'application/json', 'schema'], body);
}

// One of the contract's component schemas as a standalone JSON Schema 2020-12: its references become $defs (BE-06).
// The result is a copy; changing it leaves the contract untouched.
export function bundledSchema(name: string): Node {
  const prefix = '#/components/schemas/';
  const defs: Node = {};
  const include = (dependency: string): void => {
    if (dependency in defs) return;
    defs[dependency] = {};
    defs[dependency] = copy(contract.components.schemas[dependency]);
  };
  const copy = (node: unknown): any => {
    if (Array.isArray(node)) return node.map(copy);
    if (node === null || typeof node !== 'object') return node;
    return Object.fromEntries(Object.entries(node).map(([key, value]) => {
      if (key !== '$ref' || !value.startsWith(prefix)) return [key, copy(value)];
      include(value.slice(prefix.length));
      return [key, `#/$defs/${value.slice(prefix.length)}`];
    }));
  };
  if (!(name in contract.components.schemas)) throw new Error(`unknown schema ${name}`);
  const root = copy(contract.components.schemas[name]);
  return { $schema: 'https://json-schema.org/draft/2020-12/schema', ...root, $defs: defs };
}

export function validateRequest(operationId: string, body: unknown): Validation {
  const path = [...operation(operationId), 'requestBody'];
  return validateContent(at(path) ? resolve(path) : path, body, `${operationId} request`);
}

export function validateResponse(operationId: string, status: number, body: unknown): Validation {
  const responses = at([...operation(operationId), 'responses'])!;
  const key = String(status) in responses ? String(status) : 'default';
  if (!(key in responses)) return { ok: false, errors: [`${operationId} has no response ${status}`] };
  return validateContent(resolve([...operation(operationId), 'responses', key]), body, `${operationId} ${status}`);
}
