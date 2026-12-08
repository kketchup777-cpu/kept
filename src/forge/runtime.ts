/**
 * Live dependencies inside Forge. Tests and the demo server build `KeptDeps` from FakeJira +
 * MemoryPromiseStore instead and never call these.
 */

import { kvs, WhereConditions } from '@forge/kvs';

import { createForgeJira } from './forge-jira';
import type { KeptDeps } from './service';
import { KvsPromiseStore } from './store';

function store(): KvsPromiseStore {
  return new KvsPromiseStore(kvs as never, (prefix: string) => WhereConditions.beginsWith(prefix));
}

const clock = (): string => new Date().toISOString();
const today = (): string => new Date().toISOString().slice(0, 10);

/** UI resolvers and Rovo actions: reads bounded by the invoking user's Jira permissions. */
export function liveUserDeps(): KeptDeps {
  return { userJira: createForgeJira('user'), appJira: createForgeJira('app'), store: store(), clock, today };
}

/** Triggers and the scheduled sweep run without a user; the app's view is the only view. */
export function liveAppDeps(): KeptDeps {
  const app = createForgeJira('app');
  return { userJira: app, appJira: app, store: store(), clock, today };
}
