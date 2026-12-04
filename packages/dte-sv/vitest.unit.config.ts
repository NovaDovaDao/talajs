import { defineConfig } from 'vitest/config'

// Documents, signing and the client against Hacienda's schemas, in Node (ajv compiles code,
// which workerd doesn't allow).
export default defineConfig({ test: { include: ['test/unit/**/*.test.ts'] } })
