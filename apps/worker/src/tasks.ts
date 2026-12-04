import type { TaskList } from 'graphile-worker';

// Background jobs (e.g. "read this receipt with AI") arrive on days 5-6.
// The list is empty for now, but the queue schema is already installed in the database.
export const tasks: TaskList = {};