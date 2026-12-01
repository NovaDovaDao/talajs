import { readTools } from './read.js'
import { staffTools } from './staff.js'
import { writeTools } from './write.js'

export { localTime, money, today } from './format.js'
export { readTools } from './read.js'
export { staffTools } from './staff.js'
export {
  defineTool,
  type Query,
  READ,
  type Scope,
  type StoreInfo,
  type TalaTool,
  type ToolContext,
  ToolError,
  toolsFor,
  WRITE,
} from './types.js'
export { writeTools } from './write.js'

/** Every tool Tala ships. */
export const talaTools = [...readTools, ...staffTools, ...writeTools]
