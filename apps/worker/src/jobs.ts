/** Queue naming shared by the worker and the API (which only enqueues). */
export const syncQueue = (key: string): string => `sync.${key.replace(/[^a-z0-9_]/gi, '_')}`;
export const SNAPSHOT_QUEUE = 'maintenance.snapshot';
