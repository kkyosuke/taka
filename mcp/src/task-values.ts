// Shared by storage and API schemas. Keep this module free of SDK and ORM imports.
export const statuses = ["pending", "in_progress", "waiting_for_input", "completed", "cancelled"] as const;
// Also defines the ordering in task lists.
export const priorities = ["urgent", "high", "normal", "low"] as const;
export const questionTypes = ["review", "choice", "text", "permission"] as const;
export const reviewDecisions = ["approve", "request_changes"] as const;
export const permissionDecisions = ["allow", "deny"] as const;
