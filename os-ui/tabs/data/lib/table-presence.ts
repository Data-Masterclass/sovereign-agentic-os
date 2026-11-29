/* SPDX-License-Identifier: Apache-2.0
 * Copyright 2026 Borek Data Ventures UG (haftungsbeschränkt)
 *
 * FEATURE:    Is a dataset layer's Iceberg table really there? — present · missing · denied · error
 * USER STORY: As a data owner whose catalog lost a table I want the OS to say "the gold table of this
 *             dataset is missing — rebuild it" instead of running a copy that fails with a raw Trino
 *             SCHEMA_NOT_FOUND, and I want "you may not read it" kept apart from "it is gone".
 * ARCHITECTURE:
 *   - The registry record (`versions.<layer>.built`) says a layer WAS built; only the engine knows
 *     whether its table still exists. `probeTablePresence` asks the engine with one
 *     `SELECT 1 FROM <fqn> LIMIT 1` through the governed query path, run AS the caller (the runner
 *     is injected — server code passes `queryRun` with the caller's principal; no bypass exists).
 *   - `classifyTableError` reads Trino's own error NAME (https://trino.io/docs/476/develop/error-codes.html):
 *     SCHEMA_NOT_FOUND / TABLE_NOT_FOUND on the probed FQN ⇒ `missing`; PERMISSION_DENIED
 *     ("Access Denied: …") ⇒ `denied`; anything else (engine down, a different object, a catalog
 *     fault) ⇒ `error`. The three are never collapsed: only `missing` earns the rebuild message.
 *   - A missing table is reported with the coded server message `data.tableMissing` (+ `layer`), so the
 *     UI renders it in the reader's language and MCP returns it as a typed `{code, reason, hint}`.
 *   - Pure: no `server-only`, no network — unit-testable and importable from routes and tools alike.
 */
import { codedError, type CodedError } from '@core/kernel/server-message';
import type { Layer } from '@tabs/data/lib/dataset-schema';
import { TABLE_MISSING_CODE, TABLE_DENIED_CODE } from '@core/mcp/trino-sql-error';

/** What the engine says about one table, as the caller sees it. */
export type TablePresence =
  | { state: 'present' }
  | { state: 'missing'; fqn: string }
  | { state: 'denied'; fqn: string; detail: string }
  | { state: 'error'; fqn: string; detail: string };

export type TableErrorClass = 'missing' | 'denied' | 'error';

// The codes + MCP hints live in the kernel (the MCP error mapper reads them without importing a tab):
// `data.tableMissing` (catalog `server.data.tableMissing`) and `data.tableAccessDenied`.
export { TABLE_MISSING_CODE, TABLE_DENIED_CODE, TABLE_MISSING_HINT, TABLE_DENIED_HINT } from '@core/mcp/trino-sql-error';

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? '');
}

/** The Trino error NAME in a `TrinoUserError(type=…, name=…, …)` message, or ''. */
function trinoName(msg: string): string {
  return /\bname=([A-Z_]+)\b/.exec(msg)?.[1] ?? '';
}

function norm(id: string): string {
  return id.replace(/"/g, '').toLowerCase();
}

/** The object a "does not exist" message names: `Schema 'x' does not exist` / `Table 'a.b.c' does not exist`. */
function namedObject(msg: string): { kind: 'schema' | 'table'; name: string } | null {
  const m = /\b(Schema|Table) '([^']+)' does not exist\b/i.exec(msg);
  return m ? { kind: m[1].toLowerCase() as 'schema' | 'table', name: norm(m[2]) } : null;
}

/** True when the named schema/table is the probed FQN's (`catalog.schema.table`). */
function namesFqn(obj: { kind: 'schema' | 'table'; name: string }, fqn: string): boolean {
  const [catalog = '', schema = '', table = ''] = norm(fqn).split('.');
  if (obj.kind === 'schema') return obj.name === schema || obj.name === `${catalog}.${schema}`;
  return obj.name === table || obj.name === `${schema}.${table}` || obj.name === `${catalog}.${schema}.${table}`;
}

/**
 * Classify a failed read of `fqn`. `missing` ONLY for Trino's SCHEMA_NOT_FOUND / TABLE_NOT_FOUND
 * naming that FQN's schema or table (a "does not exist" about some OTHER object is an `error`:
 * the probe's own target is what we report on). `denied` for an access refusal. Else `error`.
 */
export function classifyTableError(err: unknown, fqn: string): TableErrorClass {
  const msg = messageOf(err);
  const name = trinoName(msg);
  if (name === 'PERMISSION_DENIED' || /\bAccess Denied\b/i.test(msg)) return 'denied';
  const named = namedObject(msg);
  const notFoundName = name === 'SCHEMA_NOT_FOUND' || name === 'TABLE_NOT_FOUND';
  if (notFoundName || named) {
    // The engine named an object: it must be the probed one. A bare not-found name with no
    // parsable object still came from a statement that references only `fqn`.
    if (named) return namesFqn(named, fqn) ? 'missing' : 'error';
    return 'missing';
  }
  return 'error';
}

/** The query runner the probe uses — the governed `queryRun`, bound to the caller, on the server. */
export type ProbeRunner = (sql: string) => Promise<unknown>;

/** Ask the engine, AS the caller (the runner carries the identity), whether `fqn` is there. */
export async function probeTablePresence(fqn: string, run: ProbeRunner): Promise<TablePresence> {
  try {
    await run(`SELECT 1 FROM ${fqn} LIMIT 1`);
    return { state: 'present' };
  } catch (e) {
    const cls = classifyTableError(e, fqn);
    if (cls === 'missing') return { state: 'missing', fqn };
    return { state: cls, fqn, detail: messageOf(e) };
  }
}

/** The medallion layer a lane/domain table name carries (`…​.gold_<slug>` → gold), or null. */
export function layerOfFqn(fqn: string): Layer | null {
  const table = norm(fqn).split('.').pop() ?? '';
  const m = /^(bronze|silver|gold)_/.exec(table);
  return m ? (m[1] as Layer) : null;
}

/** The English sentence of {@link TABLE_MISSING_CODE} — equal to `server.data.tableMissing` in `en`. */
export function tableMissingEnglish(layer: Layer): string {
  return `The ${layer} table of this dataset is missing in the catalog. Rebuild the ${layer} layer to restore it.`;
}

/** The English sentence of {@link TABLE_DENIED_CODE} — equal to `server.data.tableAccessDenied` in `en`. */
export function tableDeniedEnglish(layer: Layer): string {
  return `You don't have read access to the ${layer} table of this dataset. Ask its owner or a domain admin for access.`;
}

/**
 * The coded refusal for a failed read of a layer table when the failure is `missing` or `denied`
 * (null for any other error, which the caller reports with the engine's own message).
 */
export function refusalForError(
  err: unknown,
  fqn: string,
  layer: Layer,
): { state: 'missing' | 'denied'; error: string; code: string; params: { layer: Layer } } | null {
  const cls = classifyTableError(err, fqn);
  if (cls === 'missing') return { state: cls, error: tableMissingEnglish(layer), code: TABLE_MISSING_CODE, params: { layer } };
  if (cls === 'denied') return { state: cls, error: tableDeniedEnglish(layer), code: TABLE_DENIED_CODE, params: { layer } };
  return null;
}

/** A thrown, coded refusal for a missing layer table (409: the dataset's state does not allow the act). */
export type TableMissingError = CodedError & { layer: Layer; fqn: string };

export function tableMissingError(layer: Layer, fqn: string): TableMissingError {
  const e = codedError(409, tableMissingEnglish(layer), TABLE_MISSING_CODE, { layer }) as TableMissingError;
  e.layer = layer;
  e.fqn = fqn;
  return e;
}

/** A thrown, coded refusal for a layer table the caller may not read (403). */
export function tableDeniedError(layer: Layer, fqn: string): CodedError & { layer: Layer; fqn: string } {
  const e = codedError(403, tableDeniedEnglish(layer), TABLE_DENIED_CODE, { layer }) as CodedError & { layer: Layer; fqn: string };
  e.layer = layer;
  e.fqn = fqn;
  return e;
}

/**
 * The refusal for a probe that did not find the table usable, or null when it is `present`.
 * `missing` and `denied` are coded (translated); `error` keeps the engine's real message
 * (an unreachable engine is a fault to report, never relabelled as "missing").
 */
export function presenceRefusal(
  p: TablePresence,
  layer: Layer,
): { error: string; code?: string; params?: { layer: Layer } } | null {
  if (p.state === 'present') return null;
  if (p.state === 'missing') return { error: tableMissingEnglish(layer), code: TABLE_MISSING_CODE, params: { layer } };
  if (p.state === 'denied') return { error: tableDeniedEnglish(layer), code: TABLE_DENIED_CODE, params: { layer } };
  return { error: `Could not check the ${layer} table ${p.fqn} before copying it: ${p.detail}` };
}

/** The read-time state of one built layer's table (the Data tab detail). */
export type LayerTableState = TablePresence['state'];

/** `{ layer: state }` from the per-layer probes (only the probed, built layers appear). */
export function layerStatesFrom(presence: Partial<Record<Layer, TablePresence>>): Partial<Record<Layer, LayerTableState>> {
  const out: Partial<Record<Layer, LayerTableState>> = {};
  for (const [layer, p] of Object.entries(presence) as [Layer, TablePresence][]) out[layer] = p.state;
  return out;
}

/**
 * How the Data tab rebuilds a layer whose table is missing, through the EXISTING build doors only:
 *   - `passThrough`: a Silver/Gold that was a pass-through copy. The same governed
 *     `POST /version {layer, passThrough:true}` the auto-Gold step runs (it re-probes the lower
 *     layers physically and copies the newest one that exists, or refuses honestly).
 *   - `editor`: Bronze (needs its source: upload or sync) or an authored Silver/Gold (its
 *     transform / join lives in the layer's builder). Open that builder, whose Build/Rebuild
 *     button is the existing entry point.
 */
export function rebuildActionFor(
  versions: Record<Layer, { built: boolean; passThrough?: boolean }>,
  layer: Layer,
): 'passThrough' | 'editor' {
  if (layer !== 'bronze' && versions[layer]?.passThrough) return 'passThrough';
  return 'editor';
}
