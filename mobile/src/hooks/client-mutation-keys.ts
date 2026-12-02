export const clientMutationKeys = {
  delete: () => ["clients", "delete"] as const,
  update: () => ["clients", "update"] as const,
};
