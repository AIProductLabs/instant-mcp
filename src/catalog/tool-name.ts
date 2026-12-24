// The rule for an MCP tool name. It imports nothing, so that the
// configuration can check `operations.<id>.name` with the same rule the
// catalog applies.

/** MCP tool names: 1-128 of A-Z a-z 0-9 _ - . (case-sensitive). */
export const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,128}$/;
/** Longest MCP tool name. */
export const MAX_TOOL_NAME_LENGTH = 128;
/** Longest name derived with `tools.names: strict`. */
export const MAX_STRICT_TOOL_NAME_LENGTH = 64;
