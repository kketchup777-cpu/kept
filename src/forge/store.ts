/**
 * Promise storage.
 *
 * One key layout, two backends: `KvsPromiseStore` (Forge `@forge/kvs`, `storage:app`) and
 * `MemoryPromiseStore` (tests + offline demo). Both run the SAME index code in `KeyedPromiseStore`,
 * so the offline suite exercises the layout that ships.
 *
 * Keys
 *   promise:<id>                                   → PromiseEnvelope
 *   idx:customer:<customerIssueId>:<id>            → id
 *   idx:dev:<devIssueId>:<id>                      → id
 *   idx:devproject:<projectId>:<id>                → id
 *   idx:customerproject:<projectId>:<id>           → id
 *   idx:all:<id>                                   → id
 *   history:<id>                                   → HistoryEntry[] (newest last, capped at 20)
 *   verdict:<id>                                   → last authoritative Verdict
 *   meta:<name>                                    → free-form (sample:<projectId>, sweep cursor)
 *
 * Index entries are one key each (not arrays), so two concurrent writers never lose each other's
 * entries to a read-modify-write race, and listing is a `beginsWith` query with a cursor.
 */

import type { ChangeKind } from '../core/state';
import type { ISODate, PromiseRecord, PromiseState, Verdict } from '../core/types';

export const HISTORY_CAP = 20;

export type HistorySource = 'record' | 'issue-event' | 'version-event' | 'read' | 'sweep';

export interface HistoryEntry {
  at: string;
  kind: ChangeKind;
  alert: boolean;
  from: { versionName: string | null; planDate: ISODate | null } | null;
  to: { versionName: string | null; planDate: ISODate | null };
  state: PromiseState;
  slipDays: number;
  source: HistorySource;
  /** Human-readable transition, e.g. "4.2.1 → 4.3" (from changelog items or the version event). */
  transition?: string;
}

export interface PromiseEnvelope {
  record: PromiseRecord;
  customerProjectId: string;
  devProjectId: string;
  /** Plan date at the moment the promise was recorded (the "old plan" in a customer update). */
  boundPlanDate?: ISODate | null;
}

export interface KeyValueBackend {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** Keys beginning with `prefix`, ascending, at most `limit`, continuing after `cursor`. */
  list<T>(prefix: string, cursor: string | null, limit: number): Promise<{ results: Array<{ key: string; value: T }>; cursor: string | null }>;
}

export interface PromiseStore {
  getPromise(id: string): Promise<PromiseEnvelope | null>;
  putPromise(envelope: PromiseEnvelope): Promise<void>;
  removePromise(id: string): Promise<void>;
  idsByCustomer(customerIssueId: string): Promise<string[]>;
  idsByDev(devIssueId: string): Promise<string[]>;
  idsByDevProject(projectId: string): Promise<string[]>;
  idsByCustomerProject(projectId: string): Promise<string[]>;
  pageAll(cursor: string | null, limit: number): Promise<{ ids: string[]; cursor: string | null }>;
  getHistory(id: string): Promise<HistoryEntry[]>;
  appendHistory(id: string, entry: HistoryEntry): Promise<void>;
  getLastVerdict(id: string): Promise<Verdict | null>;
  setLastVerdict(id: string, verdict: Verdict): Promise<void>;
  getMeta<T>(name: string): Promise<T | null>;
  setMeta(name: string, value: unknown): Promise<void>;
  deleteMeta(name: string): Promise<void>;
}

function indexKeys(env: PromiseEnvelope): string[] {
  const id = env.record.id;
  return [
    `idx:customer:${env.record.customerIssueId}:${id}`,
    `idx:dev:${env.record.devIssueId}:${id}`,
    `idx:devproject:${env.devProjectId}:${id}`,
    `idx:customerproject:${env.customerProjectId}:${id}`,
    `idx:all:${id}`,
  ];
}

export class KeyedPromiseStore implements PromiseStore {
  protected readonly backend: KeyValueBackend;

  constructor(backend: KeyValueBackend) {
    this.backend = backend;
  }

  async getPromise(id: string): Promise<PromiseEnvelope | null> {
    return (await this.backend.get<PromiseEnvelope>(`promise:${id}`)) ?? null;
  }

  async putPromise(envelope: PromiseEnvelope): Promise<void> {
    const previous = await this.getPromise(envelope.record.id);
    if (previous) {
      const next = new Set(indexKeys(envelope));
      for (const key of indexKeys(previous)) if (!next.has(key)) await this.backend.delete(key);
    }
    await this.backend.set(`promise:${envelope.record.id}`, envelope);
    for (const key of indexKeys(envelope)) await this.backend.set(key, envelope.record.id);
  }

  async removePromise(id: string): Promise<void> {
    const env = await this.getPromise(id);
    if (env) for (const key of indexKeys(env)) await this.backend.delete(key);
    await this.backend.delete(`promise:${id}`);
    await this.backend.delete(`history:${id}`);
    await this.backend.delete(`verdict:${id}`);
  }

  private async collect(prefix: string): Promise<string[]> {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 1000; guard += 1) {
      const page: { results: Array<{ key: string; value: string }>; cursor: string | null } = await this.backend.list<string>(prefix, cursor, 100);
      for (const r of page.results) ids.push(String(r.value));
      if (!page.cursor || page.results.length === 0) break;
      cursor = page.cursor;
    }
    return ids;
  }

  idsByCustomer(customerIssueId: string): Promise<string[]> {
    return this.collect(`idx:customer:${customerIssueId}:`);
  }

  idsByDev(devIssueId: string): Promise<string[]> {
    return this.collect(`idx:dev:${devIssueId}:`);
  }

  idsByDevProject(projectId: string): Promise<string[]> {
    return this.collect(`idx:devproject:${projectId}:`);
  }

  idsByCustomerProject(projectId: string): Promise<string[]> {
    return this.collect(`idx:customerproject:${projectId}:`);
  }

  async pageAll(cursor: string | null, limit: number): Promise<{ ids: string[]; cursor: string | null }> {
    const page = await this.backend.list<string>('idx:all:', cursor, limit);
    return { ids: page.results.map((r) => String(r.value)), cursor: page.cursor };
  }

  async getHistory(id: string): Promise<HistoryEntry[]> {
    return (await this.backend.get<HistoryEntry[]>(`history:${id}`)) ?? [];
  }

  async appendHistory(id: string, entry: HistoryEntry): Promise<void> {
    const history = await this.getHistory(id);
    history.push(entry);
    await this.backend.set(`history:${id}`, history.slice(-HISTORY_CAP));
  }

  async getLastVerdict(id: string): Promise<Verdict | null> {
    return (await this.backend.get<Verdict>(`verdict:${id}`)) ?? null;
  }

  async setLastVerdict(id: string, verdict: Verdict): Promise<void> {
    await this.backend.set(`verdict:${id}`, verdict);
  }

  async getMeta<T>(name: string): Promise<T | null> {
    return (await this.backend.get<T>(`meta:${name}`)) ?? null;
  }

  async setMeta(name: string, value: unknown): Promise<void> {
    await this.backend.set(`meta:${name}`, value);
  }

  async deleteMeta(name: string): Promise<void> {
    await this.backend.delete(`meta:${name}`);
  }
}

/* ------------------------------------------------------------------ memory backend */

export class MemoryBackend implements KeyValueBackend {
  readonly data = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }

  async set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
  }

  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }

  async list<T>(prefix: string, cursor: string | null, limit: number): Promise<{ results: Array<{ key: string; value: T }>; cursor: string | null }> {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (cursor === null || k > cursor)).sort();
    const slice = keys.slice(0, limit);
    const more = keys.length > limit;
    return {
      results: slice.map((key) => ({ key, value: structuredClone(this.data.get(key)) as T })),
      cursor: more ? slice[slice.length - 1] : null,
    };
  }
}

export class MemoryPromiseStore extends KeyedPromiseStore {
  readonly memory: MemoryBackend;

  constructor() {
    const backend = new MemoryBackend();
    super(backend);
    this.memory = backend;
  }
}

/* ------------------------------------------------------------------ Forge KVS backend */

interface KvsLike {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<unknown>;
  delete(key: string): Promise<unknown>;
  query(): {
    where(property: 'key', condition: unknown): ReturnType<KvsLike['query']>;
    cursor(cursor: string): ReturnType<KvsLike['query']>;
    limit(limit: number): ReturnType<KvsLike['query']>;
    getMany<T>(): Promise<{ results: Array<{ key: string; value: T }>; nextCursor?: string }>;
  };
}

export class KvsBackend implements KeyValueBackend {
  private readonly kvs: KvsLike;
  private readonly beginsWith: (prefix: string) => unknown;

  constructor(kvs: KvsLike, beginsWith: (prefix: string) => unknown) {
    this.kvs = kvs;
    this.beginsWith = beginsWith;
  }

  async get<T>(key: string): Promise<T | undefined> {
    return (await this.kvs.get<T>(key)) ?? undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.kvs.set(key, value);
  }

  async delete(key: string): Promise<void> {
    await this.kvs.delete(key);
  }

  async list<T>(prefix: string, cursor: string | null, limit: number): Promise<{ results: Array<{ key: string; value: T }>; cursor: string | null }> {
    let q = this.kvs.query().where('key', this.beginsWith(prefix)).limit(limit);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<T>();
    return { results: page.results, cursor: page.nextCursor ?? null };
  }
}

export class KvsPromiseStore extends KeyedPromiseStore {
  constructor(kvs: KvsLike, beginsWith: (prefix: string) => unknown) {
    super(new KvsBackend(kvs, beginsWith));
  }
}
