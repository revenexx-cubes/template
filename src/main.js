// main.js — the entrypoint the platform function runtime calls (Node,
// Appwrite-style signature). Install command: `npm ci --omit=dev`.
// The work happens in runtime.js; this file only names the Cube root.

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHandler } from './runtime.js'

export default createHandler({ root: join(dirname(fileURLToPath(import.meta.url)), '..') })
