// Manager mode: `serve --manage` (see specs/050-manager-tools).
export {
  APPLY_TOOL,
  FIND_API_TOOL,
  generateApprovalCode,
  Manager,
  MANAGER_TOOL_NAMES,
  MAX_CODE_ATTEMPTS,
  MAX_PROPOSED_OPERATIONS,
  PROPOSAL_TTL_MS,
  PROPOSE_TOOL,
  SEARCH_API_TOOL,
  type ApprovalAnswer,
  type ManagerOptions,
  type ManagerResult,
} from "./manager.js";
export {
  APPROVAL_DIALOG_TIMEOUT_MS,
  createManagedServer,
  managerNameConflict,
  MANAGER_TOOLS,
  type ManagedServerOptions,
} from "./server.js";
