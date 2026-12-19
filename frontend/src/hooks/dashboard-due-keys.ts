const dueRoot = ["dashboard", "overview", "due"] as const;

export const dashboardQueryKeys = {
  stats: (branchId?: string | null) => branchId === undefined
    ? ["dashboard", "stats"] as const
    : ["dashboard", "stats", { branchId }] as const,
  overview: (limit: number) => ["dashboard", "overview", { limit }] as const,
  due: (limit: number, day: string) => [...dueRoot, { limit, day }] as const,
  dueAll: () => dueRoot,
  /** Prefix for overview and due queries. */
  overviewAll: () => ["dashboard", "overview"] as const,
};

export const clientMutationKeys = {
  delete: () => ["clients", "delete"] as const,
  update: () => ["clients", "update"] as const,
};
