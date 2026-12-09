export function indicator(status, action, manual = false) {
  const revision = status?.remoteRevision;
  if (action === "update") return { revision, installing: true };
  if (action === "check" && manual) return { checking: true };
  return status?.status === "available" && revision && revision !== status.installedRevision
    ? { revision, installing: false } : null;
}

export function updateOutcome(previous, result, action, manual = false) {
  if (action === "check") {
    const keep = indicator(previous) && ["failed", "timeout", "missing-git", "missing-node", "busy"].includes(result.status);
    const notice = !manual || indicator(result) ? null
      : ["current", "available"].includes(result.status) ? "current" : "check-error";
    return { status: keep ? { ...previous, checkedAt: result.checkedAt } : result, notice };
  }
  if (result.status === "updated" || result.status === "current") return { status: result, notice: "success" };
  if (result.status === "available") return { status: result, notice: null };
  return { status: { ...previous, checkedAt: result.checkedAt }, notice: "error" };
}
