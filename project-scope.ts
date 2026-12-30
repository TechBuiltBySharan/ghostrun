/**
 * Project-scoped paths and flow file sync (.ghostrun/ per repo).
 */

import * as fs from 'fs';
import * as path from 'path';
import { createHash, randomUUID as uuidv4 } from 'crypto';

export interface ProjectPaths {
  root: string;
  ghostrunPath: string;
  configPath: string;
  projectJsonPath: string;
  dbPath: string;
  screenshotsPath: string;
  sessionsPath: string;
  flowsBrowser: string;
  flowsApi: string;
  flowsGenerated: string;
  fixturesSql: string;
  servicesPath: string;
  webhooksPath: string;
}

let activePaths: ProjectPaths | null = null;

export function resolveProjectRoot(startDir = process.cwd()): string | null {
  let dir = path.resolve(startDir);
  while (true) {
    const config = path.join(dir, '.ghostrun', 'config.json');
    if (fs.existsSync(config)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function buildProjectPaths(root: string): ProjectPaths {
  const ghostrunPath = path.join(root, '.ghostrun');
  return {
    root,
    ghostrunPath,
    configPath: path.join(ghostrunPath, 'config.json'),
    projectJsonPath: path.join(ghostrunPath, 'project.json'),
    dbPath: path.join(ghostrunPath, 'data', 'ghostrun.db'),
    screenshotsPath: path.join(ghostrunPath, 'screenshots'),
    sessionsPath: path.join(ghostrunPath, 'sessions'),
    flowsBrowser: path.join(ghostrunPath, 'flows', 'browser'),
    flowsApi: path.join(ghostrunPath, 'flows', 'api'),
    flowsGenerated: path.join(ghostrunPath, 'flows', 'generated'),
    fixturesSql: path.join(ghostrunPath, 'fixtures', 'sql'),
    servicesPath: path.join(ghostrunPath, 'services'),
    webhooksPath: path.join(ghostrunPath, 'services', 'webhooks'),
  };
}

export function initProjectContext(startDir = process.cwd()): ProjectPaths {
  const root = resolveProjectRoot(startDir) || path.resolve(startDir);
  activePaths = buildProjectPaths(root);
  return activePaths;
}

export function getProjectPaths(): ProjectPaths {
  if (!activePaths) return initProjectContext();
  return activePaths;
}

export function ensureProjectDirs(paths: ProjectPaths = getProjectPaths()): void {
  const dirs = [
    paths.ghostrunPath,
    path.dirname(paths.dbPath),
    paths.screenshotsPath,
    paths.sessionsPath,
    paths.flowsBrowser,
    paths.flowsApi,
    paths.flowsGenerated,
    paths.fixturesSql,
    paths.servicesPath,
    paths.webhooksPath,
    path.join(paths.ghostrunPath, 'profiles'),
    path.join(paths.ghostrunPath, 'proposals', 'repairs'),
    path.join(paths.ghostrunPath, 'runs'),
    path.join(paths.ghostrunPath, 'reports'),
    path.join(paths.ghostrunPath, 'auth', 'storage-state'),
    path.join(paths.ghostrunPath, 'auth', 'secrets'),
    path.join(paths.ghostrunPath, 'ai', 'sessions'),
  ];
  for (const d of dirs) fs.mkdirSync(d, { recursive: true });
}

export function ensureProjectJson(projectName?: string): void {
  const paths = getProjectPaths();
  if (fs.existsSync(paths.projectJsonPath)) return;
  const id = createHash('sha256').update(paths.root).digest('hex').slice(0, 16);
  fs.writeFileSync(
    paths.projectJsonPath,
    JSON.stringify({
      id,
      name: projectName || path.basename(paths.root),
      root: paths.root,
      createdAt: new Date().toISOString(),
      schemaVersion: '1',
    }, null, 2)
  );
}

export function flowSlug(name: string): string {
  return name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'flow';
}

export function flowFilePath(flow: { id: string; name: string; createdBy?: string }, kind: 'browser' | 'api' | 'generated' = 'browser'): string {
  const paths = getProjectPaths();
  const dir = kind === 'api' ? paths.flowsApi : kind === 'generated' ? paths.flowsGenerated : paths.flowsBrowser;
  return path.join(dir, `${flowSlug(flow.name)}-${flow.id.slice(0, 8)}.flow.json`);
}

export interface FlowFilePayload {
  version: string;
  exportedAt: string;
  flow: {
    id?: string;
    name: string;
    description?: string | null;
    appUrl?: string | null;
    graph: object;
    createdBy?: string;
  };
}

function readFlowPayload(filePath: string): FlowFilePayload | null {
  try {
    if (!fs.lstatSync(filePath).isFile()) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as FlowFilePayload;
    if (!raw?.flow || typeof raw.flow.name !== 'string' || !raw.flow.name.trim() ||
        !raw.flow.graph || typeof raw.flow.graph !== 'object' || Array.isArray(raw.flow.graph)) return null;
    return raw;
  } catch { return null; }
}

function writeFlowPayload(filePath: string, payload: FlowFilePayload): void {
  // Write a sibling first; a failed write must not truncate an existing flow.
  const temporary = `${filePath}.${uuidv4()}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(payload, null, 2), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, filePath);
}

export function writeFlowFile(flow: {
  id: string;
  name: string;
  description?: string | null;
  appUrl?: string | null;
  graph: string;
  createdBy?: string;
}, adoptLegacy = false): string {
  const paths = getProjectPaths();
  ensureProjectDirs(paths);
  let graph: object;
  try { graph = JSON.parse(flow.graph); } catch { graph = {}; }
  const kind = flow.createdBy === 'agent' ? 'generated' : 'browser';
  const files = listFlowFiles();
  const matching = files.filter(file => readFlowPayload(file)?.flow.id === flow.id);
  const legacy = files.filter(file => {
    const raw = readFlowPayload(file);
    return raw && raw.flow.id === undefined && raw.flow.name.trim().toLowerCase() === flow.name.trim().toLowerCase();
  });
  if (matching.length > 1 || (adoptLegacy && legacy.length && (matching.length || legacy.length > 1))) {
    throw new Error(`Multiple disk files for flow ${flow.id}; resolve them before updating.`);
  }
  if (adoptLegacy && !matching.length && legacy.length === 1) matching.push(legacy[0]);
  else if (!matching.length && legacy.length) {
    throw new Error('Legacy flow file has no ID; re-import its exact name normally before creating a copy.');
  }
  // Preserve the path of the already-associated file (even after a rename).
  // A short UUID prefix collision or an unrelated file must never be overwritten.
  let filePath = matching[0] || flowFilePath({ id: flow.id, name: flow.name, createdBy: flow.createdBy }, kind);
  if (!matching.length && fs.existsSync(filePath)) {
    if (!readFlowPayload(filePath)?.flow.id) throw new Error(`Unrecognized existing flow file: ${filePath}`);
    filePath = path.join(path.dirname(filePath), `${flowSlug(flow.name)}-${flow.id}.flow.json`);
    if (fs.existsSync(filePath)) throw new Error(`Flow file already exists: ${filePath}`);
  }
  const payload: FlowFilePayload = {
    version: '1.1.0',
    exportedAt: new Date().toISOString(),
    flow: {
      id: flow.id,
      name: flow.name,
      description: flow.description,
      appUrl: flow.appUrl,
      graph,
      createdBy: flow.createdBy,
    },
  };
  const previous = matching.length ? readFlowPayload(filePath) : null;
  if (!previous || JSON.stringify(previous.flow) !== JSON.stringify(payload.flow)) writeFlowPayload(filePath, payload);
  return filePath;
}

export function deleteFlowFile(flowId: string, flowName: string): void {
  const paths = getProjectPaths();
  for (const dir of [paths.flowsBrowser, paths.flowsApi, paths.flowsGenerated]) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (f.includes(flowId.slice(0, 8))) {
        fs.unlinkSync(path.join(dir, f));
      }
    }
  }
}

export function listFlowFiles(): string[] {
  const paths = getProjectPaths();
  const out: string[] = [];
  for (const dir of [paths.flowsBrowser, paths.flowsApi, paths.flowsGenerated]) {
    if (!fs.existsSync(dir)) continue;
    out.push(...fs.readdirSync(dir).filter(f => f.endsWith('.flow.json')).map(f => path.join(dir, f)));
  }
  return out;
}

export interface FlowRecordLike {
  id: string;
  name: string;
  description?: string | null;
  appUrl?: string | null;
  graph: string;
  createdBy?: string;
}

export function syncFlowsFromDisk(
  create: (data: { id?: string; name: string; description?: string | null; appUrl?: string | null; graph: object; createdBy?: string }) => FlowRecordLike,
  findById: (id: string) => FlowRecordLike | null,
  findExactNames: (name: string) => FlowRecordLike[],
  update: (id: string, data: Partial<{ name: string; description: string | null; appUrl: string | null; graph: object }>) => FlowRecordLike | null,
): { imported: number; updated: number; skipped: number } {
  let imported = 0;
  let updated = 0;
  let skipped = 0;
  const files = listFlowFiles().sort().map(filePath => ({ filePath, raw: readFlowPayload(filePath) }));
  const byId = new Map<string, number>();
  const idlessNames = new Map<string, number>();
  for (const { raw } of files) {
    if (!raw) continue;
    const id = raw.flow.id;
    if (typeof id === 'string' && id) byId.set(id, (byId.get(id) || 0) + 1);
    else if (id === undefined) {
      const key = raw.flow.name.trim().toLowerCase();
      idlessNames.set(key, (idlessNames.get(key) || 0) + 1);
    }
  }
  // Known IDs are authoritative. Do not collapse intentional same-name
  // copies, nor create new rows on each startup for ambiguous legacy files.
  // Process ID-bearing files first so a legacy name-only file cannot take
  // ownership of a row before its real ID-bearing file is restored. Legacy
  // files remain unchanged until an explicit import adopts the identity.
  files.sort((a, b) => Number(Boolean(b.raw?.flow.id)) - Number(Boolean(a.raw?.flow.id)));
  for (const { raw } of files) {
    try {
      if (!raw) { skipped++; continue; }
      const f = raw.flow;
      if (f.id !== undefined && (typeof f.id !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(f.id) ||
          byId.get(f.id) !== 1)) { skipped++; continue; }
      let existing: FlowRecordLike | null = null;
      if (f.id) {
        existing = findById(f.id);
      } else {
        const matches = findExactNames(f.name);
        if (idlessNames.get(f.name.trim().toLowerCase()) !== 1 || matches.length > 1 ||
            (matches[0] && byId.has(matches[0].id))) { skipped++; continue; }
        existing = matches[0] ?? null;
      }
      if (existing) {
        const data = {
          name: f.name,
          description: f.description === undefined ? existing.description : f.description,
          appUrl: f.appUrl === undefined ? existing.appUrl : f.appUrl,
          graph: f.graph,
        };
        if (existing.name !== data.name || existing.description !== data.description ||
            existing.appUrl !== data.appUrl || existing.graph !== JSON.stringify(data.graph)) {
          const result = update(existing.id, data);
          if (!result) { skipped++; continue; }
          existing = result;
          updated++;
        }
      } else {
        existing = create({ id: f.id, name: f.name, description: f.description, appUrl: f.appUrl,
          graph: f.graph, createdBy: f.createdBy });
        imported++;
      }
      // Never rewrite a source file merely because the CLI started.
    } catch { skipped++; }
  }
  return { imported, updated, skipped };
}

export function copyDevServicesTemplate(): string {
  const paths = getProjectPaths();
  ensureProjectDirs(paths);
  const dest = path.join(paths.servicesPath, 'dev.compose.yml');
  if (fs.existsSync(dest)) return dest;
  const content = `# GhostRun Service Bridge — optional local Mailpit, Redis, Postgres
# All services are optional. Most SaaS QA uses profile auth + shared credentials instead.
# Usage (Mailpit only): docker compose -f .ghostrun/services/dev.compose.yml --profile mailpit up -d
services:
  mailpit:
    profiles: ["mailpit", "full"]
    image: axllent/mailpit:latest
    ports:
      - "8025:8025"
      - "1025:1025"
    environment:
      MP_SMTP_AUTH_ACCEPT_ANY: 1
      MP_SMTP_AUTH_ALLOW_INSECURE: 1
  redis:
    profiles: ["full"]
    image: redis:7-alpine
    ports:
      - "6379:6379"
  postgres:
    profiles: ["full"]
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: ghostrun
      POSTGRES_PASSWORD: ghostrun
      POSTGRES_DB: ghostrun_test
    ports:
      - "5433:5432"
`;
  fs.writeFileSync(dest, content);
  return dest;
}

export function updateProjectGitignore(): void {
  const paths = getProjectPaths();
  const gitignorePath = path.join(paths.ghostrunPath, '.gitignore');
  const lines = [
    'runs/',
    'reports/',
    'screenshots/',
    'sessions/',
    'data/ghostrun.db',
    'data/*.db',
    'auth/secrets/',
    'auth/storage-state/*.json',
    'services/webhooks/*.json',
    'ai/sessions/',
    '*.local.json',
    '.env',
  ];
  fs.writeFileSync(gitignorePath, lines.join('\n') + '\n');
}
